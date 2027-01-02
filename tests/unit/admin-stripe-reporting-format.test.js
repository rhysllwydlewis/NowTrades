const {
  formatMoney,
  formatRows,
  hasCompleteReport,
  reportState,
} = require('../../public/assets/js/utils/admin-stripe-reporting');
function report() {
  const to = 1797350400;
  return {
    reportAvailable: true,
    available: false,
    status: 'complete',
    window: { from: to - 30 * 86400, to, basis: 'charge_created_at' },
    coverage: {
      complete: true,
      maxPagesPerList: 10,
      lists: {
        charges: { complete: true, pages: 1, rows: 2 },
        subscriptions: { complete: true, pages: 1, rows: 1 },
        customers: { complete: true, pages: 1, rows: 0 },
      },
    },
    chargeTotals: [
      { currency: 'gbp', minorUnitExponent: 2, grossMinor: 150, refundedMinor: 50, netMinor: 100 },
      {
        currency: 'jpy',
        minorUnitExponent: 0,
        grossMinor: 1000,
        refundedMinor: 400,
        netMinor: 600,
      },
    ],
    balanceTotals: [
      { currency: 'usd', minorUnitExponent: 2, availableMinor: -100, pendingMinor: 50 },
    ],
    activeSubscriptions: 1,
    subscriptionBreakdown: {
      active: 1,
      trialing: 0,
      past_due: 0,
      canceled: 0,
      incomplete: 0,
      incomplete_expired: 0,
      paused: 0,
      unpaid: 0,
      other: 0,
    },
    totalCharges: 2,
    successfulCharges: 2,
    newCustomers: 0,
  };
}
test('exact minor units preserve denomination, sign and precision', () => {
  expect(formatMoney('gbp', 2, 123456)).toBe('£1,234.56');
  expect(formatMoney('usd', 2, -75)).toBe('-USD 0.75');
  expect(formatMoney('jpy', 0, 500)).toBe('JPY 500');
  expect(formatMoney('kwd', 3, 1234)).toBe('KWD 1.234');
  expect(formatMoney('gbp', 2, Number.MAX_SAFE_INTEGER)).toBe('£90,071,992,547,409.91');
  expect(formatRows(report().chargeTotals, 'netMinor', 'empty')).toEqual(['£1.00', 'JPY 600']);
  expect(formatRows([], 'netMinor', 'No captured charges')).toEqual(['No captured charges']);
});
test('complete mixed receipt is available despite legacy GBP projection being unavailable', () => {
  expect(hasCompleteReport(report())).toBe(true);
  expect(reportState(report())).toBe('available');
});
test.each([
  d => {
    d.window.from++;
  },
  d => {
    d.chargeTotals[0].netMinor++;
  },
  d => {
    d.chargeTotals.push(d.chargeTotals[0]);
  },
  d => {
    d.coverage.lists.charges.complete = false;
  },
  d => {
    d.coverage.lists.charges.pages = 11;
  },
  d => {
    d.subscriptionBreakdown.canceled = 1;
  },
  d => {
    d.newCustomers++;
  },
  d => {
    d.chargeTotals = [];
  },
  d => {
    d.successfulCharges = 0;
  },
  d => {
    d.successfulCharges = 1;
  },
  d => {
    d.chargeTotals[0].minorUnitExponent = 0;
  },
  d => {
    d.balanceTotals[0].minorUnitExponent = 3;
  },
  d => {
    d.chargeTotals[0].currency = ['gbp'];
  },
])('contradictory receipts withhold totals', change => {
  const data = report();
  change(data);
  expect(hasCompleteReport(data)).toBe(false);
  expect(reportState(data)).toBe('unknown');
});
test('provider outcomes do not mistake cap or legacy receipt for complete', () => {
  expect(reportState({ available: false, reportAvailable: false, status: 'incomplete' })).toBe(
    'partial'
  );
  expect(reportState({ available: true, totalRevenue: 0 })).toBe('unknown');
  expect(reportState({ available: false, status: 'not_configured' })).toBe('disabled');
  expect(reportState({ status: 'unavailable' })).toBe('unavailable');
});

test('a genuinely empty charge cohort remains confirmed while known denomination conventions agree with the server', () => {
  const data = report();
  data.chargeTotals = [];
  data.successfulCharges = 0;
  expect(reportState(data)).toBe('available');
  const { minorUnitExponent } = require('../../services/adminStripeReporting');
  for (const currency of ['gbp', 'usd', 'jpy', 'kwd', 'isk', 'ugx', 'huf', 'twd']) {
    data.balanceTotals = [
      {
        currency,
        minorUnitExponent: minorUnitExponent(currency),
        availableMinor: 100,
        pendingMinor: 0,
      },
    ];
    expect(reportState(data)).toBe('available');
  }
});
