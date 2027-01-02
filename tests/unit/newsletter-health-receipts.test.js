'use strict';

const { Query } = require('mingo');
const {
  COLLECTION,
  JOB_KEYS,
  getDashboardData,
} = require('../../services/backgroundJobTelemetry.service');

const key = JOB_KEYS.NEWSLETTER_CADENCE;
const now = new Date('2027-01-01T12:00:00Z');
const fresh = '2027-01-01T08:30:00.000Z';
const older = '2026-12-31T08:30:00.000Z';
const row = (status, metrics, finishedAt = fresh, trigger = 'scheduler') => ({
  id: `fixture-${status}-${finishedAt}-${trigger}`,
  jobKey: key,
  startedAt: finishedAt,
  finishedAt,
  status,
  trigger,
  metrics,
});
const notDue = row('skipped', { skipped: true, reason: 'not-due' });
const batch = (metrics, time = fresh) => row('success', { skipped: false, ...metrics }, time);
const allFailed = { total: 3, accepted: 0, failed: 3, pending: 0, complete: true };

async function dashboard(rows, { limit = 1, offline = false } = {}) {
  const db = {
    read: jest.fn().mockResolvedValue({}),
    findWithOptions: jest.fn(async (collection, filter, options) => {
      if (collection !== COLLECTION) {
        return [];
      }
      if (offline && filter.jobKey === key) {
        throw new Error('synthetic unavailable');
      }
      return new Query(filter).find(rows).sort(options.sort).limit(options.limit).all();
    }),
  };
  const data = await getDashboardData({ db, now, historyLimit: limit, log: { warn: jest.fn() } });
  return { job: data.jobs.find(job => job.key === key), data };
}

describe('read-only newsletter cadence health and receipt evidence', () => {
  const original = process.env.NEWSLETTER_CADENCE_ENABLED;
  beforeEach(() => {
    process.env.NEWSLETTER_CADENCE_ENABLED = 'true';
  });
  afterEach(() => {
    if (original === undefined) {
      delete process.env.NEWSLETTER_CADENCE_ENABLED;
    } else {
      process.env.NEWSLETTER_CADENCE_ENABLED = original;
    }
  });

  test('a fresh routine no-send check is not a batch warning or a send receipt', async () => {
    const { job } = await dashboard([notDue]);
    expect(job).toMatchObject({
      health: 'healthy',
      lastAttempt: fresh,
      lastSuccess: null,
      latestNewsletterCheck: 'not-due',
      latestNewsletterBatch: null,
      history: [{ status: 'skipped', newsletterOutcome: 'not-due' }],
    });
  });

  test('a non-throwing wrapper with all recipients failed is a failed health receipt', async () => {
    const input = batch(allFailed);
    const { job, data } = await dashboard([input]);
    expect(job).toMatchObject({
      health: 'failed',
      latestNewsletterCheck: 'all-failed',
      latestNewsletterBatch: { outcome: 'all-failed', metrics: allFailed },
      history: [{ status: 'success', newsletterOutcome: 'all-failed' }],
    });
    expect(input.status).toBe('success');
    expect(data.summary.failed).toBe(1);
  });

  test.each([1, 6])(
    'no-due ticks cannot hide the last failed batch, even at history limit %s',
    async limit => {
      const { job, data } = await dashboard([notDue, batch(allFailed, older)], { limit });
      expect(job).toMatchObject({
        health: 'failed',
        lastAttempt: fresh,
        lastSuccess: older,
        latestNewsletterCheck: 'not-due',
        latestNewsletterBatch: { outcome: 'all-failed' },
      });
      expect(data.summary.failed).toBe(1);
      expect(job.history[0].newsletterOutcome).toBe('not-due');
    }
  );

  test.each([
    [{ total: 2, accepted: 2, failed: 0 }, 'accepted', 'healthy'],
    [{ total: 0, accepted: 0, failed: 0 }, 'no-recipients', 'healthy'],
    [{ total: 2, accepted: 1, failed: 1 }, 'attention', 'warning'],
    [{ total: 2, accepted: 0, failed: 0, outbox: 2 }, 'attention', 'warning'],
    [{ total: 2, accepted: 0, failed: 2, outboxUnavailable: 1 }, 'all-failed', 'failed'],
    [{ total: 2, accepted: 2, failed: 0, complete: 'false' }, 'unconfirmed', 'warning'],
    [{ total: 2, accepted: 0, failed: 0, pending: 2, complete: false }, 'attention', 'warning'],
    [{ total: 2, accepted: 0, failed: 0, unknown: 2, claimed: 1 }, 'attention', 'warning'],
    [{ total: 2, accepted: 0, failed: 0, suppressed: 2 }, 'attention', 'warning'],
    [{ total: 2, sent: 2, failed: 0 }, 'unconfirmed', 'warning'],
    [{ total: 2, accepted: 0, failed: 2, unknown: 1 }, 'unconfirmed', 'warning'],
    [{ total: 2, accepted: '2', failed: 0 }, 'unconfirmed', 'warning'],
  ])(
    'projects confirmed batch outcome, without inferring delivery %#',
    async (metrics, outcome, health) => {
      const { job } = await dashboard([batch(metrics)]);
      expect(job).toMatchObject({
        health,
        latestNewsletterCheck: outcome,
        latestNewsletterBatch: { outcome },
        history: [{ newsletterOutcome: outcome }],
      });
    }
  );

  test.each([
    { total: 2, accepted: 2, failed: 0, unknown: { invalid: true } },
    { total: 2, accepted: 2, failed: 0, complete: [] },
    {
      total: 2,
      accepted: 2,
      failed: 0,
      ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`extra${i}`, 0])),
      pending: 1,
    },
    { total: 2, accepted: 2, failed: 0, skipped: true },
    { total: 2, accepted: 2, failed: 0, reason: 'not-due' },
  ])('uses the same conservative raw receipt outcome in every projection %#', async metrics => {
    const { job } = await dashboard([batch(metrics)]);
    expect(job).toMatchObject({
      health: 'warning',
      latestNewsletterCheck: 'unconfirmed',
      latestNewsletterBatch: { outcome: 'unconfirmed' },
      history: [{ newsletterOutcome: 'unconfirmed' }],
    });
  });

  test.each([
    { skipped: false, reason: 'not-due' },
    { skipped: true, reason: 'not-due', accepted: 1 },
    { skipped: true, reason: 'not-due', sent: 1 },
    { skipped: true, reason: 'not-due', pending: {} },
    { reason: 'email-disabled', skipped: false },
  ])(
    'does not treat contradictory skipped records as confirmed no-send checks %#',
    async metrics => {
      const { job } = await dashboard([row('skipped', metrics)]);
      expect(job).toMatchObject({
        health: 'warning',
        latestNewsletterCheck: 'unconfirmed',
        latestNewsletterBatch: null,
        history: [{ newsletterOutcome: 'unconfirmed' }],
      });
    }
  );

  test('a prior scheduler error remains visible after a no-send tick, without inventing a batch', async () => {
    const { job } = await dashboard([notDue, row('failed', {}, older)]);
    expect(job).toMatchObject({
      health: 'failed',
      lastFailure: older,
      latestNewsletterCheck: 'not-due',
      latestNewsletterBatch: null,
    });
  });

  test('manual acceptance cannot retire a failed recorded scheduled batch', async () => {
    const { job } = await dashboard([
      notDue,
      batch(allFailed, older),
      row('success', { total: 1, accepted: 1, failed: 0 }, now.toISOString(), 'manual'),
    ]);
    expect(job).toMatchObject({
      health: 'failed',
      lastAttempt: fresh,
      lastSuccess: older,
      latestNewsletterBatch: { outcome: 'all-failed' },
    });
  });

  test('stale not-due, email-disabled skip, and telemetry outage are not claimed healthy', async () => {
    const stale = await dashboard([row('skipped', { reason: 'not-due' }, older)]);
    expect(stale.job).toMatchObject({ health: 'overdue', latestNewsletterCheck: 'not-due' });
    const disabled = await dashboard([row('skipped', { reason: 'email-disabled' })]);
    expect(disabled.job).toMatchObject({
      health: 'warning',
      latestNewsletterCheck: 'email-disabled',
    });
    const unavailable = await dashboard([notDue], { offline: true });
    expect(unavailable.job).toMatchObject({
      health: 'unavailable',
      latestNewsletterCheck: null,
      latestNewsletterBatch: null,
    });
  });
});
