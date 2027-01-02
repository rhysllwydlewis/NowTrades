'use strict';

// Run only the existing read-only report route, with synthetic service
// receipts. No billing client, account, middleware or provider is invoked.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../routes/subscriptions-v2.js'), 'utf8');
const beginning = source.indexOf("router.get('/admin/revenue'");
const routeSource = source.slice(
  beginning,
  source.indexOf('async function stripeWebhookHandler', beginning)
);
const mrr = { totalMRR: 25, activeSubscriptions: 1, byPlan: { fixture: 25 } };
const churn = { source: 'stored_subscription_snapshot', churnRate: '0.00' };
const stats = { total: 1 };
const unavailable = () => Promise.reject(new Error('synthetic unavailable'));

async function observe({
  getMrr = () => Promise.resolve(mrr),
  getChurn = () => Promise.resolve(churn),
  getStats = () => Promise.resolve(stats),
} = {}) {
  let handler;
  vm.runInNewContext(routeSource, {
    router: {
      get: (_path, ...handlers) => {
        handler = handlers.at(-1);
      },
    },
    authRequired: () => {},
    roleRequired: () => {},
    paymentService: { calculateMRR: getMrr, calculateChurnRate: getChurn },
    subscriptionService: { getSubscriptionStats: getStats },
  });
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  await handler({}, res);
  return { code: res.status.mock.calls[0]?.[0] ?? 200, body: res.json.mock.calls[0][0] };
}

describe('independent stored subscription report receipts', () => {
  test('a failed churn and statistics read cannot suppress confirmed MRR', async () => {
    expect(await observe({ getChurn: unavailable, getStats: unavailable })).toMatchObject({
      code: 200,
      body: {
        success: true,
        coverage: 'partial',
        revenue: { mrr: 25, activeSubscriptions: 1 },
        churn: null,
        subscriptionStats: null,
      },
    });
  });
  test('a failed revenue read cannot suppress a recorded churn receipt', async () => {
    expect(await observe({ getMrr: unavailable })).toMatchObject({
      code: 200,
      body: { coverage: 'partial', revenue: null, churn, subscriptionStats: stats },
    });
  });
  test('ordinary full receipt remains complete and stats failure is not silently inferred as zero', async () => {
    expect(await observe()).toMatchObject({
      code: 200,
      body: { coverage: 'complete', revenue: { mrr: 25 }, churn, subscriptionStats: stats },
    });
    expect(await observe({ getStats: unavailable })).toMatchObject({
      code: 200,
      body: { coverage: 'partial', revenue: { mrr: 25 }, churn, subscriptionStats: null },
    });
  });
  test('all unavailable reads produce an honest unavailable response', async () => {
    expect(
      await observe({ getMrr: unavailable, getChurn: unavailable, getStats: unavailable })
    ).toEqual({
      code: 503,
      body: { success: false, error: 'Subscription reports unavailable' },
    });
  });
});
