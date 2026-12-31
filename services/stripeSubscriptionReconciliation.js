'use strict';

const { randomUUID } = require('node:crypto');
const dbUnified = require('../db-unified');
const { readBillingOwner, assertCustomerBindings } = require('./billingCustomerBindings');
const subscriptionService = require('./subscriptionService');
const { normalisePlanRequest, resolvePriceIdForRequest } = require('../config/billingPlans');
const { reference } = require('./stripeWebhookClaims');

const STRICT = Object.freeze({ throwOnError: true });
const PAID_PLANS = ['pro', 'pro_plus'];
const TERMINAL = new Set(['canceled', 'incomplete_expired']);
const PROVIDER_STATUSES = new Set([
  'active',
  'trialing',
  'incomplete',
  'incomplete_expired',
  'past_due',
  'unpaid',
  'paused',
  'canceled',
]);
const CHECKOUT_EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
]);
const SUBSCRIPTION_EVENTS = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'customer.subscription.pending_update_applied',
  'customer.subscription.pending_update_expired',
]);
const INVOICE_EVENTS = new Set([
  'invoice.created',
  'invoice.paid',
  'invoice.payment_succeeded',
  'invoice.payment_failed',
  'invoice.voided',
  'invoice.marked_uncollectible',
]);
const PAYMENT_EVENTS = new Set([
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'charge.refunded',
]);
const reconciledEvent = type =>
  CHECKOUT_EVENTS.has(type) ||
  SUBSCRIPTION_EVENTS.has(type) ||
  INVOICE_EVENTS.has(type) ||
  PAYMENT_EVENTS.has(type);
const iso = seconds =>
  Number.isFinite(seconds) && seconds > 0 && Number.isFinite(new Date(seconds * 1000).getTime())
    ? new Date(seconds * 1000).toISOString()
    : null;
const invoiceSubscriptionId = invoice =>
  reference(invoice?.subscription) ||
  reference(invoice?.parent?.subscription_details?.subscription);
const paidInvoice = invoice =>
  invoice?.status === 'paid' &&
  (!Number.isFinite(invoice.amount_remaining) || invoice.amount_remaining === 0);
// Clover invoices can contain multiple invoice payments. Retain only actual paid intent links.
function invoicePaymentIds(invoice) {
  const payments = invoice?.payments?.data;
  if (Array.isArray(payments)) {
    return [
      ...new Set(
        payments
          .filter(row => row.status === 'paid' && row.payment?.type === 'payment_intent')
          .map(row => reference(row.payment.payment_intent))
          .filter(Boolean)
      ),
    ];
  }
  const legacy = reference(invoice?.payment_intent);
  return legacy ? [legacy] : [];
}
function invoicePaymentAllocations(invoice) {
  if (!Array.isArray(invoice?.payments?.data)) {
    return [];
  }
  return invoice.payments.data
    .filter(
      row =>
        row.status === 'paid' &&
        row.payment?.type === 'payment_intent' &&
        reference(row.payment.payment_intent) &&
        Number.isFinite(row.amount_paid)
    )
    .map(row => ({
      paymentIntentId: reference(row.payment.payment_intent),
      amountPaid: row.amount_paid / 100,
    }));
}
function checkoutPaymentId(session, invoice) {
  const ids = invoicePaymentIds(invoice);
  const direct = reference(session.payment_intent);
  if (direct && ids.length && !ids.includes(direct)) {
    throw reconciliationError('Checkout payment does not match its verified invoice.');
  }
  return direct || (ids.length === 1 ? ids[0] : null) || session.id;
}
const paidCheckout = session =>
  session.status === 'complete' && ['paid', 'no_payment_required'].includes(session.payment_status);
const toPounds = value => (Number.isFinite(value) && value >= 0 ? value / 100 : null);

function reconciliationError(message) {
  const error = new Error(message || 'Provider billing evidence could not be verified.');
  error.code = 'STRIPE_RECONCILIATION_REQUIRED';
  return error;
}

function assertedId(value, expected, message) {
  if (!value || reference(value) !== expected) {
    throw reconciliationError(message);
  }
}

/** Retrieve the current provider subscription and its current required invoice, never infer an
 * active paid entitlement from a delayed event or an invoice's existence alone. */
async function providerSubscription(stripe, subscriptionId, customerId, terminalEvent = null) {
  let remote = null;
  try {
    remote = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] });
  } catch (error) {
    // A confirmed deleted subscription cannot become active again. A provider "not found"
    // for that exact signed terminal event is sufficient to revoke, never to grant.
    if (terminalEvent && TERMINAL.has(terminalEvent.status) && error?.code === 'resource_missing') {
      remote = terminalEvent;
    } else {
      throw reconciliationError('Could not retrieve the current Stripe subscription.');
    }
  }
  assertedId(remote?.id, subscriptionId, 'The provider returned a different subscription.');
  assertedId(
    remote.customer,
    customerId,
    'The subscription belongs to a different provider customer.'
  );
  if (!PROVIDER_STATUSES.has(remote.status)) {
    throw reconciliationError('Unrecognized provider subscription status.');
  }
  let latest = null;
  if (remote.status === 'active' && remote.latest_invoice) {
    latest =
      typeof remote.latest_invoice === 'object' && remote.latest_invoice.status
        ? remote.latest_invoice
        : await stripe.invoices.retrieve(reference(remote.latest_invoice));
    assertedId(
      latest?.id,
      reference(remote.latest_invoice),
      'The provider returned a different invoice.'
    );
    assertedId(latest.customer, customerId, 'The current invoice has a different customer.');
    assertedId(
      invoiceSubscriptionId(latest),
      subscriptionId,
      'The current invoice has a different subscription.'
    );
  }
  return { remote, latest };
}

async function verifiedCustomer(stripe, customerId) {
  if (!customerId || typeof stripe?.customers?.retrieve !== 'function') {
    throw reconciliationError('Provider customer verification is required.');
  }
  const customer = await stripe.customers.retrieve(customerId);
  assertedId(customer?.id, customerId, 'The provider returned a different customer.');
  if (
    customer.deleted ||
    typeof customer.metadata?.userId !== 'string' ||
    !customer.metadata.userId
  ) {
    throw reconciliationError('Provider customer has no verified account association.');
  }
  return { id: customer.id, userId: customer.metadata.userId };
}

/** Resolve complete paginated invoice-payment evidence, never assume the first page is complete. */
async function listInvoicePayments(stripe, filter) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 10; page += 1) {
    const result = await stripe.invoicePayments.list({
      ...filter,
      limit: 100,
      ...(cursor ? { starting_after: cursor } : {}),
    });
    if (!Array.isArray(result?.data)) {
      throw reconciliationError('Invoice payment history could not be verified.');
    }
    rows.push(...result.data);
    if (!result.has_more) {
      return rows;
    }
    const next = result.data.at(-1)?.id;
    if (!next || next === cursor) {
      throw reconciliationError('Invoice payment history is incomplete.');
    }
    cursor = next;
  }
  throw reconciliationError('Invoice payment history exceeds the supported reconciliation range.');
}
async function completeInvoice(stripe, invoiceId) {
  const invoice = await stripe.invoices.retrieve(invoiceId, { expand: ['payments'] });
  if (invoice?.payments?.has_more) {
    const rows = await listInvoicePayments(stripe, { invoice: invoiceId });
    if (rows.some(row => reference(row.invoice) !== invoiceId)) {
      throw reconciliationError('Invoice payment history contains a different invoice.');
    }
    return { ...invoice, payments: { data: rows, has_more: false } };
  }
  if (
    Array.isArray(invoice?.payments?.data) &&
    invoice.payments.data.some(row => reference(row.invoice) !== invoiceId)
  ) {
    throw reconciliationError('Invoice payment history contains a different invoice.');
  }
  return invoice;
}
async function refundInvoiceReferences(stripe, paymentIntentId, customerId) {
  if (!paymentIntentId || typeof stripe.invoicePayments?.list !== 'function') {
    return [];
  }
  const rows = await listInvoicePayments(stripe, {
    payment: { type: 'payment_intent', payment_intent: paymentIntentId },
    status: 'paid',
  });
  if (
    rows.some(
      row => row.status !== 'paid' || reference(row.payment?.payment_intent) !== paymentIntentId
    )
  ) {
    throw reconciliationError('Refund payment association could not be verified.');
  }
  const ids = [...new Set(rows.map(row => reference(row.invoice)).filter(Boolean))];
  if (ids.length > 20) {
    throw reconciliationError('Refund covers too many invoices for automatic reconciliation.');
  }
  const invoices = await Promise.all(ids.map(id => completeInvoice(stripe, id)));
  for (let index = 0; index < invoices.length; index += 1) {
    assertedId(invoices[index]?.id, ids[index], 'Refund belongs to a different invoice.');
    assertedId(
      invoices[index].customer,
      customerId,
      'Refund invoice belongs to a different customer.'
    );
  }
  return invoices.filter(invoice => invoiceSubscriptionId(invoice)).map(invoice => invoice.id);
}

async function currentProviderPayment(event, stripe, customerId) {
  const object = event.data.object;
  const isRefund = event.type === 'charge.refunded';
  const current = isRefund
    ? await stripe.charges.retrieve(object.id)
    : await stripe.paymentIntents.retrieve(object.id);
  assertedId(current?.id, object.id, 'The provider returned a different payment.');
  if (!customerId && !reference(current.customer)) {
    return { ignored: true };
  }
  assertedId(current.customer, customerId, 'The provider payment belongs to a different customer.');
  const customer = await verifiedCustomer(stripe, customerId);
  const refundInvoices = isRefund
    ? await refundInvoiceReferences(stripe, reference(current.payment_intent), customerId)
    : [];
  return { eventType: event.type, customer, payment: current, refund: isRefund, refundInvoices };
}

function assertSubscriptionOwner(snapshot, customer) {
  if (snapshot?.remote.metadata?.userId && snapshot.remote.metadata.userId !== customer.userId) {
    throw reconciliationError('Provider subscription belongs to a different account.');
  }
  return snapshot;
}

async function currentCheckout(object, stripe, prepared) {
  const { customer } = prepared;
  const session = await stripe.checkout.sessions.retrieve(object.id, { expand: ['line_items'] });
  assertedId(session?.id, object.id, 'The provider returned a different checkout session.');
  assertedId(session.customer, customer.id, 'Checkout has a different customer.');
  if (session.mode !== 'subscription') {
    return { ...prepared, ignored: true };
  }
  if (
    session.metadata?.userId !== customer.userId ||
    session.client_reference_id !== customer.userId
  ) {
    throw reconciliationError('Checkout is not associated with this account.');
  }
  const subscriptionId = reference(session.subscription);
  const subscription = subscriptionId
    ? assertSubscriptionOwner(
        await providerSubscription(stripe, subscriptionId, customer.id),
        customer
      )
    : null;
  const invoiceId = reference(session.invoice);
  let invoice = null;
  // Checkout's own invoice is stable. Never substitute a later renewal invoice for it.
  if (invoiceId && subscriptionId) {
    invoice = await completeInvoice(stripe, invoiceId);
    assertedId(invoice?.id, invoiceId, 'Checkout invoice has a different provider reference.');
    assertedId(
      invoice.customer,
      customer.id,
      'Checkout invoice has a different provider customer.'
    );
    assertedId(
      invoiceSubscriptionId(invoice),
      subscriptionId,
      'Checkout invoice has a different subscription.'
    );
  }
  return { ...prepared, checkout: session, subscription, invoice };
}
async function currentInvoice(object, stripe, prepared) {
  const { customer } = prepared;
  const invoice = await completeInvoice(stripe, object.id);
  assertedId(invoice?.id, object.id, 'The provider returned a different invoice.');
  assertedId(invoice.customer, customer.id, 'Invoice has a different customer.');
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId) {
    return { ...prepared, ignored: true };
  }
  const eventSubscription = invoiceSubscriptionId(object);
  if (eventSubscription && eventSubscription !== subscriptionId) {
    throw reconciliationError('Invoice subscription changed unexpectedly.');
  }
  const subscription = assertSubscriptionOwner(
    await providerSubscription(stripe, subscriptionId, customer.id),
    customer
  );
  return { ...prepared, invoice, subscription };
}

/** Read the newest provider objects outside the transaction. Only verified event processing calls this. */
async function prepareStripeEvent(event, stripe) {
  const object = event.data.object;
  const customerId = reference(object.customer);
  if (!stripe || !object.id) {
    throw reconciliationError('Current provider verification is required.');
  }
  if (PAYMENT_EVENTS.has(event.type)) {
    return currentProviderPayment(event, stripe, customerId);
  }
  if (!customerId) {
    throw reconciliationError('A provider customer is required.');
  }
  const customer = await verifiedCustomer(stripe, customerId);
  const prepared = {
    eventType: event.type,
    eventCreated: event.created,
    customer,
    checkout: null,
    invoice: null,
    subscription: null,
  };
  if (CHECKOUT_EVENTS.has(event.type)) {
    return currentCheckout(object, stripe, prepared);
  }
  if (INVOICE_EVENTS.has(event.type)) {
    return currentInvoice(object, stripe, prepared);
  }
  if (SUBSCRIPTION_EVENTS.has(event.type)) {
    const deletion = event.type === 'customer.subscription.deleted' ? object : null;
    const subscription = assertSubscriptionOwner(
      await providerSubscription(stripe, object.id, customer.id, deletion),
      customer
    );
    return { ...prepared, subscription };
  }
  return { ...prepared, ignored: true };
}

function singlePriceItem(remote) {
  const items = remote.items?.data;
  return Array.isArray(items) && !remote.items.has_more && items.length === 1 ? items[0] : null;
}

function historicalPricePlan(existing, priceId, interval) {
  return priceId &&
    existing?.metadata?.providerPriceId === priceId &&
    existing.billingInterval === interval
    ? existing.plan
    : null;
}
function intentPricePlan(intent, remote, priceId, interval) {
  return intent &&
    intent.attemptId === remote.metadata?.checkoutIntentId &&
    intent.billingInterval === interval &&
    intent.priceId === priceId &&
    intent.customerId === reference(remote.customer)
    ? intent.planId
    : null;
}

/** Canonical metadata is not billing evidence: the exact paid price must agree. Unknown observed
 * prices are never written back as historical verified evidence.
 */
function providerPlan(remote, existing, intent, item) {
  const price = item?.price;
  const interval = price?.recurring?.interval;
  const priceId = reference(price);
  const unverified = { plan: null, mapped: false, priceId, interval };
  if (
    !priceId ||
    !['month', 'year'].includes(interval) ||
    Number(item.quantity) !== 1 ||
    price.currency !== 'gbp'
  ) {
    return unverified;
  }
  const configured = PAID_PLANS.filter(
    plan => resolvePriceIdForRequest(plan, interval)?.priceId === priceId
  );
  if (configured.length > 1) {
    return unverified;
  }
  const historical = historicalPricePlan(existing, priceId, interval);
  const intentPlan = intentPricePlan(intent, remote, priceId, interval);
  const metadataPlan = remote.metadata?.planId;
  const requested = metadataPlan ? normalisePlanRequest(metadataPlan, interval) : null;
  const plan = metadataPlan ? requested?.planId : configured[0] || historical || intentPlan;
  if (!PAID_PLANS.includes(plan) || (metadataPlan && requested?.billingInterval !== interval)) {
    return unverified;
  }
  const mapped =
    configured.length === 1 ? configured[0] === plan : historical === plan || intentPlan === plan;
  return { plan, mapped, priceId, interval };
}

function providerPeriods(remote, item) {
  const start = iso(item?.current_period_start || remote.current_period_start);
  const end = iso(item?.current_period_end || remote.current_period_end);
  const trialEnd = iso(remote.trial_end);
  return {
    currentPeriodStart: start,
    currentPeriodEnd: end,
    nextBillingDate: end || trialEnd,
    trialStart: iso(remote.trial_start),
    trialEnd,
  };
}
function entitlementEvidence(remote, latest, dates, plan, now) {
  const terminal = TERMINAL.has(remote.status);
  const validTrial = remote.status === 'trialing' && Date.parse(dates.trialEnd) > now;
  const validPaid =
    remote.status === 'active' && Date.parse(dates.currentPeriodEnd) > now && paidInvoice(latest);
  const live = plan.mapped && (validTrial || validPaid);
  const appearsLive = ['active', 'trialing'].includes(remote.status);
  const status = appearsLive && !live ? 'incomplete' : remote.status;
  const review = terminal
    ? null
    : !plan.mapped
      ? 'unrecognized-price'
      : appearsLive && !live
        ? 'payment-or-period-unconfirmed'
        : null;
  return { terminal, status, live, review };
}
function reconciledMetadata(existing, plan, evidence, remote, now) {
  return {
    ...(existing?.metadata || {}),
    providerPriceId: plan.mapped ? plan.priceId : existing?.metadata?.providerPriceId || null,
    observedProviderPriceId: plan.priceId || null,
    providerStatus: remote.status,
    lastProviderReconciliation: new Date(now).toISOString(),
    billingReviewReason: evidence.review,
  };
}

/** Build state from confirmed provider price, actual period, and required paid invoice or trial. */
function planSnapshot(snapshot, existing, intent, now) {
  const { remote, latest } = snapshot;
  const item = singlePriceItem(remote);
  const plan = providerPlan(remote, existing, intent, item);
  const dates = providerPeriods(remote, item);
  const evidence = entitlementEvidence(remote, latest, dates, plan, now);
  const discount = remote.discount?.coupon;
  return {
    mapped: plan.mapped,
    live: evidence.live,
    fields: {
      plan: evidence.terminal ? 'free' : plan.mapped ? plan.plan : existing?.plan || 'free',
      status: evidence.status,
      billingInterval: ['month', 'year'].includes(plan.interval)
        ? plan.interval
        : existing?.billingInterval || null,
      ...dates,
      discountName: discount?.name || discount?.id || null,
      discountPercent: discount?.percent_off ?? null,
      providerStatus: remote.status,
      canceledAt: evidence.terminal ? iso(remote.canceled_at) || new Date(now).toISOString() : null,
      metadata: reconciledMetadata(existing, plan, evidence, remote, now),
    },
  };
}

function checkoutSelection(session) {
  const item = session.line_items?.data?.[0];
  const requested = normalisePlanRequest(
    session.metadata?.planId,
    session.metadata?.billingInterval
  );
  if (
    !requested ||
    !PAID_PLANS.includes(requested.planId) ||
    !['month', 'year'].includes(requested.billingInterval) ||
    session.line_items?.has_more ||
    session.line_items?.data?.length !== 1 ||
    Number(item?.quantity) !== 1 ||
    !reference(item?.price) ||
    item.price.recurring?.interval !== requested.billingInterval ||
    item.price.currency !== 'gbp'
  ) {
    throw reconciliationError('Checkout plan or line items could not be verified.');
  }
  return {
    planId: requested.planId,
    billingInterval: requested.billingInterval,
    priceId: reference(item.price),
  };
}

function eventInvoiceStatus(invoice) {
  return ['draft', 'open', 'paid', 'void', 'uncollectible'].includes(invoice.status)
    ? invoice.status
    : 'open';
}

function effectiveRecord(records, isLiveEntitlement) {
  const ranks = { free: 0, pro: 1, pro_plus: 2 };
  return (
    records
      .filter(row => isLiveEntitlement(row))
      .sort(
        (a, b) =>
          (ranks[b.plan] || 0) - (ranks[a.plan] || 0) ||
          Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0)
      )[0] || null
  );
}

/** Strict database writes, called only inside the fenced webhook transaction. */
function createSubscriptionReconciler({
  db = dbUnified,
  isLiveEntitlement = subscriptionService.isLiveEntitlement,
  now = Date.now,
  uuid = randomUUID,
} = {}) {
  const stamp = () => new Date(now()).toISOString();

  async function readOwner(customer) {
    const missing = () =>
      reconciliationError('The provider customer has no matching NowTrades account.');
    const user = await readBillingOwner(db, customer.userId, missing);
    if (user.stripeCustomerId && user.stripeCustomerId !== customer.id) {
      throw missing();
    }
    await assertCustomerBindings(db, user, customer.id, () =>
      reconciliationError('The provider customer is linked to conflicting accounts.')
    );
    return user;
  }

  function currentIntent(customer) {
    return db.findOne(
      'subscription_checkout_intents',
      { _id: `subscription-checkout:${customer.userId}`, userId: customer.userId },
      STRICT
    );
  }

  function assertIntentSelection(session, customer, intent, selection) {
    if (!intent || intent.attemptId !== session.metadata?.checkoutIntentId) {
      return;
    }
    if (
      intent.customerId !== customer.id ||
      intent.planId !== selection.planId ||
      intent.billingInterval !== selection.billingInterval ||
      intent.priceId !== selection.priceId ||
      (intent.sessionId && intent.sessionId !== session.id)
    ) {
      throw reconciliationError('Checkout does not match the durable account intent.');
    }
  }
  function pendingSessionPayment(row, sessionId) {
    return (
      row.type === 'subscription' &&
      row.status === 'pending' &&
      row.amount === 0 &&
      row.stripePaymentId === sessionId &&
      row.metadata?.sessionId === sessionId
    );
  }

  function unlinkedRefundReceipt(row, paymentIntent) {
    return (
      row.type === 'subscription' &&
      ['refunded', 'partially_refunded'].includes(row.status) &&
      row.stripePaymentId === paymentIntent &&
      row.metadata?.unlinkedProviderRefund === true &&
      !row.metadata.sessionId &&
      !row.metadata.planId &&
      Boolean(row.metadata.providerChargeId)
    );
  }

  function exclusivelyFundsInvoice(invoice, paymentIntent, amount) {
    if (!paidInvoice(invoice) || toPounds(invoice.amount_paid) !== amount) {
      return false;
    }
    if (!Array.isArray(invoice.payments?.data)) {
      return reference(invoice.payment_intent) === paymentIntent;
    }
    const allocations = invoice.payments.data.filter(
      row => row.status === 'paid' && row.amount_paid !== 0
    );
    return (
      allocations.length === 1 &&
      allocations[0].payment?.type === 'payment_intent' &&
      reference(allocations[0].payment.payment_intent) === paymentIntent &&
      toPounds(allocations[0].amount_paid) === amount
    );
  }
  function confirmsCheckoutRefund(receipt, session, invoice, paymentIntent) {
    return (
      paidCheckout(session) &&
      Boolean(invoice?.id) &&
      reference(session.invoice) === invoice.id &&
      exclusivelyFundsInvoice(invoice, paymentIntent, receipt.amount) &&
      Array.isArray(receipt.metadata.providerInvoiceIds) &&
      receipt.metadata.providerInvoiceIds.length === 1 &&
      receipt.metadata.providerInvoiceIds[0] === invoice.id &&
      receipt.currency === session.currency &&
      receipt.amount === toPounds(session.amount_total)
    );
  }

  // A refund may arrive before Checkout replaces its original session placeholder with a
  // payment intent. Only combine complementary records backed by the same verified invoice.
  async function coalesceRefund(rows, session, customer, invoice, paymentIntent) {
    const pending = rows.find(row => pendingSessionPayment(row, session.id));
    const receipt = rows.find(row => unlinkedRefundReceipt(row, paymentIntent));
    if (
      !pending?.id ||
      !receipt?.id ||
      pending.id === receipt.id ||
      !confirmsCheckoutRefund(receipt, session, invoice, paymentIntent)
    ) {
      throw reconciliationError('The checkout has inconsistent local payment references.');
    }
    const removed = await db.deleteOne(
      'payments',
      {
        id: receipt.id,
        userId: customer.userId,
        stripeCustomerId: customer.id,
        stripePaymentId: paymentIntent,
        'metadata.unlinkedProviderRefund': true,
      },
      STRICT
    );
    if (!removed) {
      throw reconciliationError('The refund record changed before reconciliation.');
    }
    return {
      ...pending,
      status: receipt.status,
      amount: receipt.amount,
      metadata: { ...receipt.metadata, ...pending.metadata, unlinkedProviderRefund: false },
    };
  }
  async function exactCheckoutPayment(session, customer, invoice) {
    const references = [{ 'metadata.sessionId': session.id }, { stripePaymentId: session.id }];
    const paymentIntent = checkoutPaymentId(session, invoice);
    if (paymentIntent !== session.id) {
      references.push({ stripePaymentId: paymentIntent });
    }
    const rows = await db.find('payments', { $or: references }, STRICT);
    const inconsistent = rows.some(
      row =>
        row.userId !== customer.userId ||
        row.stripeCustomerId !== customer.id ||
        (row.metadata?.sessionId && row.metadata.sessionId !== session.id)
    );
    if (rows.length === 2 && !inconsistent) {
      return coalesceRefund(rows, session, customer, invoice, paymentIntent);
    }
    if (rows.length > 1 || inconsistent) {
      throw reconciliationError('The checkout has inconsistent local payment references.');
    }
    return rows[0] || null;
  }
  function assertCheckoutPrice(selection, session, intent, existing) {
    const configured = PAID_PLANS.filter(
      plan =>
        resolvePriceIdForRequest(plan, selection.billingInterval)?.priceId === selection.priceId
    );
    const historical = existing?.metadata?.providerPriceId === selection.priceId;
    const reserved =
      intent &&
      intent.attemptId === session.metadata?.checkoutIntentId &&
      intent.priceId === selection.priceId;
    const verified =
      configured.length > 0
        ? configured.length === 1 && configured[0] === selection.planId
        : historical || reserved;
    if (!verified) {
      throw reconciliationError(
        'Checkout price could not be matched to the account billing configuration.'
      );
    }
    if (existing?.metadata?.planId) {
      const prior = normalisePlanRequest(
        existing.metadata.planId,
        existing.metadata.billingInterval
      );
      if (
        prior?.planId !== selection.planId ||
        prior.billingInterval !== selection.billingInterval
      ) {
        throw reconciliationError('The checkout payment plan does not match.');
      }
    }
  }
  function checkoutFields(session, customer, selection, existing, eventType, invoice) {
    const isRefund = ['refunded', 'partially_refunded'].includes(existing?.status);
    const paid = paidCheckout(session);
    const status = isRefund
      ? existing.status
      : paid
        ? 'succeeded'
        : session.status === 'expired'
          ? 'expired'
          : eventType === 'checkout.session.async_payment_failed'
            ? 'failed'
            : 'pending';
    return {
      stripeCustomerId: customer.id,
      stripePaymentId: checkoutPaymentId(session, invoice),
      amount: isRefund ? existing.amount : paid ? (toPounds(session.amount_total) ?? 0) : 0,
      currency: session.currency || 'gbp',
      status,
      type: 'subscription',
      metadata: {
        ...(existing?.metadata || {}),
        sessionId: session.id,
        planId: selection.planId,
        billingInterval: selection.billingInterval,
        providerPaymentStatus: session.payment_status || null,
        providerPriceId: selection.priceId,
        subscriptionId: reference(session.subscription) || null,
        providerInvoiceId: invoice?.id || existing?.metadata?.providerInvoiceId || null,
      },
      updatedAt: stamp(),
    };
  }

  async function upsertCheckoutPayment(session, customer, intent, eventType, invoice) {
    const selection = checkoutSelection(session);
    assertIntentSelection(session, customer, intent, selection);
    const existing = await exactCheckoutPayment(session, customer, invoice);
    assertCheckoutPrice(selection, session, intent, existing);
    const fields = checkoutFields(session, customer, selection, existing, eventType, invoice);
    if (existing) {
      const changed = await db.updateOne(
        'payments',
        { id: existing.id, userId: customer.userId },
        { $set: fields },
        STRICT
      );
      // Unchanged idempotent re-deliveries are valid. A coalesced placeholder must actually be
      // promoted before the refund receipt can be removed in this transaction.
      if (!changed && existing.stripePaymentId !== fields.stripePaymentId) {
        throw reconciliationError('The checkout payment changed before reconciliation.');
      }
      return;
    }
    const result = await db.insertIfAbsent(
      'payments',
      { userId: customer.userId, 'metadata.sessionId': session.id },
      { id: `pay_${uuid()}`, userId: customer.userId, ...fields, createdAt: stamp() }
    );
    if (
      result?.document?.userId !== customer.userId ||
      result.document.stripeCustomerId !== customer.id
    ) {
      throw reconciliationError();
    }
    if (!result.inserted) {
      await db.updateOne(
        'payments',
        { id: result.document.id, userId: customer.userId },
        { $set: fields },
        STRICT
      );
    }
  }

  function invoiceFields(invoice, customer, subscription, existing) {
    const lines = Array.isArray(invoice.lines?.data) ? invoice.lines.data : [];
    const paymentIds = invoicePaymentIds(invoice);
    return {
      subscriptionId: subscription.id,
      userId: customer.userId,
      stripeInvoiceId: invoice.id,
      stripeCustomerId: customer.id,
      stripePaymentIntentId: paymentIds.length === 1 ? paymentIds[0] : null,
      stripePaymentIntentIds: paymentIds,
      invoicePaymentAllocations: invoicePaymentAllocations(invoice),
      paidAmount: toPounds(invoice.amount_paid),
      amount: Number.isFinite(invoice.total) ? invoice.total / 100 : 0,
      currency: invoice.currency || 'gbp',
      status: eventInvoiceStatus(invoice),
      dueDate: iso(invoice.due_date),
      lineItems: lines.map(line => ({
        name: line.description || 'Subscription',
        description: line.description || '',
        quantity: line.quantity || 1,
        unitPrice: Number.isFinite(line.amount)
          ? line.amount / 100 / Math.max(1, line.quantity || 1)
          : 0,
        amount: Number.isFinite(line.amount) ? line.amount / 100 : 0,
      })),
      subtotal: Number.isFinite(invoice.subtotal) ? invoice.subtotal / 100 : 0,
      tax: Number.isFinite(invoice.tax)
        ? invoice.tax / 100
        : (invoice.total_taxes || []).reduce(
            (sum, row) => sum + (Number.isFinite(row.amount) ? row.amount / 100 : 0),
            0
          ),
      attemptCount: Number.isInteger(invoice.attempt_count)
        ? invoice.attempt_count
        : existing?.attemptCount || 0,
      nextPaymentAttempt: iso(invoice.next_payment_attempt),
      ...(paidInvoice(invoice)
        ? { paidAt: iso(invoice.status_transitions?.paid_at) || existing?.paidAt || stamp() }
        : {}),
      metadata: { ...(existing?.metadata || {}), stripeInvoiceNumber: invoice.number || '' },
      updatedAt: stamp(),
    };
  }

  async function upsertInvoice(invoice, customer, subscription) {
    const matches = await db.find('invoices', { stripeInvoiceId: invoice.id }, STRICT);
    if (
      matches.length > 1 ||
      matches.some(row => row.userId !== customer.userId || row.subscriptionId !== subscription.id)
    ) {
      throw reconciliationError('The invoice has inconsistent local account references.');
    }
    const existing = matches[0];
    const fields = invoiceFields(invoice, customer, subscription, existing);
    if (existing) {
      await db.updateOne(
        'invoices',
        { id: existing.id, userId: customer.userId },
        { $set: fields },
        STRICT
      );
      return {
        ...existing,
        ...fields,
        previousAttemptCount: existing.attemptCount || 0,
        previousStatus: existing.status,
      };
    }
    const result = await db.insertIfAbsent(
      'invoices',
      { stripeInvoiceId: invoice.id },
      { id: `inv_${uuid()}`, ...fields, createdAt: stamp() }
    );
    if (
      result?.document?.userId !== customer.userId ||
      result.document.subscriptionId !== subscription.id
    ) {
      throw reconciliationError();
    }
    if (!result.inserted) {
      await db.updateOne(
        'invoices',
        { id: result.document.id, userId: customer.userId },
        { $set: fields },
        STRICT
      );
    }
    return { ...result.document, ...fields, previousAttemptCount: 0, previousStatus: null };
  }

  function pendingFields(existing, remote, snapshot) {
    const pending = existing?.pendingPlan || null;
    const scheduleId = existing?.metadata?.stripeScheduleId || null;
    const terminal = TERMINAL.has(remote.status);
    if (
      terminal ||
      (pending && snapshot.mapped && pending === snapshot.fields.plan) ||
      (pending === 'free' && !remote.cancel_at_period_end) ||
      (scheduleId && Object.hasOwn(remote, 'schedule') && reference(remote.schedule) !== scheduleId)
    ) {
      return {
        pendingPlan: null,
        pendingBillingInterval: null,
        cancelAtPeriodEnd: terminal ? false : Boolean(remote.cancel_at_period_end),
        metadata: { ...snapshot.fields.metadata, stripeScheduleId: null },
      };
    }
    return {
      pendingPlan: pending,
      cancelAtPeriodEnd: Boolean(remote.cancel_at_period_end || (pending && scheduleId)),
      metadata: snapshot.fields.metadata,
    };
  }

  async function upsertSubscription(snapshot, customer, intent) {
    const remote = snapshot.remote;
    const records = await db.find('subscriptions', { stripeSubscriptionId: remote.id }, STRICT);
    if (
      records.length > 1 ||
      records.some(row => row.userId !== customer.userId || row.stripeCustomerId !== customer.id)
    ) {
      throw reconciliationError('The subscription has inconsistent local ownership.');
    }
    const existing = records[0];
    if (!remote.metadata?.userId && !existing) {
      throw reconciliationError('No account metadata is attached to this provider subscription.');
    }
    const normalized = planSnapshot(snapshot, existing, intent, now());
    const fields = {
      userId: customer.userId,
      stripeSubscriptionId: remote.id,
      stripeCustomerId: customer.id,
      ...normalized.fields,
      ...pendingFields(existing, remote, normalized),
      updatedAt: stamp(),
    };
    if (existing) {
      await db.updateOne(
        'subscriptions',
        { id: existing.id, userId: customer.userId },
        { $set: fields },
        STRICT
      );
      return { ...existing, ...fields };
    }
    const result = await db.insertIfAbsent(
      'subscriptions',
      { stripeSubscriptionId: remote.id },
      {
        id: `sub_${uuid()}`,
        ...fields,
        billingHistory: [],
        createdAt: stamp(),
      }
    );
    if (
      result?.document?.userId !== customer.userId ||
      result.document.stripeCustomerId !== customer.id
    ) {
      throw reconciliationError();
    }
    if (!result.inserted) {
      await db.updateOne(
        'subscriptions',
        { id: result.document.id, userId: customer.userId },
        { $set: fields },
        STRICT
      );
    }
    return { ...result.document, ...fields };
  }

  async function syncAccess(userId) {
    const records = await db.find('subscriptions', { userId }, STRICT);
    const selected = effectiveRecord(records, isLiveEntitlement);
    const tier = selected?.plan || 'free';
    const fields = {
      subscriptionId: selected?.id || null,
      subscriptionTier: tier,
      isPro: tier !== 'free',
      proExpiresAt:
        tier !== 'free'
          ? (selected.status === 'trialing'
              ? selected.trialEnd || selected.currentPeriodEnd
              : selected.currentPeriodEnd) || null
          : null,
      updatedAt: stamp(),
    };
    await db.updateOne('users', { id: userId }, { $set: fields }, STRICT);
    const suppliers = await db.find('suppliers', { ownerUserId: userId }, STRICT);
    const supplierFields = {
      subscriptionTier: tier,
      isPro: fields.isPro,
      proExpiresAt: fields.proExpiresAt,
      updatedAt: fields.updatedAt,
    };
    for (const supplier of suppliers) {
      await db.updateOne(
        'suppliers',
        { id: supplier.id, ownerUserId: userId },
        { $set: supplierFields },
        STRICT
      );
    }
    return { tier, selected };
  }

  function refundFields(current, existing, invoiceIds) {
    const refundAmount = toPounds(current.amount_refunded);
    if (refundAmount === null) {
      throw reconciliationError('Provider refund amount is unavailable.');
    }
    const original = toPounds(current.amount);
    const complete = current.refunded === true || (original > 0 && refundAmount >= original);
    const status = complete
      ? 'refunded'
      : refundAmount > 0
        ? 'partially_refunded'
        : existing?.status || 'succeeded';
    const prior = existing?.metadata || {};
    return {
      status,
      metadata: {
        ...prior,
        refundAmount,
        providerChargeId: current.id,
        providerInvoiceIds: [
          ...new Set([
            ...(Array.isArray(prior.providerInvoiceIds) ? prior.providerInvoiceIds : []),
            ...invoiceIds,
          ]),
        ],
        refundedAt: prior.refundAmount === refundAmount ? prior.refundedAt || stamp() : stamp(),
      },
      updatedAt: stamp(),
    };
  }
  async function recordUnlinkedRefund(prepared, paymentIntentId) {
    const invoiceIds = prepared.refundInvoices;
    if (!invoiceIds.length) {
      return [];
    }
    const user = await readOwner(prepared.customer);
    const current = prepared.payment;
    const fields = refundFields(current, null, invoiceIds);
    const result = await db.insertIfAbsent(
      'payments',
      { stripePaymentId: paymentIntentId },
      {
        id: `pay_${uuid()}`,
        userId: user.id,
        stripeCustomerId: prepared.customer.id,
        stripePaymentId: paymentIntentId,
        amount: toPounds(current.amount),
        currency: current.currency || 'gbp',
        type: 'subscription',
        ...fields,
        metadata: { ...fields.metadata, unlinkedProviderRefund: true },
        createdAt: stamp(),
      }
    );
    if (
      result?.document?.userId !== user.id ||
      result.document.stripeCustomerId !== prepared.customer.id
    ) {
      throw reconciliationError('The refund payment belongs to another account.');
    }
    if (!result.inserted) {
      const currentFields = refundFields(current, result.document, invoiceIds);
      await db.updateOne(
        'payments',
        { id: result.document.id, userId: user.id },
        { $set: currentFields },
        STRICT
      );
    }
    return [];
  }
  function providerPaymentFields(current, existing) {
    if (['refunded', 'partially_refunded'].includes(existing.status)) {
      return null;
    }
    const status =
      current.status === 'succeeded'
        ? 'succeeded'
        : ['requires_payment_method', 'canceled'].includes(current.status)
          ? 'failed'
          : 'pending';
    return {
      status,
      metadata: { ...(existing.metadata || {}), providerPaymentStatus: current.status },
      updatedAt: stamp(),
    };
  }
  async function reconcilePayment(prepared) {
    const current = prepared.payment;
    const paymentIntentId = prepared.refund ? reference(current.payment_intent) : current.id;
    if (!paymentIntentId) {
      return [];
    }
    const matching = await db.find('payments', { stripePaymentId: paymentIntentId }, STRICT);
    if (!matching.length) {
      return prepared.refund ? recordUnlinkedRefund(prepared, paymentIntentId) : [];
    }
    if (
      matching.length !== 1 ||
      matching[0].userId !== prepared.customer.userId ||
      matching[0].stripeCustomerId !== prepared.customer.id
    ) {
      throw reconciliationError('The provider payment has conflicting local ownership.');
    }
    const record = matching[0];
    await readOwner(prepared.customer);
    const fields = prepared.refund
      ? refundFields(current, record, prepared.refundInvoices)
      : providerPaymentFields(current, record);
    if (fields) {
      await db.updateOne(
        'payments',
        { id: record.id, userId: prepared.customer.userId },
        { $set: fields },
        STRICT
      );
    }
    return [];
  }

  function failedInvoiceEffect(prepared, sub, user, record) {
    const currentFailure =
      prepared.eventType === 'invoice.payment_failed' && !paidInvoice(prepared.invoice);
    const unavailable = !['active', 'trialing', 'canceled', 'incomplete_expired'].includes(
      prepared.subscription.remote.status
    );
    const newAttempt =
      record.previousStatus !== record.status || record.previousAttemptCount < record.attemptCount;
    return currentFailure && unavailable && newAttempt
      ? {
          kind: 'paymentFailed',
          user,
          record: sub,
          invoice: prepared.invoice,
          attemptedAt: iso(prepared.eventCreated) || stamp(),
        }
      : null;
  }
  async function invoiceEffects(prepared, sub, user) {
    if (!prepared.invoice) {
      return [];
    }
    const invoice = prepared.invoice;
    const record = await upsertInvoice(invoice, prepared.customer, sub);
    if (!paidInvoice(invoice)) {
      const failed = failedInvoiceEffect(prepared, sub, user, record);
      return failed ? [failed] : [];
    }
    const history = Array.isArray(sub.billingHistory) ? sub.billingHistory : [];
    if (history.some(row => row.invoiceId === record.id || row.stripeInvoiceId === invoice.id)) {
      return [];
    }
    const entry = {
      invoiceId: record.id,
      stripeInvoiceId: invoice.id,
      amount: toPounds(invoice.amount_paid) ?? toPounds(invoice.total) ?? 0,
      currency: invoice.currency || 'gbp',
      paid: true,
      date: record.paidAt || stamp(),
    };
    await db.updateOne(
      'subscriptions',
      { id: sub.id, userId: user.id },
      { $set: { billingHistory: [...history, entry] } },
      STRICT
    );
    return Number(invoice.amount_paid) > 0 && isLiveEntitlement(sub)
      ? [{ kind: 'partnerBonus', userId: user.id }]
      : [];
  }
  function accessEffects(user, before, after, snapshot, sub, previousContract) {
    const effects = [];
    if (after.tier !== 'free' && (!before || before.plan === 'free')) {
      effects.push({ kind: 'activated', user, record: after.selected, remote: snapshot.remote });
    }
    const rank = { free: 0, pro: 1, pro_plus: 2 };
    const endedPaidContract =
      after.tier === 'free' &&
      TERMINAL.has(snapshot.remote.status) &&
      Boolean(rank[previousContract?.plan]) &&
      ['active', 'trialing', 'past_due', 'paused', 'unpaid'].includes(previousContract.status);
    if (endedPaidContract || (rank[after.tier] || 0) < (rank[before?.plan] || 0)) {
      effects.push({ kind: 'enforceLimits', userId: user.id });
      if (endedPaidContract) {
        effects.push({
          kind: 'cancelled',
          user,
          record: previousContract,
          endedAt: sub.canceledAt,
        });
      }
    }
    return effects;
  }
  /** Reconcile one authoritative provider observation atomically and return post-commit effects. */
  async function apply(prepared) {
    if (prepared.ignored) {
      return [];
    }
    if (prepared.payment) {
      return reconcilePayment(prepared);
    }
    const user = await readOwner(prepared.customer);
    const intent = await currentIntent(prepared.customer);
    const beforeRows = await db.find('subscriptions', { userId: user.id }, STRICT);
    const before = effectiveRecord(beforeRows, isLiveEntitlement);
    if (prepared.checkout) {
      await upsertCheckoutPayment(
        prepared.checkout,
        prepared.customer,
        intent,
        prepared.eventType,
        prepared.invoice
      );
    }
    const snapshot = prepared.subscription;
    // Unpaid Checkout cannot activate a subscription. Later verified provider events can.
    if (
      !snapshot ||
      (prepared.checkout &&
        !paidCheckout(prepared.checkout) &&
        ['active', 'trialing'].includes(snapshot.remote.status))
    ) {
      return [];
    }
    const previousContract = beforeRows.find(
      row => row.stripeSubscriptionId === snapshot.remote.id
    );
    const sub = await upsertSubscription(snapshot, prepared.customer, intent);
    const billingEffects = await invoiceEffects(prepared, sub, user);
    const after = await syncAccess(user.id);
    return [
      ...billingEffects.filter(effect => effect.kind !== 'paymentFailed' || after.tier === 'free'),
      ...accessEffects(user, before, after, snapshot, sub, previousContract),
    ];
  }

  return { apply };
}

module.exports = {
  prepareStripeEvent,
  reconciledEvent,
  createSubscriptionReconciler,
  stripeSubscriptionReconciler: createSubscriptionReconciler(),
  invoiceSubscriptionId,
  paidInvoice,
  paidCheckout,
  effectiveRecord,
  planSnapshot,
};
