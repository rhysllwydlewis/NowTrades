/**
 * Route-level tests for the double-checkout guard on
 * POST /create-checkout-session — Stripe Checkout has no knowledge of an
 * existing subscription, so without a server-side check an already-paying
 * subscriber could create a second, independently-billed Stripe
 * subscription (e.g. via a stale /pricing tab or a direct API call).
 *
 * @jest-environment node
 */
'use strict';

const express = require('express');
const request = require('supertest');

const mockStripe = {
  checkout: { sessions: { create: jest.fn() } },
  customers: { create: jest.fn(), retrieve: jest.fn() },
};

jest.mock('stripe', () => jest.fn(() => mockStripe));
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => next(),
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../utils/auditTrail', () => ({ createAuditLog: jest.fn(async () => {}) }));
jest.mock('../../db-unified', () => ({
  getDatabaseStatus: jest.fn(() => ({ connected: true })),
  read: jest.fn(async () => []),
  find: jest.fn(async () => []),
  findOne: jest.fn(async () => null),
  insertOne: jest.fn(async () => ({})),
  updateOne: jest.fn(async () => ({})),
}));

const mockPaymentService = {
  getOrCreateStripeCustomer: jest.fn(async () => ({ id: 'cus_1' })),
};
jest.mock('../../services/paymentService', () => mockPaymentService);

const mockCheckoutIntents = {
  createOrResume: jest.fn(async ({ selection, stripe, buildConfig }) => {
    const config = await buildConfig('cus_1');
    const session = await stripe.checkout.sessions.create(config, {
      idempotencyKey: 'fixture-checkout',
    });
    return { session: { ...session, customer: 'cus_1', metadata: config.metadata }, ...selection };
  }),
  summary: jest.fn(async () => null),
  cancel: jest.fn(async () => ({ cancelled: true })),
  recheckCompleted: jest.fn(() => ({ closed: true })),
};
const mockRecordCheckoutPayment = jest.fn(async () => {});
jest.mock('../../services/subscriptionCheckoutIntent', () => ({
  checkoutIntents: mockCheckoutIntents,
  recordCheckoutPayment: mockRecordCheckoutPayment,
}));

const mockSubscriptionService = {
  getSubscriptionByUserId: jest.fn(),
  getSubscription: jest.fn(),
  updateSubscription: jest.fn(async () => ({})),
  isLiveEntitlement: jest.fn(sub => {
    if (!sub) {
      return false;
    }
    if (sub.status !== 'active' && sub.status !== 'trialing') {
      return false;
    }
    if (sub.plan === 'free') {
      return true;
    }
    return !sub.currentPeriodEnd || new Date(sub.currentPeriodEnd) > new Date();
  }),
  getUserFeatures: jest.fn(async () => ({ features: {} })),
  getAllPlans: jest.fn(() => []),
};
jest.mock('../../services/subscriptionService', () => mockSubscriptionService);

function buildApp(user) {
  const router = require('../../routes/subscriptions-v2');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/v2/subscriptions', router);
  app.use('/api/payments', require('../../routes/payments'));
  return app;
}

describe('POST /create-checkout-session — existing-subscriber guard', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    require('../../db-unified').find.mockResolvedValue([]);
    process.env.STRIPE_SECRET_KEY = 'sk_test_xxx';
    process.env.STRIPE_PRO_PRICE_ID = 'price_pro_month';
    process.env.STRIPE_PRO_PLUS_PRICE_ID = 'price_pro_plus_month';
    mockStripe.checkout.sessions.create.mockResolvedValue({
      id: 'cs_1',
      url: 'https://checkout.stripe.com/cs_1',
    });
  });

  test('rejects checkout for a user with a live paid subscription', async () => {
    require('../../db-unified').find.mockResolvedValue([
      {
        id: 'sub_1',
        userId: 'user_1',
        plan: 'pro',
        status: 'active',
        currentPeriodEnd: new Date(Date.now() + 86400000).toISOString(),
      },
    ]);

    const app = buildApp({ id: 'user_1' });
    const res = await request(app)
      .post('/api/v2/subscriptions/create-checkout-session')
      .send({ planId: 'pro_plus' })
      .expect(400);

    expect(res.body.code).toBe('SUBSCRIPTION_ALREADY_EXISTS');
    expect(mockStripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  test('allows checkout for a user with no subscription record', async () => {
    require('../../db-unified').find.mockResolvedValue([]);

    const app = buildApp({ id: 'user_1' });
    const res = await request(app)
      .post('/api/v2/subscriptions/create-checkout-session')
      .send({ planId: 'pro' })
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(mockStripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });

  test('allows checkout for a user whose subscription downgraded to free', async () => {
    // handleSubscriptionDeleted applies a pending downgrade-to-free as
    // status: 'active', plan: 'free' — not status: 'canceled'. That user has
    // no live paid subscription and must be able to check out again.
    require('../../db-unified').find.mockResolvedValue([
      {
        id: 'sub_1',
        userId: 'user_1',
        plan: 'free',
        status: 'active',
        stripeSubscriptionId: null,
        currentPeriodEnd: null,
      },
    ]);

    const app = buildApp({ id: 'user_1' });
    const res = await request(app)
      .post('/api/v2/subscriptions/create-checkout-session')
      .send({ planId: 'pro' })
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(mockStripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });

  test('allows checkout for a user whose prior subscription is fully canceled', async () => {
    require('../../db-unified').find.mockResolvedValue([
      {
        id: 'sub_1',
        userId: 'user_1',
        plan: 'pro',
        status: 'canceled',
      },
    ]);

    const app = buildApp({ id: 'user_1' });
    const res = await request(app)
      .post('/api/v2/subscriptions/create-checkout-session')
      .send({ planId: 'pro' })
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(mockStripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });
  test.each(['past_due', 'unpaid', 'incomplete', 'paused', 'active', 'trialing'])(
    'blocks a second checkout for nonterminal Stripe status %s even when premium access has expired',
    async status => {
      const records = [
        { id: 'free-record', userId: 'user_1', plan: 'free', status: 'active' },
        {
          id: 'old-contract',
          userId: 'user_1',
          plan: 'pro',
          status,
          stripeSubscriptionId: 'sub_synthetic',
          currentPeriodEnd: '2025-01-01T00:00:00Z',
        },
      ];
      require('../../db-unified').find.mockResolvedValue(records);
      const app = buildApp({ id: 'user_1' });
      for (const endpoint of [
        '/api/v2/subscriptions/create-checkout-session',
        '/api/v2/subscriptions',
        '/api/payments/create-checkout-session',
      ]) {
        const response = await request(app).post(endpoint).send({ planId: 'pro_plus' }).expect(400);
        expect(response.body.code).toBe('SUBSCRIPTION_ALREADY_EXISTS');
      }
      expect(mockStripe.checkout.sessions.create).not.toHaveBeenCalled();
      expect(mockPaymentService.getOrCreateStripeCustomer).not.toHaveBeenCalled();
    }
  );

  test.each(['canceled', 'incomplete_expired'])(
    'confirmed terminal status %s may start a new checkout',
    async status => {
      require('../../db-unified').find.mockResolvedValue([
        { id: 'old', userId: 'user_1', plan: 'pro', status, stripeSubscriptionId: 'sub_old' },
      ]);
      await request(buildApp({ id: 'user_1' }))
        .post('/api/v2/subscriptions/create-checkout-session')
        .send({ planId: 'pro' })
        .expect(200);
      expect(mockStripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    }
  );

  test('cannot create a checkout if subscription records cannot be read', async () => {
    require('../../db-unified').find.mockRejectedValue(new Error('database unavailable'));
    const app = buildApp({ id: 'user_1' });
    await request(app)
      .post('/api/v2/subscriptions/create-checkout-session')
      .send({ planId: 'pro' })
      .expect(503);
    await request(app)
      .post('/api/payments/create-checkout-session')
      .send({ planId: 'pro' })
      .expect(503);
    expect(mockStripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  test('both hosted checkout paths delegate the resolved plan to the same intent coordinator', async () => {
    const app = buildApp({ id: 'user_1' });
    await request(app)
      .post('/api/v2/subscriptions/create-checkout-session')
      .send({ planId: 'pro' })
      .expect(200);
    await request(app)
      .post('/api/payments/create-checkout-session')
      .send({ planId: 'pro_plus' })
      .expect(200);
    expect(mockCheckoutIntents.createOrResume).toHaveBeenCalledTimes(2);
    expect(mockCheckoutIntents.createOrResume.mock.calls.map(([args]) => args.selection)).toEqual([
      { planId: 'pro', billingInterval: 'month', priceId: 'price_pro_month' },
      { planId: 'pro_plus', billingInterval: 'month', priceId: 'price_pro_plus_month' },
    ]);
    expect(mockRecordCheckoutPayment).toHaveBeenCalledTimes(2);
  });

  test('the old direct creation endpoint cannot independently charge an account', async () => {
    const result = await request(buildApp({ id: 'user_1' }))
      .post('/api/v2/subscriptions')
      .send({ planId: 'pro' })
      .expect(409);
    expect(result.body.code).toBe('CHECKOUT_REQUIRED');
    expect(result.body.checkoutEndpoint).toBe('/api/v2/subscriptions/create-checkout-session');
    expect(mockCheckoutIntents.createOrResume).not.toHaveBeenCalled();
    expect(mockStripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  test('pending checkout status and cancellation are scoped to the authenticated owner and visible attempt', async () => {
    const app = buildApp({ id: 'user_1' });
    await request(app).get('/api/v2/subscriptions/checkout-intent').expect(200, { intent: null });
    await request(app)
      .post('/api/v2/subscriptions/checkout-intent/cancel')
      .send({ attemptId: 'fixture-attempt', userId: 'other' })
      .expect(200, { cancelled: true });
    expect(mockCheckoutIntents.summary).toHaveBeenCalledWith('user_1');
    await request(app)
      .post('/api/v2/subscriptions/checkout-intent/recheck')
      .send({ attemptId: 'fixture-attempt', userId: 'other' })
      .expect(200, { closed: true });
    expect(mockCheckoutIntents.recheckCompleted).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user_1', attemptId: 'fixture-attempt' })
    );
    expect(mockCheckoutIntents.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user_1', attemptId: 'fixture-attempt' })
    );
  });
});
