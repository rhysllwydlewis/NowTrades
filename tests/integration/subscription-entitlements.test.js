/**
 * Integration tests for subscription entitlement handling.
 *
 * Covers every lifecycle transition and verifies that:
 *   - The correct plan / tier is stored in the subscriptions collection
 *   - Feature access (checkFeatureAccess / resolveEffectiveTier) reflects the change
 *   - User record isPro / subscriptionTier stays in sync
 *   - Webhook idempotency rejects duplicate events
 *
 * Scenarios:
 *   1. New purchase → entitlements active
 *   2. Upgrade       → entitlements updated immediately
 *   3. Downgrade     → entitlements preserved until period end, then lowered
 *   4. Cancel at period end → access until currentPeriodEnd, then free
 *   5. Cancel immediately  → access removed immediately
 *   6. Payment failed / past_due → entitlements removed
 *   7. Webhook idempotency → duplicate events ignored
 *   8. Pending downgrade applied via handleSubscriptionDeleted
 */

'use strict';

process.env.STRIPE_PRO_PRICE_ID = 'price_pro_test';
process.env.STRIPE_PRO_PLUS_PRICE_ID = 'price_plus_test';

jest.mock('../../db-unified');
jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('../../utils/postmark', () => ({ sendMail: jest.fn().mockResolvedValue({}) }));
jest.mock('../../services/partnerService', () => ({
  awardSubscriptionBonus: jest.fn().mockResolvedValue({}),
}));

const dbUnified = require('../../db-unified');
const subscriptionService = require('../../services/subscriptionService');
const { resolveEffectiveTier, requireSubscription } = require('../../middleware/subscriptionGate');
const {
  processWebhookEvent,
  isEventAlreadyProcessed,
} = require('../../webhooks/stripeWebhookHandler');
const { createWebhookClaims } = require('../../services/stripeWebhookClaims');
const { createSubscriptionReconciler } = require('../../services/stripeSubscriptionReconciliation');

// ── Shared mock state ─────────────────────────────────────────────────────────

let mockSubscriptions = [];
let mockUsers = [];
let mockWebhookEvents = [];

let otherCollections = new Map();
let webhookCounter = 0;
function rowsFor(name) {
  if (name === 'subscriptions') {
    return mockSubscriptions;
  }
  if (name === 'users') {
    return mockUsers;
  }
  if (name === 'webhook_events') {
    return mockWebhookEvents;
  }
  if (!otherCollections.has(name)) {
    otherCollections.set(name, []);
  }
  return otherCollections.get(name);
}
function matchRecord(row, filter) {
  if (typeof filter === 'function') {
    return filter(row);
  }
  if (typeof filter === 'string') {
    return row.id === filter;
  }
  return Object.entries(filter || {}).every(([key, expected]) => {
    if (key === '$or') {
      return expected.some(candidate => matchRecord(row, candidate));
    }
    const value = key.split('.').reduce((parent, part) => parent?.[part], row);
    if (expected && typeof expected === 'object') {
      if ('$ne' in expected) {
        return value !== expected.$ne;
      }
      if ('$in' in expected) {
        return expected.$in.includes(value);
      }
    }
    return value === expected;
  });
}
function setupMocks() {
  dbUnified.initializeDatabase.mockResolvedValue(undefined);
  dbUnified.getDatabaseType.mockReturnValue('mongodb');
  dbUnified.getDatabaseStatus.mockReturnValue({ connected: true });
  dbUnified.read.mockImplementation(async name => [...rowsFor(name)]);
  dbUnified.insertOne.mockImplementation(async (name, data) => {
    rowsFor(name).push(data);
    return data;
  });
  dbUnified.insertIfAbsent.mockImplementation(async (name, filter, data) => {
    const existing = rowsFor(name).find(row => matchRecord(row, filter));
    if (existing) {
      return { inserted: false, document: existing };
    }
    rowsFor(name).push(data);
    return { inserted: true, document: data };
  });
  dbUnified.updateOne.mockImplementation(async (name, filter, update) => {
    const rows = rowsFor(name);
    const index = rows.findIndex(row => matchRecord(row, filter));
    if (index < 0) {
      return false;
    }
    const current = rows[index];
    const next = { ...current, ...(update.$set || {}) };
    for (const [key, val] of Object.entries(update.$addToSet || {})) {
      next[key] = [...new Set([...(current[key] || []), val])];
    }
    rows[index] = next;
    return true;
  });
  dbUnified.write.mockResolvedValue(undefined);
  dbUnified.findOne.mockImplementation(
    async (name, filter) => rowsFor(name).find(row => matchRecord(row, filter)) || null
  );
  dbUnified.find.mockImplementation(async (name, filter) =>
    rowsFor(name).filter(row => matchRecord(row, filter))
  );
}

const claims = createWebhookClaims({
  db: dbUnified,
  getClient: () => ({
    startSession: () => ({ withTransaction: work => work(), endSession: async () => {} }),
  }),
});
const reconciler = createSubscriptionReconciler({ db: dbUnified });
function verifiedEvent(type, object, { remote = object, invoice, eventId } = {}) {
  const currentInvoice = invoice || {
    id: remote.latest_invoice,
    customer: remote.customer,
    subscription: remote.id,
    status: 'paid',
    amount_paid: 2999,
    amount_remaining: 0,
    total: 2999,
    currency: 'gbp',
    lines: { data: [] },
  };
  const stripe = {
    customers: { retrieve: async id => ({ id, metadata: { userId: 'usr-1' } }) },
    subscriptions: {
      retrieve: async id => {
        expect(id).toBe(remote.id);
        return remote;
      },
    },
    invoices: {
      retrieve: async id => {
        expect(id).toBe(currentInvoice.id);
        return currentInvoice;
      },
    },
  };
  const event = { id: eventId || `evt_verified_${++webhookCounter}`, type, data: { object } };
  return processWebhookEvent(event, { stripe, claims, reconciler });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function futureDate(daysAhead = 30) {
  return new Date(Date.now() + daysAhead * 86_400_000).toISOString();
}

function pastDate(daysAgo = 5) {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString();
}

function makeUser(id = 'usr-1') {
  return { id, name: 'Test User', email: `${id}@example.com`, isPro: false };
}

function makeStripeSubscription(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const id = overrides.id || 'sub_stripe_1';
  const plan = overrides.metadata?.planId || 'pro';
  const priceId = plan === 'pro_plus' ? 'price_plus_test' : 'price_pro_test';
  return {
    id,
    customer: 'cus_1',
    status: 'active',
    current_period_start: now,
    current_period_end: now + 30 * 86400,
    cancel_at_period_end: false,
    canceled_at: null,
    trial_end: null,
    latest_invoice: `in_${id}`,
    items: {
      data: [
        {
          quantity: 1,
          price: {
            id: priceId,
            nickname: plan,
            unit_amount: 2999,
            currency: 'gbp',
            recurring: { interval: 'month' },
          },
        },
      ],
    },
    metadata: { planId: plan, userId: 'usr-1' },
    ...overrides,
  };
}

function makeReq(userId = 'usr-1') {
  return { user: { id: userId } };
}
function makeRes() {
  const res = { _status: 200, _body: null };
  res.status = code => {
    res._status = code;
    return res;
  };
  res.json = body => {
    res._body = body;
    return res;
  };
  return res;
}

// ── Setup / teardown ──────────────────────────────────────────────────────────

beforeEach(() => {
  mockSubscriptions = [];
  mockUsers = [makeUser('usr-1')];
  mockWebhookEvents = [];
  otherCollections = new Map();
  webhookCounter = 0;
  jest.clearAllMocks();
  setupMocks();
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. New purchase → entitlements active
// ─────────────────────────────────────────────────────────────────────────────

describe('1. New purchase — entitlements become active', () => {
  it('user has no premium features before purchasing', async () => {
    const access = await subscriptionService.checkFeatureAccess('usr-1', 'analytics');
    expect(access).toBe(false);
  });

  it('creates subscription and immediately grants pro features', async () => {
    await subscriptionService.createSubscription({
      userId: 'usr-1',
      plan: 'pro',
      stripeSubscriptionId: 'sub_stripe_new',
      stripeCustomerId: 'cus_1',
    });

    const access = await subscriptionService.checkFeatureAccess('usr-1', 'analytics');
    expect(access).toBe(true);

    const { tier } = await resolveEffectiveTier('usr-1');
    expect(tier).toBe('pro');
  });

  it('syncs isPro and subscriptionTier on the user record', async () => {
    await subscriptionService.createSubscription({
      userId: 'usr-1',
      plan: 'pro',
      stripeSubscriptionId: 'sub_s1',
      stripeCustomerId: 'cus_1',
    });

    expect(dbUnified.updateOne).toHaveBeenCalledWith(
      'users',
      { id: 'usr-1' },
      expect.objectContaining({
        $set: expect.objectContaining({ isPro: true, subscriptionTier: 'pro' }),
      })
    );
  });

  it('dashboard GET /me returns correct plan and no pendingPlan', async () => {
    await subscriptionService.createSubscription({
      userId: 'usr-1',
      plan: 'pro',
      stripeSubscriptionId: 'sub_s1',
      stripeCustomerId: 'cus_1',
    });
    // Simulate /me endpoint response shape (see routes/subscriptions-v2.js GET /me)
    const found = await subscriptionService.getSubscriptionByUserId('usr-1');
    expect(found.plan).toBe('pro');
    expect(found.pendingPlan).toBeFalsy();
    expect(found.cancelAtPeriodEnd).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Upgrade → entitlements updated immediately
// ─────────────────────────────────────────────────────────────────────────────

describe('2. Upgrade — entitlements updated immediately', () => {
  let subId;

  beforeEach(async () => {
    const sub = await subscriptionService.createSubscription({
      userId: 'usr-1',
      plan: 'pro',
      stripeSubscriptionId: 'sub_u',
      stripeCustomerId: 'cus_1',
    });
    subId = sub.id;
  });

  it('user does not have customBranding on pro', async () => {
    const access = await subscriptionService.checkFeatureAccess('usr-1', 'customBranding');
    expect(access).toBe(false);
  });

  it('gains pro_plus features immediately after upgrade', async () => {
    await subscriptionService.upgradeSubscription(subId, 'pro_plus');
    const access = await subscriptionService.checkFeatureAccess('usr-1', 'customBranding');
    expect(access).toBe(true);
  });

  it('upgrade clears any pending downgrade', async () => {
    // First schedule a downgrade
    await subscriptionService.downgradeSubscription(subId, 'free');
    const afterDowngrade = mockSubscriptions.find(s => s.id === subId);
    expect(afterDowngrade.pendingPlan).toBe('free');

    // Now upgrade — pending plan must be cleared
    await subscriptionService.upgradeSubscription(subId, 'pro_plus');
    const afterUpgrade = mockSubscriptions.find(s => s.id === subId);
    expect(afterUpgrade.plan).toBe('pro_plus');
    expect(afterUpgrade.pendingPlan).toBeNull();
    expect(afterUpgrade.cancelAtPeriodEnd).toBe(false);
  });

  it('requireSubscription middleware grants access to pro_plus route after upgrade', async () => {
    await subscriptionService.upgradeSubscription(subId, 'pro_plus');
    // Add period end so resolveEffectiveTier sees it as valid
    const idx = mockSubscriptions.findIndex(s => s.id === subId);
    mockSubscriptions[idx].currentPeriodEnd = futureDate(30);

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();
    await requireSubscription('pro_plus')(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(req.subscriptionTier).toBe('pro_plus');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Downgrade — entitlements preserved at current tier until period end
// ─────────────────────────────────────────────────────────────────────────────

describe('3. Downgrade — current entitlements preserved until period end', () => {
  let subId;

  beforeEach(async () => {
    const sub = await subscriptionService.createSubscription({
      userId: 'usr-1',
      plan: 'pro_plus',
      stripeSubscriptionId: 'sub_d',
      stripeCustomerId: 'cus_1',
    });
    subId = sub.id;
  });

  it('sets pendingPlan and cancelAtPeriodEnd=true but does NOT lower plan immediately', async () => {
    await subscriptionService.downgradeSubscription(subId, 'pro');
    const sub = mockSubscriptions.find(s => s.id === subId);
    expect(sub.plan).toBe('pro_plus'); // unchanged
    expect(sub.pendingPlan).toBe('pro');
    expect(sub.cancelAtPeriodEnd).toBe(true);
  });

  it('user retains pro_plus features during the downgrade pending window', async () => {
    await subscriptionService.downgradeSubscription(subId, 'pro');
    // Add valid period end so the subscription counts as active
    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = futureDate(15);
    const access = await subscriptionService.checkFeatureAccess('usr-1', 'customBranding');
    expect(access).toBe(true);
  });

  it('pending plan is applied when applyPendingPlan is called (period end simulation)', async () => {
    await subscriptionService.downgradeSubscription(subId, 'pro');
    const applied = await subscriptionService.applyPendingPlan(subId);
    expect(applied.plan).toBe('pro');
    expect(applied.pendingPlan).toBeNull();
    expect(applied.cancelAtPeriodEnd).toBe(false);
  });

  it('user loses pro_plus-only features after pending plan is applied', async () => {
    await subscriptionService.downgradeSubscription(subId, 'pro');
    await subscriptionService.applyPendingPlan(subId);
    // Make sure subscription is still treated as active
    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = futureDate(30);
    const brandingAccess = await subscriptionService.checkFeatureAccess('usr-1', 'customBranding');
    expect(brandingAccess).toBe(false);
    // But pro features remain
    const analyticsAccess = await subscriptionService.checkFeatureAccess('usr-1', 'analytics');
    expect(analyticsAccess).toBe(true);
  });

  it('handleSubscriptionUpdated applies pending plan when Stripe period renews', async () => {
    // Schedule a downgrade
    await subscriptionService.downgradeSubscription(subId, 'pro');

    // Simulate Stripe firing customer.subscription.updated with cancel_at_period_end=false
    // (period renewed) and a new current period
    const now = Math.floor(Date.now() / 1000);
    const stripeEvent = makeStripeSubscription({
      id: 'sub_d',
      status: 'active',
      cancel_at_period_end: false, // Stripe cleared the flag (renewed)
      current_period_start: now,
      current_period_end: now + 30 * 86_400,
      metadata: {},
    });
    await verifiedEvent('customer.subscription.updated', stripeEvent);

    const sub = mockSubscriptions.find(s => s.id === subId);
    expect(sub.plan).toBe('pro');
    expect(sub.pendingPlan).toBeNull();
  });

  it('applies a scheduled downgrade once the Subscription Schedule flips to its second phase', async () => {
    // Downgrade routed through a Subscription Schedule (routes/subscriptions-v2.js
    // scheduleDowngradeToLowerPaidPlan) never sets cancel_at_period_end on the
    // Stripe subscription — the schedule owns the transition instead, and it
    // surfaces here as the subscription's metadata.planId flipping to the
    // pending plan.
    await subscriptionService.downgradeSubscription(subId, 'pro');
    await subscriptionService.updateSubscription(subId, {
      metadata: { stripeScheduleId: 'sched_1' },
    });

    const stripeEvent = makeStripeSubscription({
      id: 'sub_d',
      cancel_at_period_end: false,
      metadata: { planId: 'pro' }, // phase 2 has taken over
    });
    await verifiedEvent('customer.subscription.updated', stripeEvent);

    const sub = mockSubscriptions.find(s => s.id === subId);
    expect(sub.plan).toBe('pro');
    expect(sub.pendingPlan).toBeNull();
    expect(sub.cancelAtPeriodEnd).toBe(false);
    expect(sub.metadata.stripeScheduleId).toBeNull();
  });

  it('does not clear the pending-downgrade banner while the schedule is still on its first phase', async () => {
    await subscriptionService.downgradeSubscription(subId, 'pro');
    await subscriptionService.updateSubscription(subId, {
      metadata: { stripeScheduleId: 'sched_1' },
    });

    // Stripe fires customer.subscription.updated for all sorts of reasons
    // while phase 1 (the current, higher-tier price) is still active —
    // metadata still shows the current plan, and cancel_at_period_end on the
    // subscription itself is always false for a schedule-driven downgrade.
    const stripeEvent = makeStripeSubscription({
      id: 'sub_d',
      cancel_at_period_end: false,
      metadata: { planId: 'pro_plus' },
    });
    await verifiedEvent('customer.subscription.updated', stripeEvent);

    const sub = mockSubscriptions.find(s => s.id === subId);
    expect(sub.plan).toBe('pro_plus');
    expect(sub.pendingPlan).toBe('pro');
    // Must still read as "downgrade pending" for the dashboard banner.
    expect(sub.cancelAtPeriodEnd).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Cancel at period end — access until currentPeriodEnd, then free
// ─────────────────────────────────────────────────────────────────────────────

describe('4. Cancel at period end', () => {
  let subId;

  beforeEach(async () => {
    const sub = await subscriptionService.createSubscription({
      userId: 'usr-1',
      plan: 'pro',
      stripeSubscriptionId: 'sub_c',
      stripeCustomerId: 'cus_1',
    });
    subId = sub.id;
    // Set a future period end
    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = futureDate(15);
  });

  it('cancelAtPeriodEnd is set, plan unchanged, user retains features', async () => {
    await subscriptionService.cancelSubscription(subId, 'too expensive', false);
    const sub = mockSubscriptions.find(s => s.id === subId);
    expect(sub.cancelAtPeriodEnd).toBe(true);
    expect(sub.plan).toBe('pro');
    expect(sub.status).not.toBe('canceled');

    // Features still active while in the paid period
    const access = await subscriptionService.checkFeatureAccess('usr-1', 'analytics');
    expect(access).toBe(true);
  });

  it('entitlements removed after period ends (past currentPeriodEnd)', async () => {
    await subscriptionService.cancelSubscription(subId, 'too expensive', false);
    // Simulate period expiry
    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = pastDate(1);

    const access = await subscriptionService.checkFeatureAccess('usr-1', 'analytics');
    expect(access).toBe(false);

    const { tier } = await resolveEffectiveTier('usr-1');
    expect(tier).toBe('free');
  });

  it('requireSubscription blocks access after period expires', async () => {
    await subscriptionService.cancelSubscription(subId, null, false);
    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = pastDate(1);

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();
    await requireSubscription('pro')(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(403);
    expect(res._body.currentTier).toBe('free');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Cancel immediately → entitlements removed immediately
// ─────────────────────────────────────────────────────────────────────────────

describe('5. Cancel immediately', () => {
  let subId;

  beforeEach(async () => {
    const sub = await subscriptionService.createSubscription({
      userId: 'usr-1',
      plan: 'pro',
      stripeSubscriptionId: 'sub_imm',
      stripeCustomerId: 'cus_1',
    });
    subId = sub.id;
    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = futureDate(10);
  });

  it('status becomes canceled and plan drops to free', async () => {
    await subscriptionService.cancelSubscription(subId, 'changed mind', true);
    const sub = mockSubscriptions.find(s => s.id === subId);
    expect(sub.status).toBe('canceled');
    expect(sub.plan).toBe('free');
  });

  it('feature access removed immediately even though currentPeriodEnd is in the future', async () => {
    await subscriptionService.cancelSubscription(subId, null, true);
    // getSubscriptionByUserId excludes 'canceled' status — user falls back to free
    const access = await subscriptionService.checkFeatureAccess('usr-1', 'analytics');
    expect(access).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Expired / past_due / payment_failed → entitlements removed
// ─────────────────────────────────────────────────────────────────────────────

describe('6. Expired / past_due / payment_failed — entitlements removed', () => {
  let subId;

  beforeEach(async () => {
    const sub = await subscriptionService.createSubscription({
      userId: 'usr-1',
      plan: 'pro',
      stripeSubscriptionId: 'sub_e',
      stripeCustomerId: 'cus_1',
    });
    subId = sub.id;
    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = pastDate(2);
  });

  it('expired active subscription (past currentPeriodEnd) treated as free', async () => {
    const { tier } = await resolveEffectiveTier('usr-1');
    expect(tier).toBe('free');
    const access = await subscriptionService.checkFeatureAccess('usr-1', 'analytics');
    expect(access).toBe(false);
  });

  it('past_due subscription treated as free', async () => {
    mockSubscriptions.find(s => s.id === subId).status = 'past_due';
    const { tier } = await resolveEffectiveTier('usr-1');
    expect(tier).toBe('free');
  });

  it('handleInvoicePaymentFailed sets subscription to past_due', async () => {
    // Make period end in the future (subscription was active; payment just failed)
    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = futureDate(10);
    mockSubscriptions.find(s => s.id === subId).status = 'active';

    // Mock invoices collection
    dbUnified.read.mockImplementation(async collection => {
      if (collection === 'subscriptions') {
        return [...mockSubscriptions];
      }
      if (collection === 'users') {
        return [...mockUsers];
      }
      if (collection === 'webhook_events') {
        return [...mockWebhookEvents];
      }
      if (collection === 'invoices') {
        return [];
      }
      return [];
    });

    const invoice = {
      id: 'in_fail1',
      subscription: 'sub_e',
      amount_due: 2999,
      currency: 'gbp',
      next_payment_attempt: Math.floor(Date.now() / 1000) + 3 * 86_400,
      lines: { data: [] },
    };

    invoice.customer = 'cus_1';
    invoice.status = 'open';
    invoice.attempt_count = 1;
    invoice.amount_remaining = 2999;
    const remote = makeStripeSubscription({
      id: 'sub_e',
      status: 'past_due',
      latest_invoice: invoice.id,
    });
    await verifiedEvent('invoice.payment_failed', invoice, { remote, invoice });

    const sub = mockSubscriptions.find(s => s.id === subId);
    expect(sub.status).toBe('past_due');
  });

  it('handleInvoicePaymentFailed sends honest copy — entitlement is already gone, not "before a grace period ends"', async () => {
    const postmark = require('../../utils/postmark');
    postmark.sendMail.mockClear();

    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = futureDate(10);
    mockSubscriptions.find(s => s.id === subId).status = 'active';
    dbUnified.read.mockImplementation(async collection => {
      if (collection === 'subscriptions') {
        return [...mockSubscriptions];
      }
      if (collection === 'users') {
        return [...mockUsers];
      }
      if (collection === 'webhook_events') {
        return [...mockWebhookEvents];
      }
      return [];
    });

    const invoice = {
      id: 'in_fail2',
      subscription: 'sub_e',
      amount_due: 2999,
      currency: 'gbp',
      next_payment_attempt: Math.floor(Date.now() / 1000) + 3 * 86_400,
      lines: { data: [] },
    };

    invoice.customer = 'cus_1';
    invoice.status = 'open';
    invoice.attempt_count = 1;
    invoice.amount_remaining = 2999;
    const remote = makeStripeSubscription({
      id: 'sub_e',
      status: 'past_due',
      latest_invoice: invoice.id,
    });
    await verifiedEvent('invoice.payment_failed', invoice, { remote, invoice });

    // Entitlement is gone immediately — no grace window before this happens.
    const { tier } = await resolveEffectiveTier('usr-1');
    expect(tier).toBe('free');

    // The email must describe that immediate reality, not a future deadline
    // ("gracePeriodEnd") before access is lost.
    expect(postmark.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        template: 'subscription-payment-failed',
        templateData: expect.objectContaining({ nextRetryDate: expect.any(String) }),
      })
    );
    const call = postmark.sendMail.mock.calls[0][0];
    expect(call.templateData.gracePeriodEnd).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Webhook idempotency — duplicate events are ignored
// ─────────────────────────────────────────────────────────────────────────────

describe('7. Webhook idempotency', () => {
  it('isEventAlreadyProcessed does not record a new event early', async () => {
    expect(await isEventAlreadyProcessed('evt_new')).toBe(false);
    expect(mockWebhookEvents).toEqual([]);
  });
  it('recognises old fully processed event rows', async () => {
    mockWebhookEvents.push({ eventId: 'evt_old', processedAt: new Date().toISOString() });
    expect(await isEventAlreadyProcessed('evt_old')).toBe(true);
  });
  it('requires an event identity to process Stripe mutations', async () => {
    expect(await isEventAlreadyProcessed(undefined)).toBe(false);
    await expect(
      processWebhookEvent({ type: 'customer.subscription.created', data: { object: {} } })
    ).rejects.toThrow(/identity/i);
  });
  it('records a supported event as processed only after successful reconciliation', async () => {
    const remote = makeStripeSubscription();
    await verifiedEvent('customer.subscription.created', remote, { eventId: 'evt_success' });
    expect(await isEventAlreadyProcessed('evt_success')).toBe(true);
    expect(mockSubscriptions).toHaveLength(1);
  });
  it('keeps the failed claim retryable when storage fails before completing', async () => {
    dbUnified.find.mockRejectedValueOnce(Error('database unavailable'));
    const remote = makeStripeSubscription();
    await expect(
      verifiedEvent('customer.subscription.created', remote, { eventId: 'evt_retry' })
    ).rejects.toThrow('database unavailable');
    expect(await isEventAlreadyProcessed('evt_retry')).toBe(false);
    expect(mockWebhookEvents.find(e => e.eventId === 'evt_retry').state).toBe('retryable');
    await verifiedEvent('customer.subscription.created', remote, { eventId: 'evt_retry' });
    expect(await isEventAlreadyProcessed('evt_retry')).toBe(true);
  });
  it('skips a fully processed event without subscription mutations', async () => {
    mockWebhookEvents.push({ eventId: 'evt_skip', processedAt: new Date().toISOString() });
    await verifiedEvent('customer.subscription.updated', makeStripeSubscription(), {
      eventId: 'evt_skip',
    });
    expect(dbUnified.updateOne.mock.calls.filter(c => c[0] === 'subscriptions')).toHaveLength(0);
  });
  it('same actual verified event only mutates once', async () => {
    const remote = makeStripeSubscription();
    await verifiedEvent('customer.subscription.updated', remote, { eventId: 'evt_once' });
    const count = dbUnified.updateOne.mock.calls.length;
    await verifiedEvent('customer.subscription.updated', remote, { eventId: 'evt_once' });
    expect(dbUnified.updateOne.mock.calls.length).toBe(count);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. handleSubscriptionDeleted — pending downgrade applied correctly
// ─────────────────────────────────────────────────────────────────────────────

describe('8. Provider-confirmed subscription deletion', () => {
  let subId;
  beforeEach(async () => {
    const sub = await subscriptionService.createSubscription({
      userId: 'usr-1',
      plan: 'pro_plus',
      stripeSubscriptionId: 'sub_del',
      stripeCustomerId: 'cus_1',
    });
    subId = sub.id;
    mockSubscriptions.find(s => s.id === subId).currentPeriodEnd = futureDate(30);
    await subscriptionService.downgradeSubscription(subId, 'pro');
  });
  it('does not manufacture free indefinite paid access from a pending paid downgrade when Stripe ends the contract', async () => {
    const remote = makeStripeSubscription({
      id: 'sub_del',
      status: 'canceled',
      cancel_at_period_end: true,
    });
    await verifiedEvent('customer.subscription.deleted', remote);
    const sub = mockSubscriptions.find(s => s.id === subId);
    expect(sub).toMatchObject({
      plan: 'free',
      status: 'canceled',
      stripeSubscriptionId: 'sub_del',
      pendingPlan: null,
      cancelAtPeriodEnd: false,
    });
    expect(await subscriptionService.checkFeatureAccess('usr-1', 'analytics')).toBe(false);
    expect(await subscriptionService.checkFeatureAccess('usr-1', 'customBranding')).toBe(false);
    expect(mockUsers[0]).toMatchObject({
      subscriptionTier: 'free',
      isPro: false,
      proExpiresAt: null,
    });
  });
  it('true cancellation with no pending downgrade still removes paid access', async () => {
    const sub = mockSubscriptions.find(s => s.id === subId);
    sub.pendingPlan = null;
    sub.cancelAtPeriodEnd = false;
    await verifiedEvent(
      'customer.subscription.deleted',
      makeStripeSubscription({ id: 'sub_del', status: 'canceled' })
    );
    expect(mockSubscriptions.find(s => s.id === subId)).toMatchObject({
      plan: 'free',
      status: 'canceled',
    });
  });
  it('a delayed deletion snapshot cannot revoke a currently verified active contract', async () => {
    const old = makeStripeSubscription({ id: 'sub_del', status: 'canceled' });
    const current = makeStripeSubscription({
      id: 'sub_del',
      status: 'active',
      metadata: { planId: 'pro_plus', userId: 'usr-1' },
    });
    await verifiedEvent('customer.subscription.deleted', old, { remote: current });
    expect(mockSubscriptions.find(s => s.id === subId)).toMatchObject({
      plan: 'pro_plus',
      status: 'active',
    });
    expect(await subscriptionService.checkFeatureAccess('usr-1', 'customBranding')).toBe(true);
  });
});
