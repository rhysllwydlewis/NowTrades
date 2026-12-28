'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');

test('isolated PostgreSQL: Stripe event claims, stale-worker fences, owner synchronization and atomic retry', async () => {
  if (
    process.env.CI !== 'true' ||
    process.env.NODE_ENV !== 'test' ||
    process.env.E2E_MODE !== 'full' ||
    process.env.NOWTRADES_LOCAL_ACCEPTANCE !== 'true'
  ) {
    throw Error('Requires isolated local acceptance environment');
  }
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/nowtrades_e2e');
  assert.equal(url.search, '');
  process.env.STRIPE_PRO_PRICE_ID = 'price_webhook_acceptance_pro';
  process.env.STRIPE_PRO_PLUS_PRICE_ID = 'price_webhook_acceptance_plus';
  const db = require('../../db');
  const dbUnified = require('../../db-unified');
  const { createWebhookClaims } = require('../../services/stripeWebhookClaims');
  const {
    createSubscriptionReconciler,
    prepareStripeEvent,
  } = require('../../services/stripeSubscriptionReconciliation');
  const key = randomUUID();
  const userId = `usr_webhook_acceptance_${key}`;
  const supplierId = `sup_webhook_acceptance_${key}`;
  const customer = { id: `cus_webhook_acceptance_${key}`, metadata: { userId } };
  let clock = Date.now();
  const now = Math.floor(clock / 1000);
  const sub = {
    id: `sub_webhook_acceptance_${key}`,
    customer: customer.id,
    status: 'active',
    metadata: { userId, planId: 'pro' },
    current_period_start: now,
    current_period_end: now + 30 * 86400,
    latest_invoice: `in_webhook_acceptance_${key}`,
    items: {
      data: [
        {
          quantity: 1,
          price: {
            id: 'price_webhook_acceptance_pro',
            currency: 'gbp',
            unit_amount: 2900,
            recurring: { interval: 'month' },
          },
        },
      ],
    },
  };
  const invoice = {
    id: sub.latest_invoice,
    customer: customer.id,
    subscription: sub.id,
    status: 'paid',
    amount_paid: 2900,
    total: 2900,
    amount_remaining: 0,
    currency: 'gbp',
    attempt_count: 1,
    lines: { data: [] },
  };
  const copy = x => structuredClone(x);
  const stripe = {
    customers: {
      retrieve: async id => {
        assert.equal(id, customer.id);
        return copy(customer);
      },
    },
    subscriptions: {
      retrieve: async id => {
        assert.equal(id, sub.id);
        return copy(sub);
      },
    },
    invoices: {
      retrieve: async id => {
        assert.equal(id, invoice.id);
        return copy(invoice);
      },
    },
  };
  const eventIds = [];
  const event = (type, object) => {
    const id = `evt_webhook_acceptance_${key}_${eventIds.length}`;
    eventIds.push(id);
    return { id, type, data: { object: copy(object) } };
  };
  const strict = { throwOnError: true };
  const claims = createWebhookClaims({
    db: dbUnified,
    getClient: () => db.getClient(),
    now: () => clock,
  });
  const reconciler = createSubscriptionReconciler({ db: dbUnified, now: () => clock });
  const getUser = () => dbUnified.findOne('users', { id: userId }, strict);
  const getSub = () => dbUnified.findOne('subscriptions', { stripeSubscriptionId: sub.id }, strict);
  const runEvent = (evt, service = reconciler) =>
    claims.run(
      evt,
      () => prepareStripeEvent(evt, stripe),
      p => service.apply(p)
    );
  try {
    await dbUnified.initializeDatabase();
    await dbUnified.insertOne(
      'users',
      { id: userId, email: `${userId}@example.invalid`, subscriptionTier: 'free', isPro: false },
      strict
    );
    await dbUnified.insertOne(
      'suppliers',
      { id: supplierId, ownerUserId: userId, isPro: false },
      strict
    );
    const activated = event('customer.subscription.created', sub);
    await dbUnified.insertOne(
      'users',
      { id: userId + '-duplicate', stripeCustomerId: customer.id },
      strict
    );
    await assert.rejects(runEvent(activated), /conflicting accounts/);
    assert.equal(await getSub(), null);
    assert.equal((await getUser()).isPro, false);
    await dbUnified.deleteOne('users', { id: userId + '-duplicate' }, strict);
    const faulty = {
      ...dbUnified,
      updateOne: async (name, ...args) => {
        if (name === 'suppliers') {
          throw Error('isolated forced DB failure after earlier writes');
        }
        return dbUnified.updateOne(name, ...args);
      },
    };
    const bad = createSubscriptionReconciler({ db: faulty, now: () => clock });
    await assert.rejects(runEvent(activated, bad), /forced DB failure/);
    assert.equal(await getSub(), null);
    assert.equal((await getUser()).isPro, false);
    const recovered = await runEvent(activated);
    assert.equal(recovered.duplicate, false);
    assert.equal((await getUser()).isPro, true);
    assert.equal((await dbUnified.findOne('suppliers', { id: supplierId }, strict)).isPro, true);
    assert.equal((await runEvent(activated)).duplicate, true);
    sub.status = 'past_due';
    invoice.status = 'open';
    invoice.amount_remaining = 2900;
    invoice.attempt_count = 2;
    await runEvent(event('invoice.payment_failed', invoice));
    assert.equal((await getSub()).status, 'past_due');
    assert.equal((await getUser()).isPro, false);
    sub.status = 'active';
    invoice.status = 'paid';
    invoice.amount_remaining = 0;
    const billed = event('invoice.paid', invoice);
    const payment = await runEvent(billed);
    assert.equal(payment.effects.find(effect => effect.kind === 'partnerBonus').userId, userId);
    assert.equal((await getUser()).isPro, true);
    const retried = await runEvent(billed);
    assert.equal(retried.duplicate, true);
    assert.equal(retried.effects[0].kind, 'partnerBonus');
    await claims.completeEffect(billed.id, retried.effects[0].key);
    assert.deepEqual((await runEvent(billed)).effects, []);
    await runEvent(event('invoice.payment_succeeded', invoice));
    assert.equal((await dbUnified.find('invoices', { userId }, strict)).length, 1);
    assert.equal((await getSub()).billingHistory.length, 1);
    sub.metadata.planId = 'pro_plus';
    sub.items.data[0].price.id = 'price_webhook_acceptance_plus';
    await runEvent(event('customer.subscription.updated', sub));
    const plus = await getSub();
    assert.equal(plus.plan, 'pro_plus');
    await dbUnified.updateOne(
      'subscriptions',
      { id: plus.id },
      {
        $set: {
          pendingPlan: 'pro',
          metadata: { ...plus.metadata, stripeScheduleId: 'sched_acceptance' },
        },
      },
      strict
    );
    await runEvent(event('customer.subscription.updated', sub));
    assert.equal((await getSub()).pendingPlan, 'pro');
    assert.equal((await getSub()).cancelAtPeriodEnd, true);
    sub.metadata.planId = 'pro';
    sub.items.data[0].price.id = 'price_webhook_acceptance_pro';
    await runEvent(event('customer.subscription.updated', sub));
    assert.equal((await getSub()).plan, 'pro');
    assert.equal((await getSub()).pendingPlan, null);
    const held = event('customer.subscription.updated', sub);
    let release, entered;
    const gate = new Promise(resolve => {
      release = resolve;
    });
    const started = new Promise(resolve => {
      entered = resolve;
    });
    const stale = claims.run(
      held,
      async () => {
        const snapshot = await prepareStripeEvent(held, stripe);
        entered();
        await gate;
        return snapshot;
      },
      p => reconciler.apply(p)
    );
    await started;
    try {
      await assert.rejects(
        runEvent(event('customer.subscription.updated', sub)),
        /being processed/
      );
      clock += 121000;
      sub.status = 'canceled';
      await runEvent(event('customer.subscription.deleted', sub));
    } finally {
      const rejection = assert.rejects(stale, /retry required/);
      release();
      await rejection;
    }
    assert.equal((await getUser()).subscriptionTier, 'free');
    assert.equal((await getSub()).status, 'canceled');
    assert.equal((await dbUnified.findOne('suppliers', { id: supplierId }, strict)).isPro, false);
    const subscriptionService = require('../../services/subscriptionService');
    assert.equal(await subscriptionService.checkFeatureAccess(userId, 'analytics'), false);
  } finally {
    await dbUnified.deleteOne('users', { id: userId + '-duplicate' }, strict);
    for (const id of eventIds) {
      await dbUnified.deleteOne('webhook_events', { eventId: id }, strict);
    }
    await dbUnified.deleteOne(
      'stripe_webhook_resource_claims',
      { _id: `stripe-resource:${customer.id}` },
      strict
    );
    for (const name of ['payments', 'subscriptions', 'invoices']) {
      await dbUnified.deleteMany(name, { userId }, strict);
    }
    await dbUnified.deleteOne('suppliers', { id: supplierId, ownerUserId: userId }, strict);
    await dbUnified.deleteOne('users', { id: userId }, strict);
    await db.close();
  }
});
