'use strict';
const {
  readAdminStripeReport,
  readStripePages,
  minorUnitExponent,
} = require('../../services/adminStripeReporting');
const NOW = 1797350400;
const charge = (id, currency = 'gbp', gross = 1250, refund = 250) => ({
  id,
  currency,
  amount: gross,
  amount_captured: gross,
  amount_refunded: refund,
  status: 'succeeded',
  paid: true,
  created: NOW - 100,
});
const paginate = rows =>
  jest.fn(async ({ limit, starting_after }) => {
    const start = starting_after ? rows.findIndex(row => row.id === starting_after) + 1 : 0;
    const data = rows.slice(start, start + limit);
    return { data, has_more: start + data.length < rows.length };
  });
function fixture({
  charges = [],
  subscriptions = [],
  customers = [],
  balance = { available: [], pending: [] },
} = {}) {
  return {
    charges: { list: paginate(charges) },
    subscriptions: { list: paginate(subscriptions) },
    customers: { list: paginate(customers) },
    balance: { retrieve: jest.fn(async () => balance) },
  };
}
test('all three lists page beyond 100 with stable filter and cursor', async () => {
  const stripe = fixture({
    charges: Array.from({ length: 101 }, (_, i) => charge('ch' + i)),
    subscriptions: Array.from({ length: 105 }, (_, i) => ({
      id: 's' + i,
      status: i < 101 ? 'active' : 'trialing',
      created: NOW - 200,
    })),
    customers: Array.from({ length: 103 }, (_, i) => ({ id: 'c' + i, created: NOW - 200 })),
  });
  const report = await readAdminStripeReport(stripe, NOW);
  expect(report).toMatchObject({
    status: 'complete',
    reportAvailable: true,
    totalCharges: 101,
    successfulCharges: 101,
    activeSubscriptions: 101,
    newCustomers: 103,
    subscriptionBreakdown: { active: 101, trialing: 4 },
    chargeTotals: [{ currency: 'gbp', grossMinor: 126250, refundedMinor: 25250, netMinor: 101000 }],
  });
  expect(stripe.charges.list.mock.calls[1][0]).toEqual({
    created: { gte: NOW - 30 * 86400, lte: NOW },
    limit: 100,
    starting_after: 'ch99',
  });
  expect(stripe.subscriptions.list.mock.calls[1][0]).toEqual({
    status: 'all',
    created: { lte: NOW },
    limit: 100,
    starting_after: 's99',
  });
  expect(stripe.customers.list.mock.calls[1][0]).toEqual({
    created: { gte: NOW - 30 * 86400, lte: NOW },
    limit: 100,
    starting_after: 'c99',
  });
});
test('bounded cap has truthful incomplete state and no money/count totals', async () => {
  const stripe = fixture({ charges: Array.from({ length: 1001 }, (_, i) => charge('ch' + i)) });
  const report = await readAdminStripeReport(stripe, NOW);
  expect(report).toMatchObject({
    available: false,
    reportAvailable: false,
    status: 'incomplete',
    coverage: { complete: false, lists: { charges: { complete: false, pages: 10, rows: 1000 } } },
  });
  expect(report.chargeTotals).toBeUndefined();
  expect(report.activeSubscriptions).toBeUndefined();
});
test.each([
  [[{ data: [{ id: 'x' }] }]],
  [[{ data: [], has_more: true }]],
  [
    [
      { data: [{ id: 'x' }], has_more: true },
      { data: [{ id: 'x' }], has_more: false },
    ],
  ],
  [[{ data: [{}], has_more: false }]],
])('reject invalid pagination evidence', async pages => {
  const responses = [...pages];
  const list = jest.fn(async () => responses.shift() ?? { data: [], has_more: false });
  await expect(readStripePages(list, {})).rejects.toThrow('evidence unavailable');
});
test('original currency amounts and signed balances stay separate', async () => {
  const stripe = fixture({
    charges: [
      charge('a', 'gbp', 12345, 345),
      charge('b', 'usd', 2500, 700),
      charge('c', 'jpy', 900, 100),
    ],
    balance: {
      available: [
        { currency: 'gbp', amount: 100 },
        { currency: 'jpy', amount: 900 },
        { currency: 'usd', amount: -75 },
      ],
      pending: [{ currency: 'usd', amount: 125 }],
    },
  });
  const report = await readAdminStripeReport(stripe, NOW);
  expect(report).toMatchObject({
    reportAvailable: true,
    available: false,
    totalRevenue: null,
    monthRevenue: null,
    availableBalance: null,
  });
  expect(report.chargeTotals).toEqual([
    {
      currency: 'gbp',
      minorUnitExponent: 2,
      grossMinor: 12345,
      refundedMinor: 345,
      netMinor: 12000,
    },
    { currency: 'jpy', minorUnitExponent: 0, grossMinor: 900, refundedMinor: 100, netMinor: 800 },
    { currency: 'usd', minorUnitExponent: 2, grossMinor: 2500, refundedMinor: 700, netMinor: 1800 },
  ]);
  expect(report.balanceTotals).toContainEqual({
    currency: 'usd',
    minorUnitExponent: 2,
    availableMinor: -75,
    pendingMinor: 125,
  });
  expect(['jpy', 'isk', 'ugx', 'huf', 'twd', 'kwd'].map(minorUnitExponent)).toEqual([
    0, 2, 2, 2, 2, 3,
  ]);
});
test('empty complete report differs from invalid provider amounts', async () => {
  expect(await readAdminStripeReport(fixture(), NOW)).toMatchObject({
    available: true,
    reportAvailable: true,
    totalRevenue: 0,
    activeSubscriptions: 0,
    chargeTotals: [],
  });
  await expect(
    readAdminStripeReport(fixture({ charges: [charge('x', 'gbp', 100, 101)] }), NOW)
  ).rejects.toThrow('evidence unavailable');
  await expect(
    readAdminStripeReport(
      fixture({
        balance: {
          available: [
            { currency: 'gbp', amount: 1 },
            { currency: 'gbp', amount: 2 },
          ],
          pending: [],
        },
      }),
      NOW
    )
  ).rejects.toThrow('evidence unavailable');
});

test('customer and subscription counts are limited to confirmed creation windows', async () => {
  const from = NOW - 30 * 86400;
  const valid = fixture({
    customers: [
      { id: 'first', created: from },
      { id: 'last', created: NOW },
    ],
    subscriptions: [{ id: 'old', created: from - 100, status: 'active' }],
  });
  expect(await readAdminStripeReport(valid, NOW)).toMatchObject({
    status: 'complete',
    newCustomers: 2,
    activeSubscriptions: 1,
  });
  for (const created of [from - 1, NOW + 1, undefined, 'unconfirmed']) {
    await expect(
      readAdminStripeReport(fixture({ customers: [{ id: 'bad-customer', created }] }), NOW)
    ).rejects.toThrow('customer outside window or missing creation time');
  }
  for (const created of [NOW + 1, -1, undefined, 'unconfirmed']) {
    await expect(
      readAdminStripeReport(
        fixture({ subscriptions: [{ id: 'bad-subscription', created, status: 'active' }] }),
        NOW
      )
    ).rejects.toThrow('subscription outside window or missing creation time');
  }
});
