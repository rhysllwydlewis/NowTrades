export function providerReport(mixed = false) {
  const to = 1797350400;
  const chargeTotals = mixed
    ? [
        {
          currency: 'gbp',
          minorUnitExponent: 2,
          grossMinor: 12345,
          refundedMinor: 345,
          netMinor: 12000,
        },
        {
          currency: 'jpy',
          minorUnitExponent: 0,
          grossMinor: 900,
          refundedMinor: 100,
          netMinor: 800,
        },
        {
          currency: 'usd',
          minorUnitExponent: 2,
          grossMinor: 2500,
          refundedMinor: 700,
          netMinor: 1800,
        },
      ]
    : [
        {
          currency: 'gbp',
          minorUnitExponent: 2,
          grossMinor: 1250,
          refundedMinor: 1250,
          netMinor: 0,
        },
      ];
  const lists = Object.fromEntries(
    Object.entries({ charges: chargeTotals.length, subscriptions: 13, customers: 2 }).map(
      ([name, rows]) => [name, { complete: true, pages: 1, rows }]
    )
  );
  return {
    available: !mixed,
    reportAvailable: true,
    status: 'complete',
    coverage: { complete: true, maxPagesPerList: 10, lists },
    window: { from: to - 30 * 86400, to, basis: 'charge_created_at' },
    chargeTotals,
    balanceTotals: [
      { currency: 'gbp', minorUnitExponent: 2, availableMinor: 100, pendingMinor: 50 },
      ...(mixed
        ? [
            { currency: 'jpy', minorUnitExponent: 0, availableMinor: 900, pendingMinor: 0 },
            { currency: 'usd', minorUnitExponent: 2, availableMinor: -75, pendingMinor: 125 },
          ]
        : []),
    ],
    activeSubscriptions: 7,
    subscriptionBreakdown: {
      active: 7,
      trialing: 2,
      past_due: 1,
      canceled: 3,
      incomplete: 0,
      incomplete_expired: 0,
      paused: 0,
      unpaid: 0,
      other: 0,
    },
    totalCharges: chargeTotals.length,
    successfulCharges: chargeTotals.length,
    newCustomers: 2,
  };
}
