'use strict';

const assert = require('node:assert/strict');
process.env.STRIPE_PRO_PRICE_ID = 'price_pro_monthly';
process.env.STRIPE_PRO_YEARLY_PRICE_ID = 'price_pro_yearly';
process.env.STRIPE_PRO_PLUS_PRICE_ID = 'price_plus_monthly';
process.env.STRIPE_PRO_PLUS_YEARLY_PRICE_ID = 'price_plus_yearly';

// The isolated scenario exercises the production services with injected fake storage/provider.
// Silence startup dependencies and prohibit accidental use of the actual database/mail transport.
const Module = require('node:module');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const stub = new Map(
  [
    ['db-unified.js', {}],
    ['db.js', {}],
    ['services/subscriptionService.js', {}],
    ['utils/logger.js', { info() {}, warn() {}, error() {}, debug() {} }],
    [
      'utils/postmark.js',
      {
        sendMail: async () => {
          throw Error('Unexpected synthetic email');
        },
      },
    ],
  ].map(([relative, value]) => [path.join(root, relative), value])
);
const originalLoad = Module._load;
let createWebhookClaims, createSubscriptionReconciler, prepareStripeEvent, processWebhookEvent;
try {
  Module._load = function (request, parent, isMain) {
    if (request.startsWith('.') && parent?.filename) {
      let filename = path.resolve(path.dirname(parent.filename), request);
      if (!path.extname(filename)) {
        filename += '.js';
      }
      if (stub.has(filename)) {
        return stub.get(filename);
      }
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  ({ createWebhookClaims } = require('../../services/stripeWebhookClaims'));
  ({
    createSubscriptionReconciler,
    prepareStripeEvent,
  } = require('../../services/stripeSubscriptionReconciliation'));
  ({ processWebhookEvent } = require('../../webhooks/stripeWebhookHandler'));
} finally {
  Module._load = originalLoad;
}

const clone = value => structuredClone(value);
const valueAt = (value, key) => key.split('.').reduce((parent, field) => parent?.[field], value);
function matches(value, filter) {
  return Object.entries(filter).every(([field, expected]) => {
    if (field === '$or') {
      return expected.some(candidate => matches(value, candidate));
    }
    const current = valueAt(value, field);
    if (expected && typeof expected === 'object' && '$ne' in expected) {
      return current !== expected.$ne;
    }
    return current === expected;
  });
}

function createFixture() {
  let clock = Date.now(),
    counter = 0,
    failOnCollection = null;
  const id = () => `synthetic-${++counter}`;
  const database = new Map();
  const collection = name => {
    if (!database.has(name)) {
      database.set(name, []);
    }
    return database.get(name);
  };
  function seed(name, record) {
    collection(name).push(clone(record));
  }
  function record(name, filter) {
    return collection(name).find(row => matches(row, filter));
  }
  function all(name) {
    return collection(name);
  }
  const db = {
    initializeDatabase: async () => {},
    getDatabaseType: () => 'mongodb',
    getDatabaseStatus: () => ({ connected: true }),
    async find(name, filter) {
      return clone(collection(name).filter(row => matches(row, filter)));
    },
    async findOne(name, filter) {
      return clone(record(name, filter) || null);
    },
    async insertIfAbsent(name, filter, document) {
      const existing = record(name, filter);
      if (existing) {
        return { inserted: false, document: clone(existing) };
      }
      const row = { _id: id(), ...clone(document) };
      seed(name, row);
      return { inserted: true, document: clone(row) };
    },
    deleteOne(name, filter) {
      const idx = collection(name).findIndex(row => matches(row, filter));
      if (idx < 0) {
        return false;
      }
      collection(name).splice(idx, 1);
      return true;
    },
    async updateOne(name, filter, update) {
      if (failOnCollection === name) {
        throw new Error('isolated transaction failure');
      }
      const row = record(name, filter);
      if (!row) {
        return false;
      }
      const before = JSON.stringify(row);
      Object.assign(row, clone(update.$set || {}));
      for (const [key, val] of Object.entries(update.$addToSet || {})) {
        row[key] = row[key] || [];
        if (!row[key].includes(val)) {
          row[key].push(val);
        }
      }
      return before !== JSON.stringify(row);
    },
  };
  const getClient = () => ({
    startSession: () => ({
      async withTransaction(work) {
        const backup = clone(database);
        try {
          return await work();
        } catch (error) {
          database.clear();
          for (const [name, rows] of backup) {
            database.set(name, rows);
          }
          throw error;
        }
      },
      async endSession() {},
    }),
  });
  const isLive = row =>
    Boolean(
      row &&
      ['active', 'trialing'].includes(row.status) &&
      (row.plan === 'free' ||
        Date.parse(row.currentPeriodEnd) > clock ||
        Date.parse(row.trialEnd) > clock ||
        (!row.stripeSubscriptionId && !row.currentPeriodEnd && row.status === 'active'))
    );
  const claims = createWebhookClaims({ db, getClient, now: () => clock, uuid: id });
  const reconciler = createSubscriptionReconciler({
    db,
    isLiveEntitlement: isLive,
    now: () => clock,
    uuid: id,
  });
  seed('users', {
    id: 'usr_buyer',
    email: 'buyer@example.invalid',
    subscriptionTier: 'free',
    isPro: false,
  });
  seed('users', {
    id: 'usr_other',
    email: 'other@example.invalid',
    subscriptionTier: 'free',
    isPro: false,
  });
  seed('suppliers', { id: 'supplier_1', ownerUserId: 'usr_buyer', isPro: false });
  seed('suppliers', { id: 'supplier_other', ownerUserId: 'usr_other', isPro: false });
  const now = Math.floor(clock / 1000),
    later = now + 30 * 86400;
  const customer = { id: 'cus_1', metadata: { userId: 'usr_buyer' } };
  const price = {
    id: 'price_pro_monthly',
    unit_amount: 2900,
    currency: 'gbp',
    recurring: { interval: 'month' },
  };
  const sub = {
    id: 'sub_1',
    customer: customer.id,
    status: 'active',
    metadata: { userId: 'usr_buyer', planId: 'pro' },
    current_period_start: now,
    current_period_end: later,
    cancel_at_period_end: false,
    latest_invoice: 'in_1',
    items: { data: [{ id: 'si_1', quantity: 1, price }] },
  };
  const invoice = {
    id: 'in_1',
    customer: customer.id,
    parent: { type: 'subscription_details', subscription_details: { subscription: sub.id } },
    status: 'paid',
    amount_paid: 2900,
    amount_remaining: 0,
    total: 2900,
    subtotal: 2900,
    currency: 'gbp',
    lines: { data: [] },
    attempt_count: 1,
    status_transitions: { paid_at: now },
  };
  const checkout = {
    id: 'cs_1',
    customer: customer.id,
    mode: 'subscription',
    status: 'complete',
    payment_status: 'paid',
    subscription: sub.id,
    payment_intent: 'pi_1',
    client_reference_id: 'usr_buyer',
    metadata: { userId: 'usr_buyer', planId: 'pro', billingInterval: 'month' },
    amount_total: 2900,
    currency: 'gbp',
    line_items: { data: [{ quantity: 1, price }] },
  };
  const pi = { id: 'pi_1', customer: customer.id, status: 'succeeded' };
  const charge = {
    id: 'ch_1',
    customer: customer.id,
    payment_intent: pi.id,
    amount: 2900,
    amount_refunded: 0,
    refunded: false,
  };
  const provider = { customer, sub, invoice, checkout, pi, charge };
  const calls = [];
  let retrievalFailure = false,
    effectFailure = false;
  function current(name, objectId) {
    calls.push([name, objectId]);
    if (retrievalFailure) {
      throw new Error('synthetic provider unavailable');
    }
    assert.equal(provider[name].id, objectId);
    return clone(provider[name]);
  }
  const stripe = {
    customers: { retrieve: async objectId => current('customer', objectId) },
    subscriptions: { retrieve: async objectId => current('sub', objectId) },
    invoices: { retrieve: async objectId => current('invoice', objectId) },
    checkout: { sessions: { retrieve: async objectId => current('checkout', objectId) } },
    paymentIntents: { retrieve: async objectId => current('pi', objectId) },
    charges: { retrieve: async objectId => current('charge', objectId) },
    invoicePayments: {
      list: async filter => {
        const rows = provider.invoice.payments?.data || [];
        return {
          data: clone(
            rows.filter(
              row =>
                !filter.payment || row.payment?.payment_intent === filter.payment.payment_intent
            )
          ),
          has_more: false,
        };
      },
    },
  };
  const effects = [];
  async function deliver(eventId, observed, activeClaims) {
    for (const effect of observed) {
      if (effectFailure && effect.key) {
        throw new Error('synthetic post-commit failure');
      }
      effects.push(clone(effect));
      if (effect.key) {
        await activeClaims.completeEffect(eventId, effect.key);
      }
    }
  }
  const event = (type, object, eventId = id()) => ({
    id: eventId,
    type,
    data: { object: clone(object) },
  });
  const run = evt =>
    processWebhookEvent(evt, { stripe, claims, reconciler, deliverEffects: deliver });
  const apply = evt =>
    claims.run(
      evt,
      () => prepareStripeEvent(evt, stripe),
      prepared => reconciler.apply(prepared)
    );
  const getUser = () => record('users', { id: 'usr_buyer' });
  const getSub = () => record('subscriptions', { stripeSubscriptionId: sub.id });
  const getPayment = () => record('payments', { 'metadata.sessionId': checkout.id });
  return {
    db,
    claims,
    reconciler,
    provider,
    stripe,
    calls,
    effects,
    event,
    run,
    apply,
    seed,
    record,
    all,
    getUser,
    getSub,
    getPayment,
    isLive,
    now,
    later,
    failDb: name => {
      failOnCollection = name;
    },
    failProvider: value => {
      retrievalFailure = value;
    },
    failEffect: value => {
      effectFailure = value;
    },
    advance: ms => {
      clock += ms;
    },
  };
}

async function scenarios() {
  const checks = {};
  {
    const f = createFixture();
    f.seed('payments', {
      id: 'other_checkout',
      userId: 'usr_buyer',
      stripeCustomerId: 'cus_1',
      stripePaymentId: 'cs_other',
      status: 'pending',
      metadata: { sessionId: 'cs_other' },
    });
    const event = f.event('checkout.session.completed', f.provider.checkout);
    await f.run(event);
    assert.equal(f.getUser().subscriptionTier, 'pro');
    assert.equal(f.getSub().status, 'active');
    assert.equal(f.getPayment().stripePaymentId, 'pi_1');
    assert.equal(f.record('payments', { id: 'other_checkout' }).status, 'pending');
    assert.equal(f.record('suppliers', { id: 'supplier_1' }).isPro, true);
    assert.equal(f.record('suppliers', { id: 'supplier_other' }).isPro, false);
    checks.exactPaidCheckout = true;
    const callCount = f.calls.length;
    await f.run(event);
    assert.equal(f.calls.length, callCount);
    assert.equal(f.effects.filter(e => e.kind === 'activated').length, 1);
    checks.duplicateEvent = true;
  }
  {
    const f = createFixture();
    f.provider.checkout.payment_status = 'unpaid';
    await f.run(f.event('checkout.session.completed', f.provider.checkout));
    assert.equal(f.getUser().subscriptionTier, 'free');
    assert.equal(f.getPayment().status, 'pending');
    assert.equal(f.getSub(), undefined);
    f.provider.checkout.payment_status = 'paid';
    await f.run(f.event('checkout.session.async_payment_succeeded', f.provider.checkout));
    assert.equal(f.getUser().subscriptionTier, 'pro');
    checks.asyncCheckoutProof = true;
  }
  {
    const f = createFixture();
    f.provider.checkout.subscription = null;
    await f.run(f.event('checkout.session.completed', f.provider.checkout));
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getSub(), undefined);
    checks.missingSubscriptionNoGrant = true;
  }
  {
    const f = createFixture();
    f.provider.sub.status = 'incomplete';
    await f.run(f.event('customer.subscription.created', f.provider.sub));
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getSub().status, 'incomplete');
    checks.incompleteNeverGranted = true;
  }
  {
    const f = createFixture();
    f.provider.invoice.status = 'open';
    f.provider.invoice.amount_remaining = 2900;
    await f.run(f.event('customer.subscription.created', f.provider.sub));
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getSub().status, 'incomplete');
    f.provider.invoice.status = 'paid';
    f.provider.invoice.amount_remaining = 0;
    await f.run(f.event('invoice.paid', f.provider.invoice));
    assert.equal(f.getUser().isPro, true);
    checks.requiredInvoiceProof = true;
  }
  {
    const f = createFixture();
    f.provider.sub.status = 'trialing';
    f.provider.sub.trial_start = f.now;
    f.provider.sub.trial_end = f.now + 14 * 86400;
    f.provider.sub.latest_invoice = null;
    f.provider.checkout.payment_status = 'no_payment_required';
    f.provider.checkout.amount_total = 0;
    await f.run(f.event('checkout.session.completed', f.provider.checkout));
    assert.equal(f.getUser().isPro, true);
    assert.equal(f.getSub().status, 'trialing');
    f.provider.sub.trial_end = f.now - 1;
    await f.run(f.event('customer.subscription.updated', f.provider.sub));
    assert.equal(f.getUser().isPro, false);
    checks.validTrialOnly = true;
  }
  {
    const f = createFixture();
    f.provider.sub.current_period_end = null;
    await f.run(f.event('customer.subscription.updated', f.provider.sub));
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getSub().currentPeriodEnd, null);
    checks.noInventedDates = true;
  }
  {
    const f = createFixture();
    f.provider.checkout.client_reference_id = 'usr_other';
    await assert.rejects(
      f.run(f.event('checkout.session.completed', f.provider.checkout)),
      /account/i
    );
    assert.equal(f.getSub(), undefined);
    assert.equal(f.getPayment(), undefined);
    f.provider.checkout.client_reference_id = 'usr_buyer';
    f.provider.customer.metadata.userId = 'usr_other';
    await assert.rejects(
      f.run(f.event('checkout.session.completed', f.provider.checkout)),
      /account/i
    );
    assert.equal(f.getUser().isPro, false);
    checks.wrongOwnerBlocked = true;
  }
  {
    const f = createFixture();
    f.seed('payments', { id: 'conflict', userId: 'usr_other', stripeCustomerId: 'cus_1' });
    await assert.rejects(
      f.run(f.event('customer.subscription.created', f.provider.sub)),
      /conflicting/i
    );
    assert.equal(f.getSub(), undefined);
    checks.conflictingCustomerBlocked = true;
  }
  {
    const f = createFixture();
    f.seed('users', { id: 'foreign_owner', stripeCustomerId: 'cus_1', isPro: false });
    await assert.rejects(
      f.run(f.event('customer.subscription.created', f.provider.sub)),
      /conflicting/i
    );
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getSub(), undefined);
    checks.userRowOnlyConflictBlocksEntitlement = true;
  }
  {
    const f = createFixture();
    f.provider.sub.items.data[0].price.id = 'price_unknown';
    await f.run(f.event('customer.subscription.created', f.provider.sub));
    assert.equal(f.getUser().isPro, false);
    await f.run(f.event('customer.subscription.updated', f.provider.sub));
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getSub().metadata.providerPriceId, null);
    f.provider.sub.items.data[0].price.id = 'price_pro_monthly';
    delete f.provider.sub.metadata.planId;
    await f.run(f.event('customer.subscription.updated', f.provider.sub));
    assert.equal(f.getUser().isPro, true);
    checks.unknownPriceNeverSelfAuthenticates = true;
  }
  {
    const f = createFixture();
    await f.run(f.event('invoice.paid', f.provider.invoice));
    assert.equal(f.getUser().isPro, true);
    assert.equal(f.all('invoices').length, 1);
    assert.equal(f.getSub().billingHistory.length, 1);
    await f.run(f.event('invoice.payment_succeeded', f.provider.invoice));
    assert.equal(f.getSub().billingHistory.length, 1);
    assert.equal(f.effects.filter(e => e.kind === 'partnerBonus').length, 1);
    checks.invoiceFirstAndLogicalDuplicate = true;
  }
  {
    const f = createFixture();
    f.provider.invoice.amount_paid = 0;
    f.provider.invoice.total = 0;
    await f.run(f.event('invoice.paid', f.provider.invoice));
    assert.equal(f.effects.filter(e => e.kind === 'partnerBonus').length, 0);
    checks.zeroInvoiceNoReward = true;
  }
  {
    const f = createFixture();
    const old = f.event('customer.subscription.updated', f.provider.sub);
    await f.run(f.event('customer.subscription.created', f.provider.sub));
    f.provider.sub.status = 'canceled';
    f.getSub().pendingPlan = 'pro';
    await f.run(f.event('customer.subscription.deleted', f.provider.sub));
    await f.run(old);
    assert.equal(f.getUser().subscriptionTier, 'free');
    assert.equal(f.getSub().status, 'canceled');
    assert.equal(f.getSub().stripeSubscriptionId, 'sub_1');
    assert.equal(f.getSub().pendingPlan, null);
    checks.noOutOfOrderRestoreOrUnbackedDowngrade = true;
  }
  {
    const f = createFixture();
    await f.run(f.event('customer.subscription.created', f.provider.sub));
    f.provider.invoice.status = 'open';
    f.provider.invoice.amount_remaining = 2900;
    f.provider.invoice.attempt_count = 2;
    f.provider.sub.status = 'past_due';
    const failed = f.event('invoice.payment_failed', f.provider.invoice);
    await f.run(failed);
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.effects.filter(e => e.kind === 'paymentFailed').length, 1);
    f.provider.invoice.status = 'paid';
    f.provider.invoice.amount_remaining = 0;
    f.provider.sub.status = 'active';
    await f.run(f.event('invoice.paid', f.provider.invoice));
    await f.run(f.event('invoice.payment_failed', failed.data.object));
    assert.equal(f.getUser().isPro, true);
    assert.equal(f.effects.filter(e => e.kind === 'paymentFailed').length, 1);
    checks.failureRecoveryAndLateFailure = true;
  }
  {
    const f = createFixture();
    await f.run(f.event('customer.subscription.created', f.provider.sub));
    f.getSub().pendingPlan = 'pro';
    f.getSub().plan = 'pro_plus';
    f.getSub().metadata.stripeScheduleId = 'sched_1';
    f.provider.sub.metadata.planId = 'pro_plus';
    f.provider.sub.items.data[0].price.id = 'price_plus_monthly';
    await f.run(f.event('customer.subscription.updated', f.provider.sub));
    assert.equal(f.getSub().pendingPlan, 'pro');
    assert.equal(f.getSub().cancelAtPeriodEnd, true);
    f.provider.sub.metadata.planId = 'pro';
    f.provider.sub.items.data[0].price.id = 'price_pro_monthly';
    await f.run(f.event('customer.subscription.updated', f.provider.sub));
    assert.equal(f.getSub().plan, 'pro');
    assert.equal(f.getSub().pendingPlan, null);
    assert.equal(f.getSub().metadata.stripeScheduleId, null);
    checks.scheduledPriceChangeOnly = true;
  }
  {
    const f = createFixture();
    const event = f.event('customer.subscription.created', f.provider.sub);
    f.failProvider(true);
    await assert.rejects(f.run(event), /unavailable/i);
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getSub(), undefined);
    f.failProvider(false);
    f.failDb('suppliers');
    await assert.rejects(f.run(event), /transaction failure/i);
    assert.equal(f.getSub(), undefined);
    assert.equal(f.getUser().isPro, false);
    f.failDb(null);
    await f.run(event);
    assert.equal(f.getUser().isPro, true);
    checks.providerAndTransactionalRetry = true;
  }
  {
    const f = createFixture();
    const event = f.event('invoice.paid', f.provider.invoice);
    f.failEffect(true);
    await assert.rejects(f.run(event), /post-commit failure/i);
    assert.equal(f.getUser().isPro, true);
    assert.equal(f.getSub().billingHistory.length, 1);
    f.failEffect(false);
    const callCount = f.calls.length;
    await f.run(event);
    assert.equal(f.calls.length, callCount);
    assert.equal(f.effects.filter(e => e.kind === 'partnerBonus').length, 1);
    await f.run(event);
    assert.equal(f.effects.filter(e => e.kind === 'partnerBonus').length, 1);
    checks.durablePostCommitEffect = true;
  }
  {
    const f = createFixture();
    const old = f.event('customer.subscription.created', f.provider.sub);
    let resolveRead, entered;
    const started = new Promise(resolve => {
      entered = resolve;
    });
    const wait = new Promise(resolve => {
      resolveRead = resolve;
    });
    const first = f.claims.run(
      old,
      async () => {
        const snapshot = await prepareStripeEvent(old, f.stripe);
        entered();
        await wait;
        return snapshot;
      },
      p => f.reconciler.apply(p)
    );
    await started;
    await assert.rejects(
      f.apply(f.event('customer.subscription.updated', f.provider.sub)),
      /being processed/i
    );
    f.advance(121000);
    f.provider.sub.status = 'canceled';
    await f.apply(f.event('customer.subscription.deleted', f.provider.sub));
    const firstOutcome = assert.rejects(first, /retry required/i);
    resolveRead();
    await firstOutcome;
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getSub().status, 'canceled');
    checks.customerLeaseFencesStaleWorker = true;
  }
  {
    const f = createFixture();
    f.db.getDatabaseType = () => 'local';
    await assert.rejects(
      f.run(f.event('customer.subscription.created', f.provider.sub)),
      /storage is unavailable/i
    );
    assert.equal(f.getSub(), undefined);
    checks.localFallbackBlocked = true;
  }
  {
    const f = createFixture();
    await f.run(f.event('checkout.session.completed', f.provider.checkout));
    f.provider.charge.amount_refunded = 500;
    await f.run(f.event('charge.refunded', f.provider.charge));
    assert.equal(f.getPayment().status, 'partially_refunded');
    assert.equal(f.getPayment().metadata.refundAmount, 5);
    f.provider.charge.amount_refunded = 2900;
    f.provider.charge.refunded = true;
    await f.run(f.event('charge.refunded', f.provider.charge));
    await f.run(f.event('payment_intent.payment_failed', f.provider.pi));
    assert.equal(f.getPayment().status, 'refunded');
    assert.equal(f.getPayment().metadata.refundAmount, 29);
    checks.refundCannotBeReversedByOldPayment = true;
  }
  {
    const f = createFixture();
    await f.run(f.event('checkout.session.completed', f.provider.checkout));
    f.provider.charge.amount_refunded = 1000;
    const october = f.event('charge.refunded', {
      ...f.provider.charge,
      amount_refunded: 500,
    });
    october.created = Math.floor(Date.UTC(2026, 9, 15) / 1000);
    october.data.previous_attributes = { amount_refunded: 0 };
    const november = f.event('charge.refunded', f.provider.charge);
    november.created = Math.floor(Date.UTC(2026, 10, 4) / 1000);
    november.data.previous_attributes = { amount_refunded: 500 };
    // Newest first, then delayed earlier evidence. Fresh provider totals already include both.
    await f.run(november);
    assert.equal(f.getPayment().metadata.refundAmount, 10);
    assert.deepEqual(f.getPayment().metadata.refundHistory, [
      { fromMinor: 500, toMinor: 1000, date: '2026-11-04T00:00:00.000Z' },
    ]);
    await f.run(october);
    await f.run(october);
    const duplicate = { ...october, id: `${october.id}_logical_duplicate` };
    await f.run(duplicate);
    assert.deepEqual(f.getPayment().metadata.refundHistory, [
      { fromMinor: 0, toMinor: 500, date: '2026-10-15T00:00:00.000Z' },
      { fromMinor: 500, toMinor: 1000, date: '2026-11-04T00:00:00.000Z' },
    ]);
    f.provider.charge.amount_refunded = 1200;
    await f.run(f.event('charge.refunded', f.provider.charge));
    assert.equal(f.getPayment().metadata.refundAmount, 12);
    assert.equal(f.getPayment().metadata.refundHistory.length, 2);
    checks.refundDatesRemainImmutable = true;
  }
  {
    const f = createFixture();
    f.seed('subscriptions', {
      id: 'manual',
      userId: 'usr_buyer',
      status: 'active',
      plan: 'pro_plus',
    });
    await f.run(f.event('customer.subscription.created', f.provider.sub));
    assert.equal(f.getUser().subscriptionTier, 'pro_plus');
    f.provider.sub.status = 'canceled';
    await f.run(f.event('customer.subscription.deleted', f.provider.sub));
    assert.equal(f.getUser().subscriptionTier, 'pro_plus');
    checks.explicitOtherLiveEntitlementPreserved = true;
  }
  {
    const f = createFixture();
    f.provider.checkout.payment_intent = null;
    f.provider.checkout.invoice = f.provider.invoice.id;
    f.provider.invoice.payments = {
      data: [
        {
          id: 'inpay_1',
          invoice: f.provider.invoice.id,
          status: 'paid',
          amount_paid: 2900,
          payment: { type: 'payment_intent', payment_intent: 'pi_1' },
        },
      ],
      has_more: false,
    };
    f.provider.sub.items.data[0].current_period_start = f.now;
    f.provider.sub.items.data[0].current_period_end = f.later;
    delete f.provider.sub.current_period_start;
    delete f.provider.sub.current_period_end;
    await f.run(f.event('checkout.session.completed', f.provider.checkout));
    assert.equal(f.getUser().isPro, true);
    assert.equal(f.getPayment().stripePaymentId, 'pi_1');
    assert.equal(f.getPayment().metadata.providerInvoiceId, 'in_1');
    assert.equal(f.all('invoices')[0].stripePaymentIntentId, 'pi_1');
    assert.equal(f.all('invoices')[0].paidAmount, 29);
    await f.run(f.event('invoice.paid', f.provider.invoice));
    assert.equal(f.getSub().billingHistory.length, 1);
    assert.equal(f.effects.filter(e => e.kind === 'partnerBonus').length, 1);
    checks.cloverInvoiceLinkAndItemPeriods = true;
  }
  {
    const f = createFixture();
    const invoiceId = f.provider.invoice.id;
    f.provider.checkout.payment_intent = null;
    f.provider.checkout.invoice = invoiceId;
    const unpaid = { id: 'inpay_open', invoice: invoiceId, status: 'open' };
    const settled = {
      id: 'inpay_settled',
      invoice: invoiceId,
      status: 'paid',
      amount_paid: 2900,
      payment: { type: 'payment_intent', payment_intent: 'pi_1' },
    };
    f.provider.invoice.payments = { data: [unpaid], has_more: true };
    const pages = [];
    f.stripe.invoicePayments.list = async filter => {
      assert.equal(filter.invoice, invoiceId);
      pages.push(filter.starting_after || null);
      return filter.starting_after === unpaid.id
        ? { data: [settled], has_more: false }
        : { data: [unpaid], has_more: true };
    };
    await f.run(f.event('checkout.session.completed', f.provider.checkout));
    assert.deepEqual(pages, [null, unpaid.id]);
    assert.equal(f.getPayment().stripePaymentId, 'pi_1');
    assert.deepEqual(f.all('invoices')[0].stripePaymentIntentIds, ['pi_1']);
    checks.checkoutReadsEveryInvoicePaymentPage = true;
  }
  {
    const f = createFixture();
    f.provider.invoice.payments = {
      data: [
        {
          id: 'inpay_1',
          invoice: f.provider.invoice.id,
          status: 'paid',
          amount_paid: 2900,
          payment: { type: 'payment_intent', payment_intent: 'pi_1' },
        },
      ],
      has_more: false,
    };
    f.provider.charge.amount_refunded = 500;
    await f.run(f.event('charge.refunded', f.provider.charge));
    assert.equal(f.getUser().isPro, false);
    const refund = f.record('payments', { stripePaymentId: 'pi_1' });
    assert.equal(refund.status, 'partially_refunded');
    assert.deepEqual(refund.metadata.providerInvoiceIds, ['in_1']);
    await f.run(f.event('invoice.paid', f.provider.invoice));
    assert.equal(f.all('payments').length, 1);
    assert.equal(f.all('invoices').length, 1);
    checks.renewalRefundBeforeInvoiceRecorded = true;
  }
  {
    const f = createFixture();
    const { invoice, checkout, charge } = f.provider;
    checkout.invoice = invoice.id;
    invoice.payments = {
      data: [
        {
          id: 'inpay_1',
          invoice: invoice.id,
          status: 'paid',
          amount_paid: 2900,
          payment: { type: 'payment_intent', payment_intent: 'pi_1' },
        },
      ],
      has_more: false,
    };
    f.seed('payments', {
      id: 'original-payment',
      userId: 'usr_buyer',
      stripeCustomerId: checkout.customer,
      status: 'pending',
      type: 'subscription',
      amount: 0,
      currency: 'gbp',
      stripePaymentId: checkout.id,
      metadata: { sessionId: checkout.id, planId: 'pro', billingInterval: 'month' },
    });
    charge.amount_refunded = 500;
    await f.run(f.event('charge.refunded', charge));
    assert.equal(f.all('payments').length, 2);
    const receipt = f.record('payments', { stripePaymentId: 'pi_1' });
    receipt.metadata.providerInvoiceIds = ['in_unrelated'];
    await assert.rejects(
      f.run(f.event('checkout.session.completed', checkout)),
      /inconsistent local payment/
    );
    assert.equal(f.all('payments').length, 2);
    f.record('payments', { stripePaymentId: 'pi_1' }).metadata.providerInvoiceIds = [
      invoice.id,
      'in_another',
    ];
    await assert.rejects(
      f.run(f.event('checkout.session.completed', checkout)),
      /inconsistent local payment/
    );
    assert.equal(f.all('payments').length, 2);
    f.record('payments', { stripePaymentId: 'pi_1' }).metadata.providerInvoiceIds = [invoice.id];
    invoice.payments.data[0].amount_paid = 2000;
    await assert.rejects(
      f.run(f.event('checkout.session.completed', checkout)),
      /inconsistent local payment/
    );
    assert.equal(f.all('payments').length, 2);
    invoice.payments.data[0].amount_paid = 2900;
    // Fixture transactions replace rows on rollback: always reacquire the current reference.
    f.record('payments', { stripePaymentId: 'pi_1' }).metadata.providerInvoiceIds = [invoice.id];
    const update = f.db.updateOne;
    f.db.updateOne = (name, ...args) => (name === 'payments' ? false : update(name, ...args));
    await assert.rejects(f.run(f.event('checkout.session.completed', checkout)), /payment changed/);
    assert.equal(f.all('payments').length, 2);
    f.db.updateOne = update;
    await f.run(f.event('checkout.session.completed', checkout));
    await f.run(f.event('checkout.session.completed', checkout));
    await f.run(f.event('invoice.paid', invoice));
    assert.equal(f.all('payments').length, 1);
    assert.equal(f.getPayment().id, 'original-payment');
    assert.equal(f.getPayment().status, 'partially_refunded');
    assert.equal(f.getPayment().metadata.refundAmount, 5);
    assert.equal(f.getPayment().metadata.providerChargeId, charge.id);
    assert.equal(f.getUser().isPro, true);
    checks.earlyRefundMergedOnlyWithExactCheckout = true;
  }
  {
    const f = createFixture();
    await f.run(f.event('customer.subscription.created', f.provider.sub));
    f.advance((f.later - f.now + 10) * 1000);
    assert.equal(f.isLive(f.getSub()), false);
    f.provider.sub.status = 'canceled';
    await f.run(f.event('customer.subscription.deleted', f.provider.sub));
    await f.run(f.event('customer.subscription.deleted', f.provider.sub));
    assert.equal(f.effects.filter(x => x.kind === 'cancelled').length, 1);
    assert.equal(f.effects.filter(x => x.kind === 'enforceLimits').length, 1);
    checks.expiredPeriodCancellationOnce = true;
  }
  {
    const f = createFixture();
    f.provider.checkout.payment_intent = null;
    f.provider.checkout.invoice = f.provider.invoice.id;
    f.provider.invoice.customer = 'cus_wrong';
    await assert.rejects(
      f.run(f.event('checkout.session.completed', f.provider.checkout)),
      /invoice has a different provider customer|current invoice has a different customer/i
    );
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getPayment(), undefined);
    checks.unrelatedInvoiceBlocked = true;
  }
  {
    const f = createFixture();
    f.seed('payments', {
      id: 'foreign',
      userId: 'usr_other',
      stripeCustomerId: 'cus_other',
      stripePaymentId: 'pi_1',
      status: 'succeeded',
    });
    await assert.rejects(
      f.run(f.event('checkout.session.completed', f.provider.checkout)),
      /inconsistent local payment references/i
    );
    assert.equal(f.getUser().isPro, false);
    checks.foreignPaymentReferenceBlocked = true;
  }
  {
    const f = createFixture();
    f.provider.checkout.status = 'expired';
    f.provider.checkout.payment_status = 'unpaid';
    f.provider.checkout.subscription = null;
    await f.run(f.event('checkout.session.expired', f.provider.checkout));
    assert.equal(f.getPayment().status, 'expired');
    assert.equal(f.getUser().isPro, false);
    checks.expiredCheckoutNoGrant = true;
  }
  {
    const f = createFixture();
    // This is the precise shape of the retired dashboard-only GET-config/POST-checkout flow.
    delete f.provider.checkout.client_reference_id;
    delete f.provider.checkout.metadata.billingInterval;
    delete f.provider.sub.metadata.userId;
    await assert.rejects(
      f.run(f.event('checkout.session.completed', f.provider.checkout)),
      /not associated/
    );
    assert.equal(f.getUser().isPro, false);
    assert.equal(f.getSub(), undefined);
    // Separately verified contract-level ownership makes a subsequent signed event actionable;
    // never mint a new Checkout or grant access from the old unbound return URL.
    f.provider.sub.metadata.userId = f.provider.customer.metadata.userId;
    await f.run(f.event('customer.subscription.updated', f.provider.sub));
    assert.equal(f.getUser().isPro, true);
    checks.unboundLegacyCheckoutRequiresIndependentContractEvidence = true;
  }
  return checks;
}

module.exports = { createFixture, scenarios };
if (require.main === module) {
  scenarios()
    .then(results => console.log(JSON.stringify(results)))
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}
