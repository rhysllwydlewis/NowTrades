'use strict';

const { randomUUID } = require('node:crypto');
const database = require('../db-unified');
const { readBillingOwner, assertCustomerBindings } = require('./billingCustomerBindings');
const {
  checkoutSubscriptionRecords,
  conflictingSubscription,
  CONTRACT_CONFLICT_MESSAGE,
} = require('./subscriptionCheckoutGuard');

const COLLECTION = 'subscription_checkout_intents';
const STRICT = Object.freeze({ throwOnError: true });
const TERMINAL_PROVIDER_SUBSCRIPTION = new Set(['canceled', 'incomplete_expired']);
const CLOSED = 'closed';
const MAX_RETRIES = 10;
const MAX_LIST_PAGES = 10;
const SESSION_LIFETIME_SECONDS = 2 * 60 * 60;
const MIN_STRIPE_CREATION_WINDOW_SECONDS = 30 * 60;

function checkoutError(code, message, statusCode = 409) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  error.checkoutIntentError = true;
  return error;
}

const unavailable = () =>
  checkoutError(
    'CHECKOUT_STATUS_UNAVAILABLE',
    'Could not verify the previous checkout. Check billing or contact support before trying again.',
    503
  );
const competing = () =>
  checkoutError(
    'CHECKOUT_IN_PROGRESS',
    'An earlier checkout is still open. Continue or cancel it from your subscription page before choosing another plan.'
  );
const completed = () =>
  checkoutError(
    'CHECKOUT_CONFIRMATION_PENDING',
    'An earlier checkout completed. Check your subscription or manage the existing billing before attempting another payment.'
  );
const providerId = value => (typeof value === 'string' ? value : value?.id);
const sameSelection = (record, selection) =>
  record.planId === selection.planId &&
  record.billingInterval === selection.billingInterval &&
  record.priceId === selection.priceId;
const slotKey = userId => `subscription-checkout:${userId}`;

function trustedCheckoutUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.hostname === 'checkout.stripe.com' &&
      !url.username &&
      !url.password &&
      !url.port
    );
  } catch {
    return false;
  }
}

/** Provider list results must be complete; absence from a truncated or failed list proves nothing. */
async function providerList(list, params) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const result = await list({
      ...params,
      limit: 100,
      ...(cursor ? { starting_after: cursor } : {}),
    });
    if (!Array.isArray(result?.data) || typeof result.has_more !== 'boolean') {
      throw unavailable();
    }
    rows.push(...result.data);
    if (!result.has_more) {
      return rows;
    }
    const next = result.data.at(-1)?.id;
    if (!next || next === cursor) {
      throw unavailable();
    }
    cursor = next;
  }
  throw unavailable();
}

function allowedSelection(selection) {
  return (
    ['pro', 'pro_plus'].includes(selection?.planId) &&
    ['month', 'year'].includes(selection.billingInterval) &&
    typeof selection.priceId === 'string' &&
    selection.priceId.length > 0
  );
}

/** Authoritative account slot. One unresolved provider operation survives concurrent requests and restarts. */
function createCheckoutIntentService({
  db = database,
  readSubscriptionRecords = checkoutSubscriptionRecords,
  findConflict = conflictingSubscription,
  now = Date.now,
  uuid = randomUUID,
} = {}) {
  async function ensureStorage() {
    try {
      await db.initializeDatabase();
      // The historic mongodb label is the authoritative PostgreSQL compatibility adapter.
      // Never create a payment intent against the local fallback file store.
      if (db.getDatabaseType() !== 'mongodb' || !db.getDatabaseStatus().connected) {
        throw unavailable();
      }
    } catch {
      throw unavailable();
    }
  }

  function validRecord(record, userId) {
    if (!record) {
      return null;
    }
    if (
      record._id !== slotKey(userId) ||
      record.userId !== userId ||
      !Number.isSafeInteger(record.version) ||
      record.version < 1 ||
      typeof record.attemptId !== 'string' ||
      !record.attemptId ||
      !Number.isFinite(Date.parse(record.createdAt)) ||
      !['reserved', 'creating', 'open', 'completed', 'cancelling', CLOSED].includes(record.state) ||
      !allowedSelection(record)
    ) {
      throw unavailable();
    }
    return record;
  }

  async function read(userId) {
    return validRecord(await db.findOne(COLLECTION, { _id: slotKey(userId) }, STRICT), userId);
  }

  function newRecord(user, selection, previous = null) {
    const userId = user.id;
    return {
      _id: slotKey(userId),
      userId,
      ...selection,
      attemptId: uuid(),
      version: (previous?.version || 0) + 1,
      state: 'reserved',
      createdAt: new Date(now()).toISOString(),
      updatedAt: new Date(now()).toISOString(),
      customerId: previous?.customerId || null,
      customerParams: { email: user.email, name: user.name || '', metadata: { userId } },
      providerConfig: null,
      sessionId: null,
      subscriptionId: null,
      adopted: false,
      terminalEvidence: null,
    };
  }

  async function cas(record, changes) {
    const next = {
      ...record,
      ...changes,
      version: record.version + 1,
      updatedAt: new Date(now()).toISOString(),
    };
    const changed = await db.updateOne(
      COLLECTION,
      {
        _id: record._id,
        userId: record.userId,
        attemptId: record.attemptId,
        version: record.version,
      },
      { $set: Object.fromEntries(Object.entries(next).filter(([key]) => key !== '_id')) },
      STRICT
    );
    return changed ? next : null;
  }

  async function reserve(user, selection) {
    const userId = user.id;
    const current = await read(userId);
    if (!current) {
      const result = await db.insertIfAbsent(
        COLLECTION,
        { _id: slotKey(userId) },
        newRecord(user, selection)
      );
      return validRecord(result?.document, userId);
    }
    if (current.state === CLOSED) {
      const next = newRecord(user, selection, current);
      return cas(current, next);
    }
    return current;
  }

  function close(record, evidence) {
    return cas(record, {
      state: CLOSED,
      terminalEvidence: evidence,
      providerConfig: null,
      customerParams: null,
      closedAt: new Date(now()).toISOString(),
    });
  }

  async function requireNoContract(userId) {
    const subscriptions = await readSubscriptionRecords(userId);
    if (findConflict(subscriptions)) {
      throw checkoutError('SUBSCRIPTION_ALREADY_EXISTS', CONTRACT_CONFLICT_MESSAGE, 400);
    }
    return subscriptions;
  }

  /** Verify all known customer records, not just whichever local record happened to be newest. */
  async function checkedCustomers(record, user, stripe, subscriptions) {
    const [owner, payments] = await Promise.all([
      readBillingOwner(db, user.id, unavailable),
      db.find('payments', { userId: user.id }, STRICT),
    ]);
    if (!Array.isArray(payments) || payments.some(row => row?.userId !== user.id)) {
      throw unavailable();
    }
    const ids = [
      ...new Set(
        [
          owner.stripeCustomerId,
          record.customerId,
          ...subscriptions.map(row => row.stripeCustomerId),
          ...payments.filter(row => row.userId === user.id).map(row => row.stripeCustomerId),
        ].filter(Boolean)
      ),
    ];
    const verified = [];
    for (const id of ids) {
      await assertCustomerBindings(db, owner, id, unavailable);
      const customer = await stripe.customers.retrieve(id);
      if (customer?.deleted === true) {
        if (owner.stripeCustomerId === id) {
          throw unavailable();
        }
        continue;
      }
      if (customer?.id !== id || customer.metadata?.userId !== user.id) {
        throw unavailable();
      }
      verified.push(customer.id);
    }
    if (verified.length) {
      return verified;
    }
    // Customer creation also uses the durable attempt identity. Retrying with a different
    // customer would defeat even Stripe's session idempotency guarantees.
    if (record.customerParams?.metadata?.userId !== user.id) {
      throw unavailable();
    }
    const customer = await stripe.customers.create(
      {
        ...record.customerParams,
      },
      { idempotencyKey: `nt-customer-${record.attemptId}` }
    );
    if (!customer?.id || customer?.metadata?.userId !== user.id) {
      throw unavailable();
    }
    await assertCustomerBindings(db, owner, customer.id, unavailable);
    return [customer.id];
  }

  async function checkReservedOwner(record) {
    if (record.customerId) {
      const owner = await readBillingOwner(db, record.userId, unavailable);
      if (owner.stripeCustomerId && owner.stripeCustomerId !== record.customerId) {
        throw unavailable();
      }
      await assertCustomerBindings(db, owner, record.customerId, unavailable);
    }
  }

  /** Check legacy open sessions and remote contracts for the account before any new session is created. */
  async function scanKnownBilling(customerIds, stripe) {
    const open = [];
    for (const customerId of customerIds) {
      // List checkout sessions before subscriptions: a session completing between the two
      // observations must be covered by the completed-session or subscription check.
      const sessions = await providerList(params => stripe.checkout.sessions.list(params), {
        customer: customerId,
        status: 'open',
      });
      for (const entry of sessions) {
        if (entry.mode !== 'subscription') {
          continue;
        }
        const session = await stripe.checkout.sessions.retrieve(entry.id, {
          expand: ['line_items'],
        });
        if (providerId(session?.customer) !== customerId) {
          throw unavailable();
        }
        if (session.status === 'open') {
          open.push(session);
        } else if (session.status === 'complete') {
          throw completed();
        } else if (session.status !== 'expired') {
          throw unavailable();
        }
      }
      const finished = await providerList(params => stripe.checkout.sessions.list(params), {
        customer: customerId,
        status: 'complete',
      });
      const subscriptions = await providerList(params => stripe.subscriptions.list(params), {
        customer: customerId,
        status: 'all',
      });
      if (
        subscriptions.some(
          row =>
            providerId(row.customer) !== customerId ||
            !TERMINAL_PROVIDER_SUBSCRIPTION.has(row.status)
        )
      ) {
        throw checkoutError('BILLING_RECOVERY_REQUIRED', CONTRACT_CONFLICT_MESSAGE);
      }
      // A complete legacy checkout without a confirmed ended subscription is unresolved.
      for (const session of finished) {
        if (session.mode !== 'subscription') {
          continue;
        }
        const subscriptionId = providerId(session.subscription);
        if (
          providerId(session.customer) !== customerId ||
          !subscriptionId ||
          !subscriptions.some(
            row => row.id === subscriptionId && TERMINAL_PROVIDER_SUBSCRIPTION.has(row.status)
          )
        ) {
          throw completed();
        }
      }
    }
    if (open.length > 1) {
      throw checkoutError(
        'MULTIPLE_CHECKOUTS',
        'More than one earlier checkout is open. Contact support before attempting another payment.'
      );
    }
    return open[0] || null;
  }

  function sessionSelection(session) {
    const items = session?.line_items?.data;
    if (
      !Array.isArray(items) ||
      session.line_items.has_more ||
      items.length !== 1 ||
      items[0].quantity !== 1
    ) {
      throw unavailable();
    }
    const selection = {
      planId: session.metadata?.planId,
      billingInterval: session.metadata?.billingInterval,
      priceId: providerId(items[0].price),
    };
    if (!allowedSelection(selection)) {
      throw unavailable();
    }
    return selection;
  }

  function validateSession(record, session) {
    if (
      !session?.id ||
      (record.sessionId && record.sessionId !== session.id) ||
      session.mode !== 'subscription' ||
      providerId(session.customer) !== record.customerId ||
      session.client_reference_id !== record.userId ||
      session.metadata?.userId !== record.userId ||
      (!record.adopted && session.metadata?.checkoutIntentId !== record.attemptId) ||
      !sameSelection(record, sessionSelection(session))
    ) {
      throw unavailable();
    }
    return session;
  }

  function buildProviderConfig(record, input) {
    const config = {
      ...input,
      expires_at: Math.floor(now() / 1000) + SESSION_LIFETIME_SECONDS,
      expand: ['line_items'],
      metadata: { ...input.metadata, checkoutIntentId: record.attemptId },
      subscription_data: {
        ...input.subscription_data,
        metadata: { ...input.subscription_data?.metadata, checkoutIntentId: record.attemptId },
      },
    };
    if (
      config.mode !== 'subscription' ||
      providerId(config.customer) !== record.customerId ||
      config.client_reference_id !== record.userId ||
      config.metadata.userId !== record.userId ||
      config.metadata.planId !== record.planId ||
      config.metadata.billingInterval !== record.billingInterval ||
      config.subscription_data.metadata.userId !== record.userId ||
      config.subscription_data.metadata.planId !== record.planId ||
      config.subscription_data.metadata.billingInterval !== record.billingInterval ||
      !Array.isArray(config.line_items) ||
      config.line_items.length !== 1 ||
      config.line_items[0].price !== record.priceId ||
      config.line_items[0].quantity !== 1 ||
      config.after_expiration ||
      config.payment_link
    ) {
      throw unavailable();
    }
    return config;
  }

  /** Only a CAS winner can persist provider parameters. A canceled reservation never reaches Stripe. */
  async function prepare(record, user, stripe, buildConfig) {
    const subscriptions = await requireNoContract(user.id);
    const customers = await checkedCustomers(record, user, stripe, subscriptions);
    const previous = await scanKnownBilling(customers, stripe);
    if (previous) {
      const adopted = {
        ...record,
        ...sessionSelection(previous),
        customerId: providerId(previous.customer),
        sessionId: previous.id,
        adopted: true,
      };
      validateSession(adopted, previous);
      return cas(record, {
        planId: adopted.planId,
        billingInterval: adopted.billingInterval,
        priceId: adopted.priceId,
        customerId: adopted.customerId,
        sessionId: adopted.sessionId,
        adopted: true,
        customerParams: null,
        state: 'open',
      });
    }
    const candidate = { ...record, customerId: customers[0] };
    const config = buildProviderConfig(candidate, await buildConfig(candidate.customerId));
    return cas(record, {
      customerId: candidate.customerId,
      providerConfig: config,
      customerParams: null,
      state: 'creating',
    });
  }

  async function locateUnknown(record, stripe) {
    const sessions = await providerList(params => stripe.checkout.sessions.list(params), {
      customer: record.customerId,
      created: { gte: Math.floor(Date.parse(record.createdAt) / 1000) - 10 },
    });
    const matches = sessions.filter(row => row.metadata?.checkoutIntentId === record.attemptId);
    if (matches.length !== 1) {
      // A list with no match does not prove a timed-out create request can never complete.
      throw unavailable();
    }
    return stripe.checkout.sessions.retrieve(matches[0].id, { expand: ['line_items'] });
  }

  async function observe(record, session, stripe) {
    validateSession(record, session);
    if (record.state === 'completed' && session.status !== 'complete') {
      throw unavailable();
    }
    if (session.status === 'expired') {
      return { record: await close(record, 'provider-session-expired'), session: null };
    }
    if (session.status === 'complete') {
      const subscriptionId = providerId(session.subscription);
      if (subscriptionId) {
        const remote = await stripe.subscriptions.retrieve(subscriptionId);
        if (
          remote?.id !== subscriptionId ||
          providerId(remote.customer) !== record.customerId ||
          remote.metadata?.userId !== record.userId
        ) {
          throw unavailable();
        }
        if (TERMINAL_PROVIDER_SUBSCRIPTION.has(remote.status)) {
          return { record: await close(record, 'provider-subscription-terminal'), session: null };
        }
      }
      const next =
        record.state === 'completed' && record.sessionId === session.id
          ? record
          : await cas(record, {
              state: 'completed',
              sessionId: session.id,
              subscriptionId: subscriptionId || null,
            });
      return { record: next, session: null };
    }
    if (
      session.status !== 'open' ||
      !trustedCheckoutUrl(session.url) ||
      record.state === 'completed'
    ) {
      throw unavailable();
    }
    const currentState = record.state === 'cancelling' ? 'cancelling' : 'open';
    const next =
      record.state === currentState && record.sessionId === session.id
        ? record
        : await cas(record, { state: currentState, sessionId: session.id });
    return { record: next, session };
  }

  async function observeKnown(record, stripe) {
    if (!record.sessionId) {
      throw unavailable();
    }
    return observe(
      record,
      await stripe.checkout.sessions.retrieve(record.sessionId, { expand: ['line_items'] }),
      stripe
    );
  }

  async function observeCreation(record, stripe, allowCreate) {
    if (
      !record.providerConfig ||
      !record.customerId ||
      record.providerConfig.metadata?.checkoutIntentId !== record.attemptId ||
      record.providerConfig.customer !== record.customerId ||
      record.providerConfig.metadata?.userId !== record.userId ||
      record.providerConfig.line_items?.[0]?.price !== record.priceId
    ) {
      throw unavailable();
    }
    const deadline = record.providerConfig.expires_at - MIN_STRIPE_CREATION_WINDOW_SECONDS;
    const canRetry =
      allowCreate && Number.isFinite(deadline) && Math.floor(now() / 1000) < deadline;
    // Never regenerate parameters or an idempotency key after a timeout. Do not create
    // after the persisted expiry window; reconcile provider evidence or fail closed.
    if (!canRetry) {
      return observe(record, await locateUnknown(record, stripe), stripe);
    }
    const created = await stripe.checkout.sessions.create(record.providerConfig, {
      idempotencyKey: `nt-checkout-${record.attemptId}`,
    });
    if (!created?.id) {
      throw unavailable();
    }
    // Stripe idempotent repeats return the first response, not today's session state.
    return observe(
      record,
      await stripe.checkout.sessions.retrieve(created.id, { expand: ['line_items'] }),
      stripe
    );
  }

  async function createOrResume({ user, selection, stripe, buildConfig }) {
    if (!user?.id || !allowedSelection(selection) || typeof buildConfig !== 'function') {
      throw checkoutError('INVALID_CHECKOUT', 'Choose a valid plan and billing interval.', 400);
    }
    try {
      await ensureStorage();
      let activeAttempt = null;
      for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        await requireNoContract(user.id);
        const record = activeAttempt ? await read(user.id) : await reserve(user, selection);
        if (!record) {
          continue;
        }
        if (activeAttempt && (record.attemptId !== activeAttempt || record.state === CLOSED)) {
          throw checkoutError(
            'CHECKOUT_CHANGED',
            'The earlier checkout changed or was cancelled. Confirm your selection again.'
          );
        }
        activeAttempt = record.attemptId;
        if (record.state === 'cancelling') {
          throw checkoutError(
            'CHECKOUT_CANCELLATION_PENDING',
            'The earlier checkout is being cancelled. Check it again from your subscription page.'
          );
        }
        await checkReservedOwner(record);
        const same = sameSelection(record, selection);
        if (record.state === 'reserved') {
          if (!same) {
            throw competing();
          }
          await prepare(record, user, stripe, buildConfig);
          continue;
        }
        if (record.state === CLOSED) {
          continue;
        }
        const observed =
          record.state === 'creating'
            ? await observeCreation(record, stripe, same)
            : await observeKnown(record, stripe);
        if (!observed.record) {
          continue;
        }
        if (observed.record.state === CLOSED) {
          // This request itself verified a terminal provider state. An explicit cancellation
          // has its own earlier CAS marker and therefore could not be mistaken for this case.
          activeAttempt = null;
          continue;
        }
        if (observed.record.state === 'completed') {
          throw completed();
        }
        if (!sameSelection(observed.record, selection)) {
          throw competing();
        }
        // If a cancellation or another generation won the CAS between provider observation and
        // this return, never hand back the previous generation's checkout URL.
        const latest = await read(user.id);
        if (
          latest?.attemptId !== observed.record.attemptId ||
          latest.state !== 'open' ||
          latest.sessionId !== observed.session?.id
        ) {
          continue;
        }
        return {
          session: observed.session,
          planId: latest.planId,
          billingInterval: latest.billingInterval,
        };
      }
      throw unavailable();
    } catch (error) {
      if (error.checkoutIntentError === true) {
        throw error;
      }
      throw unavailable();
    }
  }

  /** Explicit cancellation never cancels a subscription or rotates an unknown provider outcome. */
  async function cancel({ userId, attemptId, stripe }) {
    if (!userId) {
      throw checkoutError('INVALID_CHECKOUT', 'Sign in first.', 401);
    }
    if (typeof attemptId !== 'string' || !attemptId) {
      throw checkoutError('INVALID_CHECKOUT', 'Choose the pending checkout to cancel.', 400);
    }
    try {
      await ensureStorage();
      for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        let record = await read(userId);
        if (!record || record.attemptId !== attemptId) {
          throw checkoutError(
            'CHECKOUT_CHANGED',
            'The pending checkout changed. Review it before cancelling.'
          );
        }
        if (record.state === CLOSED) {
          return { cancelled: true };
        }
        if (record.state === 'reserved') {
          if (await close(record, 'user-cancelled-before-provider')) {
            return { cancelled: true };
          }
          continue;
        }
        await checkReservedOwner(record);
        if (record.state !== 'completed' && record.state !== 'cancelling') {
          // Fence all prior create/resume requests before asking the provider to expire a session.
          record = await cas(record, { state: 'cancelling' });
          if (!record) {
            continue;
          }
        }
        const observed = record.sessionId
          ? await observeKnown(record, stripe)
          : await observeCreation(record, stripe, false);
        if (!observed.record) {
          continue;
        }
        if (observed.record.state === CLOSED) {
          return { cancelled: true };
        }
        if (observed.record.state === 'completed') {
          throw completed();
        }
        let expired = null;
        try {
          expired = await stripe.checkout.sessions.expire(observed.session.id);
        } catch {
          // Completion and expiration can race; only an authoritative terminal response can close.
          expired = await stripe.checkout.sessions.retrieve(observed.session.id, {
            expand: ['line_items'],
          });
        }
        // Expire responses need not expand line items. Re-read and verify full authority.
        if (!expired?.line_items) {
          expired = await stripe.checkout.sessions.retrieve(observed.session.id, {
            expand: ['line_items'],
          });
        }
        const after = await observe(observed.record, expired, stripe);
        if (after.record?.state === CLOSED) {
          return { cancelled: true };
        }
        if (after.record?.state === 'completed') {
          throw completed();
        }
        if (after.record?.state === 'open' || after.record?.state === 'cancelling') {
          throw unavailable();
        }
      }
      throw unavailable();
    } catch (error) {
      if (error.checkoutIntentError === true) {
        throw error;
      }
      throw unavailable();
    }
  }

  /** Re-read this completed attempt without creating checkout or cancelling a contract. */
  async function recheckCompleted({ userId, attemptId, stripe }) {
    if (!userId || typeof attemptId !== 'string' || !attemptId) {
      throw checkoutError('INVALID_CHECKOUT', 'Choose the completed checkout to check.', 400);
    }
    try {
      await ensureStorage();
      const record = await read(userId);
      if (
        !record ||
        record.attemptId !== attemptId ||
        !['completed', CLOSED].includes(record.state)
      ) {
        throw checkoutError('CHECKOUT_CHANGED', 'This checkout changed. Refresh its status.');
      }
      if (record.state === CLOSED) {return { closed: true };}
      await checkReservedOwner(record);
      const observed = await observeKnown(record, stripe);
      if (!observed.record) {throw unavailable();}
      return { closed: observed.record.state === CLOSED };
    } catch (error) {
      if (error.checkoutIntentError) {throw error;}
      throw unavailable();
    }
  }

  /** Public-to-owner status only: no customer/session IDs, provider parameters, or URLs. */
  async function summary(userId) {
    await ensureStorage();
    const record = await read(userId);
    return !record || record.state === CLOSED
      ? null
      : {
          state: record.state,
          planId: record.planId,
          billingInterval: record.billingInterval,
          attemptId: record.attemptId,
        };
  }

  return { createOrResume, cancel, recheckCompleted, summary };
}
/** Persist the hosted payment reference once, even if two routes resume the same intent. */
async function recordCheckoutPayment(userId, session, selection, db = database) {
  const customerId = providerId(session?.customer);
  if (
    !userId ||
    !session?.id ||
    !customerId ||
    session.metadata?.userId !== userId ||
    !allowedSelection(selection) ||
    session.metadata.planId !== selection.planId ||
    session.metadata.billingInterval !== selection.billingInterval ||
    session.line_items?.data?.length !== 1 ||
    providerId(session.line_items.data[0].price) !== selection.priceId
  ) {
    throw unavailable();
  }
  try {
    const timestamp = new Date().toISOString();
    const result = await db.insertIfAbsent(
      'payments',
      { userId, 'metadata.sessionId': session.id },
      {
        id: `pay_${randomUUID()}`,
        userId,
        stripeCustomerId: customerId,
        stripePaymentId: session.id,
        amount: 0,
        currency: 'gbp',
        status: 'pending',
        type: 'subscription',
        metadata: {
          sessionId: session.id,
          planId: selection.planId,
          billingInterval: selection.billingInterval,
        },
        createdAt: timestamp,
        updatedAt: timestamp,
      }
    );
    const record = result?.document;
    if (
      record?.userId !== userId ||
      record.stripeCustomerId !== customerId ||
      record.metadata?.sessionId !== session.id ||
      record.metadata.planId !== selection.planId ||
      record.metadata.billingInterval !== selection.billingInterval
    ) {
      throw unavailable();
    }
  } catch {
    // The provider session itself remains reserved and can be resumed. Never create a second
    // checkout just because recording this reference failed.
    throw unavailable();
  }
}

const checkoutIntents = createCheckoutIntentService();
module.exports = {
  createCheckoutIntentService,
  checkoutIntents,
  recordCheckoutPayment,
  COLLECTION,
};
