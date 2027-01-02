'use strict';
const { describeSources } = require('../../services/seoSourceStatus.service');
const now = Date.parse('2026-12-31T10:00:00Z');
const property = 'sc-domain:fixture.test';
const status = (ingestionStatus = [], config = {}) =>
  describeSources({
    property,
    now,
    gscConfigured: true,
    googleAdsConfigured: true,
    ingestionStatus,
    ...config,
  });
const gsc = {
  id: 'gsc',
  status: 'success',
  property,
  lastRunAt: '2026-12-30T10:00:00Z',
  periodStart: '2026-12-01',
  periodEnd: '2026-12-28',
  rowsWritten: 0,
  lastSuccessVerified: true,
};

test('configuration is not proof of an authorized current read', () => {
  const data = status();
  expect(data[0]).toMatchObject({
    state: 'never_synced',
    authorization: 'unverified',
    lastSuccessAt: null,
  });
  expect(status([], { gscConfigured: false })[0].state).toBe('not_configured');
});
test('a confirmed zero receipt remains a fresh verified historical read', () => {
  expect(status([gsc])[0]).toMatchObject({
    state: 'fresh',
    rowsWritten: 0,
    authorization: 'previous_success',
    periodEnd: gsc.periodEnd,
  });
});
test('old coverage, failed attempts and property mismatches remain distinguishable', () => {
  expect(status([{ ...gsc, periodEnd: '2026-11-30' }])[0].state).toBe('stale');
  expect(status([{ ...gsc, property: 'sc-domain:other.test' }])[0].state).toBe('scope_unverified');
  expect(
    status([
      {
        ...gsc,
        status: 'error',
        lastRunAt: '2026-12-31T09:00:00Z',
        lastSuccessAt: gsc.lastRunAt,
        lastSuccessProperty: property,
        lastSuccessPeriodStart: gsc.periodStart,
        lastSuccessPeriodEnd: gsc.periodEnd,
      },
    ])[0]
  ).toMatchObject({
    state: 'last_attempt_failed',
    lastSuccessAt: '2026-12-30T10:00:00.000Z',
    lastAttemptAt: '2026-12-31T09:00:00.000Z',
  });
  expect(status([{ id: 'gsc', status: 'success', lastRunAt: 'invalid' }])[0].state).toBe(
    'unavailable'
  );
});
test('CSV fallback is independent of Google Ads configuration or failure', () => {
  const [, ads, csv] = status(
    [
      {
        id: 'keyword_csv',
        status: 'success',
        lastRunAt: '2026-12-30T10:00:00Z',
        rowsWritten: 4,
        lastSuccessVerified: true,
      },
    ],
    { googleAdsConfigured: false }
  );
  expect(ads.state).toBe('not_configured');
  expect(csv).toMatchObject({ state: 'fresh', rowsWritten: 4, authorization: 'not_applicable' });
});

test('legacy successful reports without confirmed storage remain unverified', () => {
  expect(status([{ ...gsc, lastSuccessVerified: false }])[0]).toMatchObject({
    state: 'legacy_recorded',
    authorization: 'unverified',
    lastSuccessVerified: false,
  });
});
