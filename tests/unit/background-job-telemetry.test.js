'use strict';

const {
  COLLECTION,
  JOB_KEYS,
  classifyHealth,
  getDashboardData,
  recordRun,
  sanitizeError,
} = require('../../services/backgroundJobTelemetry.service');

describe('background job telemetry', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  test('persists sanitised run telemetry without throwing when storage succeeds', async () => {
    const db = { insertOne: jest.fn().mockResolvedValue(true) };
    const startedAt = new Date('2026-07-17T09:00:00.000Z');
    const finishedAt = new Date('2026-07-17T09:00:02.500Z');

    const run = await recordRun(
      {
        jobKey: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
        status: 'success',
        startedAt,
        finishedAt,
        metrics: {
          checked: 3,
          expired: 2,
          apiKey: 'secret-metric-value',
          nested: { hidden: true },
        },
        error: 'token=secret-value https://example.com/private',
      },
      { db, log: { warn: jest.fn() } }
    );

    expect(run).toEqual(
      expect.objectContaining({
        jobKey: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
        durationMs: 2500,
        metrics: { checked: 3, expired: 2, apiKey: '[redacted]' },
      })
    );
    expect(run.error).toContain('[redacted]');
    expect(run.error).toContain('[url removed]');
    expect(run.error).not.toContain('secret-value');
    expect(JSON.stringify(run.metrics)).not.toContain('secret-metric-value');
    expect(db.insertOne).toHaveBeenCalledWith(COLLECTION, run);
  });

  test('treats telemetry persistence failures as non-fatal', async () => {
    const log = { warn: jest.fn() };
    await expect(
      recordRun(
        {
          jobKey: JOB_KEYS.SYSTEM_CHECKS,
          status: 'failed',
          error: 'database unavailable',
        },
        {
          db: { insertOne: jest.fn().mockRejectedValue(new Error('offline')) },
          log,
        }
      )
    ).resolves.toEqual(expect.objectContaining({ jobKey: JOB_KEYS.SYSTEM_CHECKS }));
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not persist run'),
      'offline'
    );
  });

  test('aggregates shared telemetry with existing scheduler histories', async () => {
    process.env.NODE_ENV = 'production';
    const now = new Date('2026-07-17T10:00:00.000Z');
    const db = {
      insertOne: jest.fn(),
      read: jest.fn().mockResolvedValue({
        emailAutomation: {
          actionPrompts: {
            cron: '30 8 * * *',
            runHistory: [
              {
                startedAt: '2026-07-17T09:00:00.000Z',
                finishedAt: '2026-07-17T09:00:05.000Z',
                durationMs: 5000,
                scanned: 20,
                sent: 4,
                errors: 0,
              },
            ],
          },
        },
      }),
      findWithOptions: jest.fn(async collection => {
        if (collection === COLLECTION) {
          return [
            {
              id: 'jobrun_review',
              jobKey: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
              status: 'success',
              startedAt: '2026-07-17T09:15:00.000Z',
              finishedAt: '2026-07-17T09:15:01.000Z',
              durationMs: 1000,
              metrics: { checked: 2, expired: 1 },
            },
          ];
        }
        if (collection === 'system_checks') {
          return [
            {
              status: 'pass',
              startedAt: '2026-07-17T03:00:00.000Z',
              finishedAt: '2026-07-17T03:00:02.000Z',
              durationMs: 2000,
              checks: [{ ok: true }, { ok: true, warning: 'auth redirect' }],
            },
          ];
        }
        return [];
      }),
    };

    const data = await getDashboardData({
      db,
      now,
      historyLimit: 5,
      dateService: {
        getStatus: () => ({
          scheduled: true,
          nextRun: new Date('2026-08-01T02:00:00.000Z'),
        }),
      },
      log: { warn: jest.fn() },
    });

    expect(data.jobs).toHaveLength(13);
    expect(data.jobs.find(job => job.key === JOB_KEYS.REVIEW_REQUEST_MAINTENANCE)).toEqual(
      expect.objectContaining({ health: 'healthy', telemetry: 'full' })
    );
    expect(data.jobs.find(job => job.key === JOB_KEYS.SYSTEM_CHECKS)).toEqual(
      expect.objectContaining({ health: 'healthy', telemetry: 'partial' })
    );
    expect(data.jobs.find(job => job.key === JOB_KEYS.ACTION_PROMPTS)).toEqual(
      expect.objectContaining({
        schedule: '30 8 * * *',
        scheduleSource: 'settings',
        latestMetrics: expect.objectContaining({ scanned: 20, sent: 4 }),
      })
    );
    expect(data.jobs.find(job => job.key === JOB_KEYS.DATE_MANAGEMENT).nextRun).toBe(
      '2026-08-01T02:00:00.000Z'
    );
    expect(data.summary).toEqual(
      expect.objectContaining({ total: 13, attention: 10, unknown: 10 })
    );
  });

  test('labels policy source review reminders and historical date update flags without implying runtime publication', async () => {
    const db = {
      read: jest.fn().mockResolvedValue({}),
      findWithOptions: jest.fn(async collection =>
        collection === 'audit_logs'
          ? [{ id: 'historical-fixture', timestamp: '2026-07-01T02:00:00Z' }]
          : []
      ),
    };
    const data = await getDashboardData({
      db,
      now: new Date('2026-07-17T10:00:00Z'),
      dateService: { getStatus: () => ({ scheduled: true, nextRun: '2026-08-01T02:00:00Z' }) },
    });
    const job = data.jobs.find(row => row.key === JOB_KEYS.DATE_MANAGEMENT);
    expect(job.name).toBe('Policy source review reminders');
    expect(job.description).toContain('only in reviewed, version-controlled edits');
    expect(job.legacyTelemetry).toContain('historical');
    expect(job.history[0].metrics).toEqual({ historicalDateUpdateRecorded: true });
    expect(job.history[0].metrics).not.toHaveProperty('datesUpdated');
  });

  test('does not mark update-only legacy evidence overdue', () => {
    const definition = {
      enabled: true,
      staleAfterMs: 60 * 60 * 1000,
      legacyFreshnessReliable: false,
    };
    const history = [
      {
        status: 'success',
        source: 'audit_logs',
        finishedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    expect(classifyHealth(definition, history, new Date('2026-07-17T10:00:00.000Z'))).toBe(
      'unknown'
    );
  });

  test('marks successful jobs overdue after their stale threshold', () => {
    const definition = {
      enabled: true,
      staleAfterMs: 60 * 60 * 1000,
      legacyFreshnessReliable: true,
    };
    const history = [
      {
        status: 'success',
        finishedAt: '2026-07-17T07:00:00.000Z',
      },
    ];
    expect(classifyHealth(definition, history, new Date('2026-07-17T10:00:00.000Z'))).toBe(
      'overdue'
    );
  });

  test('sanitises URLs and credential-style query values', () => {
    expect(sanitizeError('Failed https://host/path?token=abc token=xyz')).toBe(
      'Failed [url removed] token=[redacted]'
    );
  });
});

describe('independent read-only job evidence', () => {
  const original = process.env.REVIEW_REQUEST_MAINTENANCE_ENABLED;
  beforeEach(() => {
    process.env.REVIEW_REQUEST_MAINTENANCE_ENABLED = 'true';
  });
  afterEach(() => {
    if (original === undefined) {
      delete process.env.REVIEW_REQUEST_MAINTENANCE_ENABLED;
    } else {
      process.env.REVIEW_REQUEST_MAINTENANCE_ENABLED = original;
    }
  });
  const now = new Date('2026-07-17T12:00:00Z');
  const jobs = [
    ...Array.from({ length: 100 }, (_, index) => ({
      id: `busy-${index}`,
      jobKey: JOB_KEYS.SYSTEM_CHECKS,
      status: 'success',
      trigger: 'manual',
      finishedAt: new Date(now - 1000 * index).toISOString(),
    })),
    ...Array.from({ length: 50 }, (_, index) => ({
      id: `quiet-${index}`,
      jobKey: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
      status: 'success',
      trigger: 'manual',
      finishedAt: new Date(now - 1000 * index).toISOString(),
    })),
    {
      id: 'quiet-failure',
      jobKey: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
      status: 'failed',
      trigger: 'scheduler',
      finishedAt: '2026-07-17T10:00:00Z',
    },
    {
      id: 'quiet-success',
      jobKey: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
      status: 'success',
      trigger: 'scheduler',
      finishedAt: '2026-07-17T09:00:00Z',
    },
  ];
  function fixture(outage = false) {
    return {
      read: async () => ({}),
      findWithOptions: jest.fn(async (collection, filter, options) => {
        if (collection !== COLLECTION) {
          return [];
        }
        if (outage && filter.jobKey === JOB_KEYS.NOTIFICATION_CLEANUP) {
          throw new Error('fixture offline');
        }
        return jobs
          .filter(row =>
            Object.entries(filter).every(([key, value]) =>
              value?.$in
                ? value.$in.includes(row[key])
                : value?.$nin
                  ? !value.$nin.includes(row[key])
                  : row[key] === value
            )
          )
          .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
          .slice(0, options.limit);
      }),
    };
  }
  test.each([1, 6, 20])(
    'a quiet failure and its preceding success survive a noisy manual neighbour, history limit %s',
    async historyLimit => {
      const db = fixture(),
        data = await getDashboardData({ db, now, historyLimit, log: { warn: jest.fn() } });
      const result = data.jobs.find(j => j.key === JOB_KEYS.REVIEW_REQUEST_MAINTENANCE);
      expect(result.history).toHaveLength(historyLimit);
      expect(result.lastAttempt).toBe('2026-07-17T10:00:00.000Z');
      expect(result.lastFailure).toBe('2026-07-17T10:00:00.000Z');
      expect(result.lastSuccess).toBe('2026-07-17T09:00:00.000Z');
      expect(result.health).toBe('failed');
      expect(
        db.findWithOptions.mock.calls
          .filter(([collection]) => collection === COLLECTION)
          .every(([, filter, options]) => filter.jobKey && options.throwOnError)
      ).toBe(true);
    }
  );
  test('an unreadable job differs from a not-yet-recorded job and the attention count agrees', async () => {
    const data = await getDashboardData({ db: fixture(true), now, log: { warn: jest.fn() } });
    const failed = data.jobs.find(j => j.key === JOB_KEYS.NOTIFICATION_CLEANUP);
    expect(failed).toMatchObject({
      health: 'unavailable',
      evidenceState: 'unavailable',
      evidenceConfirmedAt: null,
    });
    expect(data.jobs.find(j => j.key === JOB_KEYS.BADGE_EVALUATION)).toMatchObject({
      health: 'unknown',
      evidenceState: 'not-recorded',
      evidenceConfirmedAt: now.toISOString(),
    });
    expect(data.evidenceState).toBe('partial');
    expect(data.summary.attention).toBe(
      data.jobs.filter(j =>
        ['failed', 'overdue', 'warning', 'unknown', 'unavailable'].includes(j.health)
      ).length
    );
  });
});

describe('effective recurrence and cadence-specific digest evidence', () => {
  const { estimateNextRun } = require('../../services/backgroundJobTelemetry.service');
  test('uses real recurring dates, step expressions, timezone, and disabled controls', () => {
    const now = new Date('2026-07-17T12:06:00Z');
    const base = { enabled: true, timezone: 'Etc/UTC' };
    expect(estimateNextRun({ ...base, schedule: '*/15 * * * *' }, null, now)).toBe(
      '2026-07-17T12:15:00.000Z'
    );
    expect(estimateNextRun({ ...base, schedule: '0 8 * * 1' }, null, now)).toBe(
      '2026-07-20T08:00:00.000Z'
    );
    expect(
      estimateNextRun({ ...base, timezone: 'Europe/London', schedule: '0 8 * * 1' }, null, now)
    ).toBe('2026-07-20T07:00:00.000Z');
    expect(
      estimateNextRun({ ...base, enabled: false, schedule: '*/15 * * * *' }, null, now)
    ).toBeNull();
    expect(estimateNextRun({ ...base, schedule: 'nonsense' }, null, now)).toBeNull();
    const history = [
      {
        status: 'success',
        source: COLLECTION,
        startedAt: '2026-07-17T11:30:00Z',
        finishedAt: '2026-07-17T11:31:00Z',
      },
    ];
    expect(classifyHealth({ ...base, schedule: '*/15 * * * *' }, history, now)).toBe('overdue');
    const weekly = [{ status: 'success', source: COLLECTION, finishedAt: '2026-07-13T08:01:00Z' }];
    expect(classifyHealth({ ...base, schedule: '0 8 * * 1' }, weekly, now)).toBe('healthy');
    expect(
      classifyHealth({ ...base, schedule: '0 8 * * 1' }, weekly, new Date('2026-07-20T10:00:00Z'))
    ).toBe('overdue');
  });
  test('daily successful and weekly failed remain distinct including unlabelled historical failure', async () => {
    const original = process.env.COMMUNITY_DIGEST_ENABLED;
    process.env.COMMUNITY_DIGEST_ENABLED = 'true';
    try {
      const rows = [
        {
          jobKey: JOB_KEYS.COMMUNITY_DIGEST,
          id: 'daily',
          metrics: { cadence: 'daily' },
          status: 'success',
          finishedAt: '2026-07-17T08:02:00Z',
        },
        {
          jobKey: JOB_KEYS.COMMUNITY_DIGEST,
          id: 'weekly',
          metrics: { cadence: 'weekly' },
          status: 'failed',
          finishedAt: '2026-07-13T08:02:00Z',
        },
        {
          jobKey: JOB_KEYS.COMMUNITY_DIGEST,
          id: 'legacy',
          metrics: {},
          status: 'failed',
          finishedAt: '2026-07-16T08:02:00Z',
        },
      ];
      const db = {
        read: async () => ({}),
        findWithOptions: async (collection, filter, options) =>
          collection === COLLECTION
            ? rows
                .filter(row =>
                  Object.entries(filter).every(([key, expected]) => {
                    const value = key === 'metrics.cadence' ? row.metrics.cadence : row[key];
                    return expected?.$nin
                      ? !expected.$nin.includes(value)
                      : expected?.$in
                        ? expected.$in.includes(value)
                        : value === expected;
                  })
                )
                .slice(0, options.limit)
            : [],
      };
      const view = await getDashboardData({
        db,
        historyLimit: 1,
        now: new Date('2026-07-17T12:00:00Z'),
      });
      expect(view.jobs.find(job => job.cadence === 'daily')).toMatchObject({
        health: 'healthy',
        lastFailure: null,
        nextRun: '2026-07-18T08:00:00.000Z',
      });
      expect(view.jobs.find(job => job.cadence === 'weekly')).toMatchObject({
        health: 'failed',
        lastSuccess: null,
        nextRun: '2026-07-20T08:00:00.000Z',
      });
      expect(view.unattributedDigest).toEqual([
        expect.objectContaining({ id: 'legacy', status: 'failed' }),
      ]);
    } finally {
      if (original === undefined) {
        delete process.env.COMMUNITY_DIGEST_ENABLED;
      } else {
        process.env.COMMUNITY_DIGEST_ENABLED = original;
      }
    }
  });
});

test('legacy system-check summary keeps an older scheduled failure beyond a busy manual history', async () => {
  const rows = [
    ...Array.from({ length: 22 }, (_, i) => ({
      id: 'legacy-manual-' + i,
      triggeredBy: { id: 'fixture' },
      status: 'pass',
      startedAt: new Date(Date.parse('2026-07-17T11:00:00Z') - i * 1000).toISOString(),
    })),
    { id: 'legacy-last-pass', status: 'pass', startedAt: '2026-07-17T03:00:00Z' },
    { id: 'legacy-last-failure', status: 'fail', startedAt: '2026-07-16T03:00:00Z' },
  ];
  const db = {
    read: async () => ({}),
    findWithOptions: async (collection, filter, options) => {
      if (collection !== 'system_checks') return [];
      return rows
        .filter(
          row =>
            (!filter.$or || !row.triggeredBy) &&
            (!filter.status ||
              (filter.status.$ne ? row.status !== filter.status.$ne : filter.status === row.status))
        )
        .slice(0, options.limit);
    },
  };
  const data = await getDashboardData({
    db,
    historyLimit: 1,
    now: new Date('2026-07-17T12:00:00Z'),
  });
  const job = data.jobs.find(job => job.key === JOB_KEYS.SYSTEM_CHECKS);
  expect(job.lastFailure).toBe('2026-07-16T03:00:00.000Z');
  expect(job.lastSuccess).toBe('2026-07-17T03:00:00.000Z');
  expect(job.history).toHaveLength(1);
  expect(job.evidenceSource).toBe('system_checks');
});
