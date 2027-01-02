'use strict';
jest.mock('../../db-unified', () => ({ find: jest.fn() }));
const db = require('../../db-unified');
const {
  projectSubscriptionView,
  subscriptionViewsForUsers,
} = require('../../services/adminUserSubscriptionView');

const now = new Date('2027-01-01T12:00:00Z');
const future = '2027-02-01T12:00:00.000Z';
const past = '2026-12-01T12:00:00.000Z';
const user = {
  id: 'fixture',
  subscriptionTier: 'pro_plus',
  proExpiresAt: future,
  subscription: { tier: 'pro', status: 'active', grantedAt: past, endDate: null },
};

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(now);
});
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

test('canonical paid plan wins over both a legacy tier and an independent manual record', () => {
  const result = projectSubscriptionView(user, [
    {
      userId: user.id,
      status: 'active',
      plan: 'pro_plus',
      currentPeriodEnd: future,
      stripeSubscriptionId: 'inert-fixture-reference',
    },
  ]);
  expect(result.account).toMatchObject({
    tier: 'pro_plus',
    source: 'billing',
    state: 'active',
    expiresAt: future,
  });
  expect(result.manual).toMatchObject({ tier: 'pro', state: 'active', expiresAt: null });
  expect(result.account).not.toHaveProperty('stripeSubscriptionId');
});

test('expired canonical evidence never becomes an active plan from the convenience fallback', () => {
  const result = projectSubscriptionView(user, [
    {
      userId: user.id,
      status: 'active',
      plan: 'pro_plus',
      currentPeriodEnd: past,
      stripeSubscriptionId: 'inert-fixture-reference',
    },
  ]);
  expect(result.account).toMatchObject({
    tier: 'free',
    recordedTier: 'pro_plus',
    state: 'expired',
    expiresAt: past,
  });
});

test('a saved local manual record is not represented as an independently effective paid subscription', () => {
  const result = projectSubscriptionView({ id: user.id, subscription: user.subscription }, []);
  expect(result.account).toMatchObject({ tier: 'free', source: 'starter' });
  expect(result.manual).toMatchObject({ tier: 'pro', state: 'active' });
});

test('legacy access uses the same future-date fallback; supplier grants remain separately scoped', () => {
  const supplier = {
    isPro: true,
    proExpiresAt: future,
    subscription: {
      tier: 'pro',
      status: 'active',
      grantedAt: past,
      grantedBy: 'fixture-admin',
      endDate: future,
    },
  };
  const result = projectSubscriptionView(user, [], supplier);
  expect(result.account).toMatchObject({ tier: 'pro_plus', source: 'legacy', expiresAt: future });
  expect(result.tradeGrant).toMatchObject({ tier: 'pro', currentForTrade: true });
  expect(projectSubscriptionView({ ...user, proExpiresAt: past }, []).account).toMatchObject({
    tier: 'free',
    state: 'expired',
  });
});

test('one strict read covers visible users; unavailable or malformed receipt is not Free', async () => {
  const entries = [
    { id: user.id, user },
    { id: 'other', user: { id: 'other' } },
  ];
  db.find.mockRejectedValueOnce(new Error('fixture unavailable'));
  const failed = await subscriptionViewsForUsers(entries);
  expect(failed.get(user.id).account).toBeNull();
  expect(db.find).toHaveBeenCalledWith(
    'subscriptions',
    { userId: { $in: ['fixture', 'other'] }, status: { $ne: 'canceled' } },
    { throwOnError: true, requireCurrent: true }
  );
  db.find.mockResolvedValueOnce([null]);
  expect((await subscriptionViewsForUsers(entries)).get(user.id).account).toBeNull();
  db.find.mockResolvedValueOnce([{ userId: user.id }]);
  expect((await subscriptionViewsForUsers(entries)).get(user.id).account).toBeNull();
  db.find.mockResolvedValueOnce([]);
  const confirmed = await subscriptionViewsForUsers(entries);
  expect(confirmed.get('other').account.tier).toBe('free');
});

test.each(['enterprise', 'unrecognised-fixture'])(
  'unsupported recorded %s cannot be reported as an effective paid account plan',
  tier => {
    const result = projectSubscriptionView(user, [
      { userId: user.id, status: 'active', plan: tier, currentPeriodEnd: future },
    ]);
    expect(result.account).toMatchObject({
      tier: 'free',
      recordedTier: tier,
      state: 'unsupported',
    });
    const fallback = projectSubscriptionView({ ...user, subscriptionTier: tier }, []);
    expect(fallback.account).toMatchObject({
      tier: 'free',
      recordedTier: tier,
      state: 'unsupported',
    });
  }
);

test('unavailable trade evidence does not downgrade or fabricate a confirmed account plan', () => {
  const result = projectSubscriptionView(user, [], undefined, now.getTime(), false);
  expect(result.account).toMatchObject({ tier: 'pro_plus', source: 'legacy' });
  expect(result.tradeGrant).toBeNull();
  expect(result.tradeGrantStatus).toBe('unavailable');
});

test('an incomplete manual record does not imply an intentional lifetime grant', () => {
  const missingEnd = { ...user, subscription: { tier: 'pro', status: 'active', grantedAt: past } };
  expect(projectSubscriptionView(missingEnd, []).manual).toMatchObject({ state: 'unknown' });
  expect(projectSubscriptionView(user, []).manual).toMatchObject({
    state: 'active',
    expiresAt: null,
  });
});
