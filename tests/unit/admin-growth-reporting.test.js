'use strict';
const { buildGrowthReport } = require('../../services/adminGrowthReporting.service');
const now = Date.parse('2027-01-01T12:00:00Z');
const row = createdAt => ({ id: 'synthetic-record', email: 'fixture@example.invalid', createdAt });

test('valid signup and plan buckets survive malformed historic and unknown creation dates without exposing records', () => {
  const report = buildGrowthReport(
    [
      row('2026-12-19T00:00:00Z'),
      row('2026-12-31T23:30:00-02:00'),
      row(Date.parse('2027-01-01T09:30:00Z')),
      row('1990-01-01T00:00:00Z'),
      row('2001-02-29'),
      row(null),
      row('2026-12-29T09:00:00'),
      row('2027-01-02T00:00:00Z'),
      row(true),
    ],
    [
      row(new Date('2026-12-20T08:00:00Z')),
      row('2026-12-20'),
      row('2026-12-21T00:30:00+02:00'),
      row('1999-not-a-date'),
      row(['2026-12-20']),
      {},
    ],
    now
  );
  expect(report.series).toHaveLength(14);
  expect(report.series[0]).toEqual({ date: '2026-12-19', signups: 1, plans: 0 });
  expect(report.series[1]).toEqual({ date: '2026-12-20', signups: 0, plans: 3 });
  expect(report.series.at(-1)).toEqual({ date: '2027-01-01', signups: 2, plans: 0 });
  expect(report.series.reduce((sum, bucket) => sum + bucket.signups, 0)).toBe(3);
  expect(report.series.reduce((sum, bucket) => sum + bucket.plans, 0)).toBe(3);
  expect(report.coverage).toEqual({ timeZone: 'UTC', unknownSignupDates: 5, unknownPlanDates: 3 });
  expect(JSON.stringify(report)).not.toContain('synthetic-record');
  expect(JSON.stringify(report)).not.toContain('fixture@example.invalid');
});

test('calendar-invalid, ambiguous and future creation dates are counted as unknown, not rolled into another day', () => {
  const report = buildGrowthReport(
    [
      row('2024-02-29T00:00:00Z'),
      row('2023-02-29'),
      row('2026-12-32'),
      row('2026-12-31T24:00:00Z'),
      row('2026-12-31T00:00:00+25:00'),
      row('2027-01-01T13:00:00Z'),
      row(new Date('invalid')),
      row(Number.NaN),
      row('1/1/27'),
      row('2026-12-31T23:59:59.123456Z'),
    ],
    [],
    now
  );
  expect(report.coverage.unknownSignupDates).toBe(8);
  expect(report.series.find(bucket => bucket.date === '2026-12-31').signups).toBe(1);
});

test('valid empty collections and old valid rows are confirmed zero buckets, not an unavailable report', () => {
  const report = buildGrowthReport([row('2000-01-01')], [], now);
  expect(report.series).toHaveLength(14);
  expect(report.series.every(bucket => bucket.signups === 0 && bucket.plans === 0)).toBe(true);
  expect(report.coverage).toEqual({ timeZone: 'UTC', unknownSignupDates: 0, unknownPlanDates: 0 });
});
test('UTC calendar labels remain consecutive across timezone/DST boundary', () => {
  const report = buildGrowthReport([], [], Date.parse('2026-11-03T00:30:00Z'));
  expect(report.series.map(bucket => bucket.date)).toEqual(
    Array.from({ length: 14 }, (_, i) =>
      new Date(Date.parse('2026-11-03T00:00:00Z') - (13 - i) * 86400000).toISOString().slice(0, 10)
    )
  );
});
test('malformed unavailable collection does not manufacture zero totals', () => {
  expect(() => buildGrowthReport(null, [], now)).toThrow('source unavailable');
  expect(() => buildGrowthReport([], {}, now)).toThrow('source unavailable');
});
