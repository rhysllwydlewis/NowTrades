'use strict';

const express = require('express');
const request = require('supertest');

const mockState = {};
const mockStripe = {
  billingPortal: { sessions: { create: jest.fn() } },
  subscriptions: { retrieve: jest.fn(), update: jest.fn(), cancel: jest.fn() },
  subscriptionSchedules: {
    release: jest.fn(),
    retrieve: jest.fn(),
    update: jest.fn(),
    create: jest.fn(),
  },
};
const mockCancel = jest.fn();
const mockSendMail = jest.fn();
jest.mock('stripe', () => () => mockStripe);
jest.mock('../../services/paymentService', () => ({ cancelStripeSubscription: mockCancel }));
jest.mock('../../utils/postmark', () => ({ sendMail: mockSendMail }));
jest.mock('../../utils/auditTrail', () => ({ createAuditLog: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, res, next) => next(),
  roleRequired: () => (req, res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (req, res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (req, res, next) => next() }));
jest.mock('../../db-unified', () => {
  const matches = (row, filter = {}) =>
    Object.entries(filter).every(([key, value]) =>
      typeof value === 'object' && value !== null && '$ne' in value
        ? row[key] !== value.$ne
        : row[key] === value
    );
  const find = async (col, f) =>
    structuredClone((mockState.db[col] || []).filter(row => matches(row, f)));
  return {
    read: col => find(col, {}),
    find,
    findOne: async (col, f) => (await find(col, f))[0] || null,
    updateOne: jest.fn(async (col, f, update) => {
      if (mockState.failWrite === col) {
        throw new Error('fixture storage unavailable');
      }
      const row = (mockState.db[col] || []).find(x => matches(x, f));
      if (!row) {
        return false;
      }
      Object.assign(row, structuredClone(update.$set));
      return true;
    }),
    withTransaction: async work => {
      const before = structuredClone(mockState.db);
      try {
        return await work();
      } catch (err) {
        mockState.db = before;
        throw err;
      }
    },
  };
});

function app(provider = true) {
  if (provider) {
    process.env.STRIPE_SECRET_KEY = 'sk_test_synthetic_billing';
  } else {
    delete process.env.STRIPE_SECRET_KEY;
  }
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => {
    req.user = { id: 'u', role: 'supplier' };
    next();
  });
  a.use('/s', require('../../routes/subscriptions-v2'));
  a.use('/p', require('../../routes/payments'));
  return a;
}
const local = () => mockState.db.subscriptions[0];
const remote = () => mockState.remote;
const tomorrow = () => new Date(Date.now() + 86400_000).toISOString();
const bound = id => ({ id, customer: 'cus_fixture', metadata: { userId: 'u' } });
const post = (a, action, body = {}) => request(a).post(`/s/local/${action}`).send(body);

beforeEach(() => {
  jest.resetModules();
  jest.resetAllMocks();
  Object.assign(process.env, {
    STRIPE_PRO_PRICE_ID: 'price_month_pro',
    STRIPE_PRO_YEARLY_PRICE_ID: 'price_year_pro',
    STRIPE_PRO_PLUS_PRICE_ID: 'price_month_plus',
    STRIPE_PRO_PLUS_YEARLY_PRICE_ID: 'price_year_plus',
  });
  mockState.failWrite = null;
  mockState.db = {
    subscriptions: [
      {
        id: 'local',
        userId: 'u',
        plan: 'pro_plus',
        status: 'active',
        stripeCustomerId: 'cus_fixture',
        stripeSubscriptionId: 'sub_fixture',
        billingInterval: 'month',
        currentPeriodEnd: tomorrow(),
        cancelAtPeriodEnd: false,
        metadata: {},
      },
    ],
    users: [
      {
        id: 'u',
        role: 'supplier',
        email: 'owner@example.invalid',
        isPro: true,
        subscriptionTier: 'pro_plus',
      },
    ],
    suppliers: [{ id: 'listing', ownerUserId: 'u', isPro: true, subscriptionTier: 'pro_plus' }],
  };
  mockState.remote = {
    ...bound('sub_fixture'),
    status: 'active',
    cancel_at_period_end: false,
    schedule: null,
    items: {
      data: [
        {
          id: 'si_fixture',
          quantity: 1,
          price: { id: 'price_month_plus', recurring: { interval: 'month' } },
        },
      ],
    },
  };
  mockStripe.subscriptions.retrieve.mockImplementation(async () => structuredClone(remote()));
  mockStripe.subscriptions.update.mockImplementation(async (id, payload) => {
    if (payload.cancel_at_period_end !== undefined) {
      remote().cancel_at_period_end = payload.cancel_at_period_end;
    }
    if (payload.metadata) {
      Object.assign(remote().metadata, payload.metadata);
    }
    return structuredClone(remote());
  });
  mockStripe.subscriptions.cancel.mockImplementation(async () => {
    remote().status = 'canceled';
    return structuredClone(remote());
  });
  mockCancel.mockImplementation(async (id, immediate) =>
    immediate
      ? mockStripe.subscriptions.cancel(id)
      : mockStripe.subscriptions.update(id, { cancel_at_period_end: true })
  );
});
afterAll(() => {
  delete process.env.STRIPE_SECRET_KEY;
});

test('a linked plan is not locally cancelled when provider billing is unavailable', async () => {
  await post(app(false), 'cancel', { immediately: true }).expect(503);
  expect(local()).toMatchObject({ plan: 'pro_plus', status: 'active', cancelAtPeriodEnd: false });
  expect(mockState.db.users[0].subscriptionTier).toBe('pro_plus');
});

test('a lost cancellation acknowledgement is resolved by a fresh exact contract read; repeats do not dispatch twice', async () => {
  mockStripe.subscriptions.update.mockImplementation(async () => {
    remote().cancel_at_period_end = true;
    throw Error('fixture lost acknowledgement');
  });
  const a = app();
  await post(a, 'cancel', { immediately: false }).expect(200);
  await post(a, 'cancel', { immediately: false }).expect(200);
  expect(mockStripe.subscriptions.update).toHaveBeenCalledTimes(1);
  expect(local()).toMatchObject({ status: 'active', plan: 'pro_plus', cancelAtPeriodEnd: true });
});

test('a response that claims cancellation without a confirming provider state never ends usable access', async () => {
  mockStripe.subscriptions.cancel.mockResolvedValue({ ...remote(), status: 'canceled' });
  const response = await post(app(), 'cancel', { immediately: true });
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(local()).toMatchObject({ status: 'active', plan: 'pro_plus', cancelAtPeriodEnd: false });
  expect(mockState.db.users[0].subscriptionTier).toBe('pro_plus');
});

test('downgrade-to-free is not scheduled if the provider did not actually set cancellation', async () => {
  mockStripe.subscriptions.update.mockResolvedValue({ ...remote(), cancel_at_period_end: true });
  const response = await post(app(), 'downgrade', { newPlan: 'free' });
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(local().pendingPlan).toBeFalsy();
  expect(mockSendMail).not.toHaveBeenCalled();
});

test('unconfirmed schedule release keeps the saved schedule, pending plan, access and provider price', async () => {
  Object.assign(local(), {
    pendingPlan: 'pro',
    cancelAtPeriodEnd: true,
    metadata: { stripeScheduleId: 'sched_keep' },
  });
  remote().schedule = 'sched_keep';
  mockStripe.subscriptionSchedules.release.mockRejectedValue(Error('fixture timeout'));
  const response = await post(app(), 'downgrade', { newPlan: 'free' });
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(mockStripe.subscriptions.update).not.toHaveBeenCalled();
  expect(local()).toMatchObject({
    plan: 'pro_plus',
    pendingPlan: 'pro',
    metadata: { stripeScheduleId: 'sched_keep' },
  });
});

test.each([
  ['trialing', 2, -1, false],
  ['trialing', -1, 2, true],
  ['active', -1, 2, false],
  ['active', 2, -1, true],
  ['past_due', 2, 2, false],
  ['unpaid', 2, 2, false],
])(
  '%s with period %i and trial %i days has live access: %s',
  async (status, period, trial, expected) => {
    const date = d => new Date(Date.now() + d * 86400000).toISOString();
    Object.assign(local(), { status, currentPeriodEnd: date(period), trialEnd: date(trial) });
    const res = await request(app()).get('/s/me').expect(200);
    expect(res.body.plan).toBe(expected ? 'pro_plus' : 'free');
    expect(res.body.activeUntil).toBe(
      expected ? (status === 'trialing' ? local().trialEnd : local().currentPeriodEnd) : null
    );
  }
);

test('ending one confirmed contract mirrors a different surviving grant instead of removing it', async () => {
  mockState.db.subscriptions.push({
    id: 'other',
    userId: 'u',
    plan: 'pro',
    status: 'active',
    currentPeriodEnd: tomorrow(),
  });
  const a = app();
  expect((await post(a, 'cancel', { immediately: true }).expect(200)).body.state).toBe('ended');
  expect(local()).toMatchObject({ plan: 'free', status: 'canceled', cancelAtPeriodEnd: false });
  expect(mockState.db.users[0]).toMatchObject({
    isPro: true,
    subscriptionTier: 'pro',
    subscriptionId: 'other',
  });
  expect(mockState.db.suppliers[0]).toMatchObject({ isPro: true, subscriptionTier: 'pro' });
  expect((await request(a).get('/s/me')).body.plan).toBe('pro');
});

test('uncommitted local mirrors return an error, and retry reconciles already-ended provider without another cancellation', async () => {
  const a = app();
  mockState.failWrite = 'suppliers';
  await post(a, 'cancel', { immediately: true }).expect(503);
  expect(remote().status).toBe('canceled');
  expect(local().plan).toBe('pro_plus');
  expect(mockState.db.users[0].subscriptionTier).toBe('pro_plus');
  mockState.failWrite = null;
  expect((await post(a, 'cancel', { immediately: true }).expect(200)).body.state).toBe('ended');
  expect(mockStripe.subscriptions.cancel).toHaveBeenCalledTimes(1);
  expect(mockState.db.suppliers[0]).toMatchObject({ subscriptionTier: 'free', isPro: false });
});

test('the literal string false does not request an immediate cancellation', async () => {
  await post(app(), 'cancel', { immediately: 'false' }).expect(400);
  expect(mockStripe.subscriptions.retrieve).not.toHaveBeenCalled();
});

test.each([
  ['month', 'year', '159.00', '192.00'],
  ['year', 'month', '1548.00', '19.00'],
])(
  'verified Plus %s to Pro %s keeps current access, reports correct cycles and is repeatable',
  async (from, to, oldAmount, newAmount) => {
    const start = 1000,
      end = 2000;
    let schedule;
    const price = (plan, cycle) => `price_${cycle}_${plan}`;
    Object.assign(local(), { billingInterval: from });
    remote().items.data[0].price = { id: price('plus', from), recurring: { interval: from } };
    mockStripe.subscriptionSchedules.create.mockImplementation(async () => {
      remote().schedule = 'sched_paid';
      schedule = {
        id: 'sched_paid',
        customer: 'cus_fixture',
        subscription: 'sub_fixture',
        status: 'active',
        end_behavior: 'release',
        current_phase: { start_date: start, end_date: end },
        phases: [
          {
            start_date: start,
            end_date: end,
            items: [{ price: price('plus', from), quantity: 1 }],
          },
        ],
      };
      return structuredClone(schedule);
    });
    mockStripe.subscriptionSchedules.retrieve.mockImplementation(async () =>
      structuredClone(schedule)
    );
    mockStripe.subscriptionSchedules.update.mockImplementation(async (_, data) => {
      schedule.phases = structuredClone(data.phases);
      schedule.phases[1].start_date = end;
      throw Error('fixture acknowledgement lost after write');
    });
    const a = app();
    const body = { planId: 'pro', billingInterval: to };
    await post(a, 'downgrade', body).expect(200);
    await post(a, 'downgrade', body).expect(200);
    expect(mockStripe.subscriptionSchedules.update).toHaveBeenCalledTimes(1);
    expect(mockStripe.subscriptionSchedules.create).toHaveBeenCalledTimes(1);
    expect(local()).toMatchObject({
      plan: 'pro_plus',
      billingInterval: from,
      pendingPlan: 'pro',
      pendingBillingInterval: to,
      metadata: { stripeScheduleId: 'sched_paid' },
    });
    expect(mockState.db.users[0].subscriptionTier).toBe('pro_plus');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    expect(mockSendMail.mock.calls[0][0].templateData).toMatchObject({
      currentAmount: oldAmount,
      newAmount,
      billingCycle: from,
      newBillingCycle: to,
    });
    expect(schedule.phases[1].items[0].price).toBe(price('pro', to));
  }
);

test('a paid schedule with unconfirmed next phase stays recoverable and never confirms a downgrade', async () => {
  const sched = {
    id: 'sched_paid',
    customer: 'cus_fixture',
    subscription: 'sub_fixture',
    status: 'active',
    end_behavior: 'release',
    current_phase: { start_date: 1, end_date: 2 },
    phases: [],
  };
  mockStripe.subscriptionSchedules.create.mockImplementation(async () => {
    remote().schedule = sched.id;
    return structuredClone(sched);
  });
  mockStripe.subscriptionSchedules.update.mockRejectedValue(Error('fixture offline'));
  mockStripe.subscriptionSchedules.retrieve.mockResolvedValue(sched);
  const a = app();
  await post(a, 'downgrade', { planId: 'pro', billingInterval: 'year' }).expect(503);
  expect(local().metadata.stripeScheduleId).toBe(sched.id);
  expect(local().pendingPlan).toBeFalsy();
  expect(mockSendMail).not.toHaveBeenCalled();
  expect(local().plan).toBe('pro_plus');
  const firstKey = mockStripe.subscriptionSchedules.update.mock.calls[0][2].idempotencyKey;
  expect(firstKey).toContain(local().updatedAt);
  await post(a, 'downgrade', { planId: 'pro', billingInterval: 'year' }).expect(503);
  expect(mockStripe.subscriptionSchedules.update.mock.calls[1][2].idempotencyKey).toBe(firstKey);
  expect(mockStripe.subscriptionSchedules.create).toHaveBeenCalledTimes(1);
});

test.each(['year', 'month'])(
  'upgrade to Plus %s uses freshly observed interval and no second write after lost acknowledgement',
  async target => {
    local().plan = 'pro';
    remote().items.data[0].price = { id: 'price_month_pro', recurring: { interval: 'month' } };
    mockStripe.subscriptions.update.mockImplementation(async (_, payload) => {
      remote().items.data[0].price = {
        id: payload.items[0].price,
        recurring: { interval: target },
      };
      throw Error('fixture acknowledgement lost');
    });
    const a = app();
    mockState.failWrite = 'suppliers';
    await post(a, 'upgrade', { planId: 'pro_plus', billingInterval: target }).expect(503);
    expect(local().plan).toBe('pro');
    mockState.failWrite = null;
    await post(a, 'upgrade', { planId: 'pro_plus', billingInterval: target }).expect(200);
    expect(mockStripe.subscriptions.update).toHaveBeenCalledTimes(1);
    expect(local()).toMatchObject({ plan: 'pro_plus', billingInterval: target });
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  }
);

test('a non-matching or unavailable current provider contract cannot release a stored schedule', async () => {
  local().metadata.stripeScheduleId = 'sched_current';
  remote().schedule = 'sched_current';
  remote().customer = 'cus_other';
  await post(app(), 'downgrade', { planId: 'free' }).expect(503);
  expect(mockStripe.subscriptionSchedules.release).not.toHaveBeenCalled();
  expect(local().metadata.stripeScheduleId).toBe('sched_current');
});

test('retry reuses a durable create receipt after a schedule was attached but the response was lost', async () => {
  const sched = {
    id: 'sched_new',
    customer: 'cus_fixture',
    subscription: 'sub_fixture',
    status: 'active',
    end_behavior: 'release',
    current_phase: { start_date: 1, end_date: 2 },
    phases: [],
  };
  let key;
  mockStripe.subscriptionSchedules.create.mockImplementation(async (_, options) => {
    if (!key) {
      key = options.idempotencyKey;
      remote().schedule = sched.id;
      throw Error('fixture lost create acknowledgement');
    }
    expect(options.idempotencyKey).toBe(key);
    return structuredClone(sched);
  });
  mockStripe.subscriptionSchedules.update.mockImplementation(async (_, body) => {
    sched.phases = structuredClone(body.phases);
    sched.phases[1].start_date = 2;
    return structuredClone(sched);
  });
  mockStripe.subscriptionSchedules.retrieve.mockImplementation(async () => structuredClone(sched));
  const a = app();
  await post(a, 'downgrade', { planId: 'pro' }).expect(503);
  expect(local().metadata.scheduleCreateKey).toBe(key);
  expect(local().pendingPlan).toBeFalsy();
  expect(mockSendMail).not.toHaveBeenCalled();
  await post(a, 'downgrade', { planId: 'pro' }).expect(200);
  expect(local()).toMatchObject({
    plan: 'pro_plus',
    pendingPlan: 'pro',
    metadata: { stripeScheduleId: sched.id },
  });
  expect(local().metadata.scheduleCreateKey).toBeUndefined();
  expect(mockSendMail).toHaveBeenCalledTimes(1);
});

test('multiple independent grants do not create a fictitious billing recovery, but a separate open provider contract does', async () => {
  const grant = {
    ...local(),
    id: 'other-grant',
    plan: 'pro',
    stripeSubscriptionId: null,
    stripeCustomerId: null,
  };
  local().stripeSubscriptionId = null;
  local().stripeCustomerId = null;
  mockState.db.subscriptions.unshift(grant);
  const a = app();
  const noBilling = await request(a).get('/s/me').expect(200);
  expect(noBilling.body).toMatchObject({ plan: 'pro_plus', billingRecoveryRequired: false });
  grant.stripeSubscriptionId = 'sub_other';
  grant.stripeCustomerId = 'cus_other';
  const separateBilling = await request(a).get('/s/me').expect(200);
  expect(separateBilling.body).toMatchObject({
    plan: 'pro_plus',
    billingRecoveryRequired: true,
    billingRecoveryPlan: 'pro',
  });
});

test('billing portal selects the current owned contract, not an older payment or an independent grant', async () => {
  const a = app();
  mockState.db.payments = [{ id: 'stale-invoice', userId: 'u', stripeCustomerId: 'cus_older' }];
  local().plan = 'pro';
  mockState.db.subscriptions.push({
    id: 'higher-grant',
    userId: 'u',
    plan: 'pro_plus',
    status: 'active',
  });
  const me = await request(a).get('/s/me').expect(200);
  expect(me.body).toMatchObject({
    plan: 'pro_plus',
    billingRecoveryRequired: true,
    billingSubscriptionId: 'local',
  });
  mockStripe.billingPortal.sessions.create.mockResolvedValue({
    url: 'https://billing.stripe.com/p/synthetic',
  });
  const portal = data => request(a).post('/p/create-portal-session').send(data);
  await portal({ subscriptionId: me.body.billingSubscriptionId }).expect(200);
  await portal({}).expect(200);
  expect(
    mockStripe.billingPortal.sessions.create.mock.calls.map(([opts]) => opts.customer)
  ).toEqual(['cus_fixture', 'cus_fixture']);
  await portal({ subscriptionId: 'higher-grant' }).expect(409);
  await portal({ subscriptionId: 'ended-or-missing' }).expect(409);
  remote().customer = 'cus_different';
  await portal({ subscriptionId: 'local' }).expect(503);
  expect(mockStripe.billingPortal.sessions.create).toHaveBeenCalledTimes(2);
});

test('historical invoices require one unambiguous customer and never open an arbitrary portal', async () => {
  const a = app();
  local().status = 'canceled';
  mockState.db.payments = [{ id: 'old', userId: 'u', stripeCustomerId: 'cus_fixture' }];
  mockStripe.billingPortal.sessions.create.mockResolvedValue({
    url: 'https://billing.stripe.com/p/synthetic',
  });
  const portal = () => request(a).post('/p/create-portal-session').send({});
  await portal().expect(200);
  expect(mockStripe.billingPortal.sessions.create.mock.calls[0][0].customer).toBe('cus_fixture');
  mockState.db.payments.push({ id: 'older', userId: 'u', stripeCustomerId: 'cus_other' });
  const ambiguous = await portal().expect(409);
  expect(ambiguous.body.message).toMatch(/contact support/i);
  expect(mockStripe.billingPortal.sessions.create).toHaveBeenCalledTimes(1);
  mockState.db.payments = [];
  local().stripeCustomerId = null;
  await portal().expect(404);
  expect(mockStripe.billingPortal.sessions.create).toHaveBeenCalledTimes(1);
});
