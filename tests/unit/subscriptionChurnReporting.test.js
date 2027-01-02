'use strict';

const { summarizeSubscriptionChurn } = require('../../services/subscriptionChurnReporting.service');

const end = Date.parse('2027-01-01T12:00:00Z');
const day = 86400000;
const ago = days => new Date(end - days * day).toISOString();
const start = ago(30);
const established = (status, extra = {}) => ({ status, createdAt: ago(60), ...extra });
const report = rows => summarizeSubscriptionChurn(rows, 30, end);

describe('recorded subscription churn', () => {
  test('uses the same opening cohort for both numerator and denominator', () => {
    const result = report([
      established('active'),
      established('canceled', { canceledAt: ago(5) }),
      established('canceled', { canceledAt: ago(20) }),
      { status: 'canceled', createdAt: ago(10), canceledAt: ago(4) },
      { status: 'active', createdAt: ago(7) },
    ]);
    expect(result).toMatchObject({
      source: 'stored_subscription_snapshot',
      periodStart: start,
      periodEnd: ago(0),
      activeAtStart: 3,
      canceled: 2,
      retained: 1,
      excludedRecords: 2,
      unknownRecords: 0,
      coverage: 'complete',
      churnRate: '66.67',
    });
  });

  test('all recorded opening contracts lost is 100%, not a zero denominator', () => {
    expect(report([established('canceled', { canceledAt: ago(1) })])).toMatchObject({
      activeAtStart: 1,
      canceled: 1,
      churnRate: '100.00',
    });
  });

  test('open statuses count while scheduled cancellation is only intent', () => {
    expect(
      report([
        established('active', { canceledAt: ago(2), cancelAtPeriodEnd: true }),
        established('trialing'),
        established('past_due'),
      ])
    ).toMatchObject({
      activeAtStart: 3,
      retained: 3,
      canceled: 0,
      churnRate: '0.00',
      coverage: 'complete',
    });
  });

  test('opening boundary excludes acquisitions at cutoff but includes losses at cutoff and now', () => {
    expect(
      report([
        established('canceled', { canceledAt: start }),
        established('canceled', { canceledAt: ago(0) }),
        established('canceled', { canceledAt: ago(31) }),
        { createdAt: start, status: 'active' },
        established('incomplete_expired', { canceledAt: ago(2) }),
      ])
    ).toMatchObject({ activeAtStart: 2, canceled: 2, excludedRecords: 3, churnRate: '100.00' });
  });

  test('explicit observed end takes precedence over cancellation intent', () => {
    expect(
      report([
        established('canceled', { canceledAt: ago(31), endedAt: ago(1), cancelAtPeriodEnd: true }),
      ])
    ).toMatchObject({ activeAtStart: 1, canceled: 1, churnRate: '100.00' });
  });

  test('provider cancellation intent without observed end remains unresolved after terminal reconciliation', () => {
    const terminal = established('canceled', {
      stripeSubscriptionId: 'fixture-contract',
      providerStatus: 'canceled',
      canceledAt: ago(35),
      currentPeriodEnd: ago(5),
      cancelAtPeriodEnd: false,
      metadata: { providerStatus: 'canceled', lastProviderReconciliation: ago(4) },
    });
    expect(report([terminal, established('active')])).toMatchObject({
      activeAtStart: 1,
      retained: 1,
      canceled: 0,
      excludedRecords: 0,
      unknownRecords: 1,
      coverage: 'partial',
    });
    expect(report([{ ...terminal, endedAt: ago(5) }])).toMatchObject({
      activeAtStart: 1,
      canceled: 1,
      unknownRecords: 0,
      churnRate: '100.00',
    });
  });

  test('contradictory active end and rolled-over local time are unresolved', () => {
    expect(
      report([
        established('active', { endedAt: ago(1) }),
        { status: 'active', createdAt: '2026-10-20T24:00:00Z' },
      ])
    ).toMatchObject({ activeAtStart: 0, unknownRecords: 2, churnRate: null });
  });

  test('malformed and unresolved records mark the known cohort partial, never invent losses', () => {
    const result = report([
      established('active'),
      established('canceled', { canceledAt: ago(2) }),
      null,
      { status: 'active', createdAt: '2026-02-30T22:00:00Z' },
      { status: 'active', createdAt: ago(-1) },
      established('unpaid'),
      established('paused'),
      established('canceled'),
      established('canceled', { canceledAt: ago(-1) }),
      established('canceled', { canceledAt: ago(61) }),
      established('canceled', { canceledAt: ago(5), cancelAtPeriodEnd: true }),
      established('canceled', { canceledAt: ago(5), endedAt: 'bad-date' }),
    ]);
    expect(result).toMatchObject({
      activeAtStart: 2,
      canceled: 1,
      retained: 1,
      unknownRecords: 10,
      churnRate: '50.00',
      coverage: 'partial',
    });
  });

  test('no recorded opening cohort is undefined, independently of unknown records', () => {
    expect(report([])).toMatchObject({ activeAtStart: 0, churnRate: null, coverage: 'complete' });
    expect(report([{ status: 'active', createdAt: ago(1) }])).toMatchObject({
      activeAtStart: 0,
      excludedRecords: 1,
      churnRate: null,
      coverage: 'complete',
    });
    expect(report([established('unknown')])).toMatchObject({
      activeAtStart: 0,
      unknownRecords: 1,
      churnRate: null,
      coverage: 'partial',
    });
  });
});
