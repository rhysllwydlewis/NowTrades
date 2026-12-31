/**
 * Route-level tests for POST /api/v2/subscriptions/:id/downgrade and
 * /:id/upgrade, covering the Subscription Schedule fix for paid-to-paid
 * downgrades.
 *
 * Before this fix, downgrading between two paid plans set
 * cancel_at_period_end on the Stripe subscription. Stripe fully cancels a
 * subscription flagged that way at renewal (rather than swapping its price),
 * so the webhook handler ended up granting the lower tier indefinitely with
 * no further Stripe billing — and once stripeSubscriptionId was cleared, a
 * later re-upgrade skipped Stripe entirely too, making the whole cycle free.
 * These tests assert the subscription is never cancelled for a paid-to-paid
 * downgrade, and that billing continues via a Subscription Schedule instead.
 *
 * @jest-environment node
 */
'use strict';

const express = require('express');
const request = require('supertest');

const mockStripe = {
  subscriptions: {
    retrieve: jest.fn(),
    update: jest.fn(),
  },
  subscriptionSchedules: {
    create: jest.fn(),
    retrieve: jest.fn(),
    update: jest.fn(),
    release: jest.fn(),
  },
};

jest.mock('stripe', () => jest.fn(() => mockStripe));

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => next(),
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../services/paymentService', () => ({}));
jest.mock('../../utils/auditTrail', () => ({ createAuditLog: jest.fn(async () => {}) }));
jest.mock('../../db-unified', () => ({
  read: jest.fn(async () => []),
  find: jest.fn(async () => []),
  findOne: jest.fn(async () => null),
  insertOne: jest.fn(async () => ({})),
  updateOne: jest.fn(async () => ({})),
}));

const mockSubscriptionService = {
  getSubscription: jest.fn(),
  getSubscriptionByUserId: jest.fn(async () => null),
  updateSubscription: jest.fn(async () => ({})),
  downgradeSubscription: jest.fn(async (id, plan) => ({ id, plan })),
  upgradeSubscription: jest.fn(async (id, plan) => ({ id, plan })),
  isLiveEntitlement: jest.fn(() => true),
  getUserFeatures: jest.fn(async () => ({ features: {} })),
  getAllPlans: jest.fn(() => []),
};
jest.mock('../../services/subscriptionService', () => mockSubscriptionService);

let providerAfterStatus;
let providerBeforeStatus;
function resetProviderFixture() {
  providerAfterStatus = null;
  providerBeforeStatus = null;
  let remote, schedule;
  async function state() {
    if (!remote) {
      const local = await mockSubscriptionService.getSubscription('sub_1');
      const currentPrice = local.plan === 'pro_plus' ? 'price_pro_plus' : 'price_pro';
      remote = {
        id: local.stripeSubscriptionId,
        customer: 'cus_fixture',
        metadata: { userId: 'user_1' },
        cancel_at_period_end: false,
        status: providerBeforeStatus || local.status || 'active',
        schedule: local.metadata.stripeScheduleId || null,
        items: {
          data: [
            {
              id: 'si_1',
              quantity: 1,
              price: { id: currentPrice, recurring: { interval: 'month' } },
            },
          ],
        },
      };
    }
    return remote;
  }
  const makeSchedule = (id, r) => ({
    id,
    subscription: r.id,
    customer: r.customer,
    status: 'active',
    end_behavior: 'release',
    current_phase: { start_date: 1000, end_date: 2000 },
    phases: [
      {
        start_date: 1000,
        end_date: 2000,
        items: [{ price: r.items.data[0].price.id, quantity: 1 }],
      },
    ],
  });
  mockStripe.subscriptions.retrieve.mockImplementation(async () => structuredClone(await state()));
  mockStripe.subscriptions.update.mockImplementation(async (_, payload) => {
    const r = await state();
    if (payload.items) {
      r.items.data[0].price = { id: payload.items[0].price, recurring: { interval: 'month' } };
    }
    if (typeof payload.cancel_at_period_end === 'boolean') {
      r.cancel_at_period_end = payload.cancel_at_period_end;
    }
    if (providerAfterStatus) {
      r.status = providerAfterStatus;
    }
    return structuredClone(r);
  });
  mockStripe.subscriptionSchedules.create.mockImplementation(async () => {
    const r = await state();
    r.schedule = 'sched_1';
    schedule = makeSchedule(r.schedule, r);
    return structuredClone(schedule);
  });
  mockStripe.subscriptionSchedules.retrieve.mockImplementation(async id => {
    if (!schedule) {
      schedule = makeSchedule(id, await state());
    }
    return structuredClone(schedule);
  });
  mockStripe.subscriptionSchedules.update.mockImplementation(async (id, payload) => {
    schedule.phases = structuredClone(payload.phases);
    schedule.phases[1].start_date = schedule.phases[0].end_date;
    return structuredClone(schedule);
  });
  mockStripe.subscriptionSchedules.release.mockImplementation(async () => {
    (await state()).schedule = null;
  });
}

function buildApp(user) {
  const router = require('../../routes/subscriptions-v2');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/v2/subscriptions', router);
  return app;
}

describe('POST /:id/downgrade — paid-to-paid uses a Subscription Schedule, not cancellation', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    resetProviderFixture();
    process.env.STRIPE_SECRET_KEY = 'sk_test_xxx';
    process.env.STRIPE_PRO_PRICE_ID = 'price_pro_monthly';
    process.env.STRIPE_PRO_PLUS_PRICE_ID = 'price_pro_plus';
  });

  test('schedules the lower price at renewal without cancelling the subscription', async () => {
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro_plus',
      stripeSubscriptionId: 'sub_stripe_1',
      billingInterval: 'month',
      metadata: {},
    });

    const app = buildApp({ id: 'user_1', email: 'a@b.com' });
    await request(app)
      .post('/api/v2/subscriptions/sub_1/downgrade')
      .send({ planId: 'pro' })
      .expect(200);

    // The subscription itself must never be cancelled for a paid-to-paid downgrade.
    expect(mockStripe.subscriptions.update).not.toHaveBeenCalled();

    expect(mockStripe.subscriptionSchedules.create).toHaveBeenCalledWith(
      {
        from_subscription: 'sub_stripe_1',
      },
      expect.objectContaining({ idempotencyKey: expect.any(String) })
    );
    expect(mockStripe.subscriptionSchedules.update).toHaveBeenCalledWith(
      'sched_1',
      expect.objectContaining({
        end_behavior: 'release',
        phases: [
          expect.objectContaining({
            items: [{ price: 'price_pro_plus', quantity: 1 }],
            start_date: 1000,
            end_date: 2000,
          }),
          expect.objectContaining({
            items: [{ price: 'price_pro_monthly', quantity: 1 }],
          }),
        ],
      }),
      expect.anything()
    );

    // The schedule ID must be persisted so a later upgrade can release it.
    expect(mockSubscriptionService.updateSubscription).toHaveBeenCalledWith(
      'sub_1',
      expect.objectContaining({
        metadata: expect.objectContaining({ stripeScheduleId: 'sched_1' }),
      }),
      { verified: true }
    );
    expect(mockSubscriptionService.downgradeSubscription).toHaveBeenCalledWith('sub_1', 'pro', {
      billingInterval: 'month',
      skipStripe: true,
      verified: true,
    });
  });

  test('reuses an existing schedule instead of creating a duplicate on a second downgrade call', async () => {
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro_plus',
      stripeSubscriptionId: 'sub_stripe_1',
      billingInterval: 'month',
      metadata: { stripeScheduleId: 'sched_existing' },
    });

    const app = buildApp({ id: 'user_1', email: 'a@b.com' });
    await request(app)
      .post('/api/v2/subscriptions/sub_1/downgrade')
      .send({ planId: 'pro' })
      .expect(200);

    expect(mockStripe.subscriptionSchedules.create).not.toHaveBeenCalled();
    expect(mockStripe.subscriptionSchedules.retrieve).toHaveBeenCalledWith('sched_existing');
  });

  test('downgrade to free still cancels the Stripe subscription at period end', async () => {
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_2',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro',
      stripeSubscriptionId: 'sub_stripe_2',
      billingInterval: 'month',
      metadata: {},
    });

    const app = buildApp({ id: 'user_1', email: 'a@b.com' });
    await request(app)
      .post('/api/v2/subscriptions/sub_2/downgrade')
      .send({ planId: 'free' })
      .expect(200);

    expect(mockStripe.subscriptions.update).toHaveBeenCalledWith(
      'sub_stripe_2',
      expect.objectContaining({ cancel_at_period_end: true }),
      expect.anything()
    );
    expect(mockStripe.subscriptionSchedules.create).not.toHaveBeenCalled();
  });

  test('releases an existing downgrade schedule before switching the target to free', async () => {
    // e.g. the customer scheduled pro_plus -> pro, then changed their mind
    // and downgraded to free instead, while the pro schedule was still
    // pending. The subscription is still schedule-managed at that point, so
    // cancel_at_period_end must not be set directly without releasing it
    // first.
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_3',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro_plus',
      stripeSubscriptionId: 'sub_stripe_3',
      billingInterval: 'month',
      metadata: { stripeScheduleId: 'sched_pending' },
    });

    const app = buildApp({ id: 'user_1', email: 'a@b.com' });
    await request(app)
      .post('/api/v2/subscriptions/sub_3/downgrade')
      .send({ planId: 'free' })
      .expect(200);

    expect(mockStripe.subscriptionSchedules.release).toHaveBeenCalledWith('sched_pending');
    expect(mockSubscriptionService.updateSubscription).toHaveBeenCalledWith(
      'sub_3',
      expect.objectContaining({ metadata: expect.objectContaining({ stripeScheduleId: null }) }),
      { verified: true }
    );
    expect(mockStripe.subscriptions.update).toHaveBeenCalledWith(
      'sub_stripe_3',
      expect.objectContaining({ cancel_at_period_end: true }),
      expect.anything()
    );
  });

  test('returns 503 rather than scheduling with a missing Stripe price', async () => {
    delete process.env.STRIPE_PRO_PRICE_ID;
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro_plus',
      stripeSubscriptionId: 'sub_stripe_1',
      billingInterval: 'month',
      metadata: {},
    });

    const app = buildApp({ id: 'user_1', email: 'a@b.com' });
    await request(app)
      .post('/api/v2/subscriptions/sub_1/downgrade')
      .send({ planId: 'pro' })
      .expect(503);

    expect(mockStripe.subscriptionSchedules.create).not.toHaveBeenCalled();
  });
});

describe('POST /:id/upgrade — releases a pending downgrade schedule first', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    resetProviderFixture();
    process.env.STRIPE_SECRET_KEY = 'sk_test_xxx';
    process.env.STRIPE_PRO_PLUS_PRICE_ID = 'price_pro_plus_monthly';
    process.env.STRIPE_PRO_PRICE_ID = 'price_pro';
    mockSubscriptionService.isLiveEntitlement.mockReturnValue(true);
  });

  test('releases the schedule and clears stripeScheduleId before swapping price', async () => {
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro',
      stripeSubscriptionId: 'sub_stripe_1',
      billingInterval: 'month',
      metadata: { stripeScheduleId: 'sched_pending' },
    });

    const app = buildApp({ id: 'user_1', email: 'a@b.com' });
    await request(app)
      .post('/api/v2/subscriptions/sub_1/upgrade')
      .send({ planId: 'pro_plus' })
      .expect(200);

    expect(mockStripe.subscriptionSchedules.release).toHaveBeenCalledWith('sched_pending');
    expect(mockSubscriptionService.updateSubscription).toHaveBeenCalledWith(
      'sub_1',
      expect.objectContaining({ metadata: expect.objectContaining({ stripeScheduleId: null }) }),
      { verified: true }
    );
    expect(mockStripe.subscriptions.update).toHaveBeenCalledWith(
      'sub_stripe_1',
      expect.objectContaining({ items: [{ id: 'si_1', price: 'price_pro_plus_monthly' }] }),
      expect.anything()
    );
  });

  test('does nothing schedule-related when there is no pending downgrade', async () => {
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro',
      stripeSubscriptionId: 'sub_stripe_1',
      billingInterval: 'month',
      metadata: {},
    });

    const app = buildApp({ id: 'user_1', email: 'a@b.com' });
    await request(app)
      .post('/api/v2/subscriptions/sub_1/upgrade')
      .send({ planId: 'pro_plus' })
      .expect(200);

    expect(mockStripe.subscriptionSchedules.release).not.toHaveBeenCalled();
  });

  test('refuses to upgrade a cancelled subscription, which still names the ended Stripe one', async () => {
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'free',
      status: 'canceled',
      stripeSubscriptionId: 'sub_stripe_ended',
      billingInterval: 'month',
      metadata: {},
    });

    const app = buildApp({ id: 'user_1', email: 'a@b.com' });
    const response = await request(app)
      .post('/api/v2/subscriptions/sub_1/upgrade')
      .send({ planId: 'pro_plus' })
      .expect(400);

    expect(response.body.code).toBe('CHECKOUT_REQUIRED');
    expect(mockStripe.subscriptions.update).not.toHaveBeenCalled();
    expect(mockSubscriptionService.upgradeSubscription).not.toHaveBeenCalled();
  });

  test('refuses to upgrade a record with no Stripe subscription (it would be a free plan change)', async () => {
    // What a user is left with after a paid-to-free downgrade completes: active, free, nothing billed.
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'free',
      status: 'active',
      stripeSubscriptionId: null,
      billingInterval: 'month',
      metadata: {},
    });

    const app = buildApp({ id: 'user_1', email: 'a@b.com' });
    const response = await request(app)
      .post('/api/v2/subscriptions/sub_1/upgrade')
      .send({ planId: 'pro_plus' })
      .expect(400);

    expect(response.body.code).toBe('CHECKOUT_REQUIRED');
    expect(mockSubscriptionService.upgradeSubscription).not.toHaveBeenCalled();
    expect(mockStripe.subscriptions.update).not.toHaveBeenCalled();
  });
  test('does not restore an expired or unpaid local subscription through upgrade', async () => {
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro',
      status: 'past_due',
      stripeSubscriptionId: 'sub_unpaid',
      billingInterval: 'month',
      metadata: {},
    });
    mockSubscriptionService.isLiveEntitlement.mockReturnValue(false);
    const response = await request(buildApp({ id: 'user_1' }))
      .post('/api/v2/subscriptions/sub_1/upgrade')
      .send({ planId: 'pro_plus' })
      .expect(409);
    expect(response.body.code).toBe('BILLING_RECOVERY_REQUIRED');
    expect(mockStripe.subscriptions.retrieve).not.toHaveBeenCalled();
    expect(mockStripe.subscriptions.update).not.toHaveBeenCalled();
    expect(mockSubscriptionService.upgradeSubscription).not.toHaveBeenCalled();
  });

  test('refuses a stale local paid state when the provider says past_due', async () => {
    providerBeforeStatus = 'past_due';
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro',
      status: 'active',
      stripeSubscriptionId: 'sub_stale',
      billingInterval: 'month',
      metadata: { stripeScheduleId: 'sched_pending' },
    });
    const response = await request(buildApp({ id: 'user_1' }))
      .post('/api/v2/subscriptions/sub_1/upgrade')
      .send({ planId: 'pro_plus' })
      .expect(409);
    expect(response.body.code).toBe('BILLING_RECOVERY_REQUIRED');
    expect(mockStripe.subscriptionSchedules.release).not.toHaveBeenCalled();
    expect(mockStripe.subscriptions.update).not.toHaveBeenCalled();
    expect(mockSubscriptionService.upgradeSubscription).not.toHaveBeenCalled();
  });

  test('does not grant premium access when a provider price change is unconfirmed', async () => {
    providerAfterStatus = 'past_due';
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro',
      status: 'active',
      stripeSubscriptionId: 'sub_stale',
      billingInterval: 'month',
      metadata: {},
    });
    const response = await request(buildApp({ id: 'user_1' }))
      .post('/api/v2/subscriptions/sub_1/upgrade')
      .send({ planId: 'pro_plus' })
      .expect(409);
    expect(response.body.code).toBe('BILLING_RECOVERY_REQUIRED');
    expect(mockSubscriptionService.upgradeSubscription).not.toHaveBeenCalled();
  });

  test('a confirmed trialing provider plan preserves trialing state and billing interval', async () => {
    mockSubscriptionService.getSubscription.mockResolvedValue({
      id: 'sub_1',
      userId: 'user_1',
      stripeCustomerId: 'cus_fixture',
      plan: 'pro',
      status: 'trialing',
      stripeSubscriptionId: 'sub_trial',
      billingInterval: 'month',
      metadata: {},
    });
    await request(buildApp({ id: 'user_1' }))
      .post('/api/v2/subscriptions/sub_1/upgrade')
      .send({ planId: 'pro_plus' })
      .expect(200);
    expect(mockSubscriptionService.upgradeSubscription).toHaveBeenCalledWith('sub_1', 'pro_plus', {
      skipStripe: true,
      verified: true,
      providerStatus: 'trialing',
      billingInterval: 'month',
    });
  });
});
