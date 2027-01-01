'use strict';

// Exercise real local filtering, ordering and limits over synthetic in-memory
// primary files; never read or modify the running application's collections.
jest.mock('../../db', () => ({
  isMongoAvailable: () => false,
  connect: jest.fn(),
}));
jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
const fs = require('node:fs');
const path = require('node:path');
const {
  COLLECTION,
  JOB_KEYS,
  getDashboardData,
} = require('../../services/backgroundJobTelemetry.service');
const db = require('../../db-unified');

test('local adapter retains older scheduled failure, success and unclassified digest despite later manual rows', async () => {
  const env = {};
  for (const name of [
    'DATABASE_URL',
    'NOWTRADES_PRIVATE_DEMO',
    'NOWTRADES_LOCAL_ACCEPTANCE',
    'NODE_ENV',
    'NOTIFICATION_CLEANUP_ENABLED',
    'COMMUNITY_DIGEST_ENABLED',
    'SYSTEM_CHECKS_ENABLED',
    'ACTION_PROMPTS_ENABLED',
    'ACTION_PROMPTS_CRON',
  ]) {
    env[name] = process.env[name];
    delete process.env[name];
  }
  process.env.NODE_ENV = 'test';
  process.env.NOTIFICATION_CLEANUP_ENABLED = 'true';
  process.env.COMMUNITY_DIGEST_ENABLED = 'true';
  process.env.SYSTEM_CHECKS_ENABLED = 'true';
  process.env.ACTION_PROMPTS_ENABLED = 'true';
  try {
    expect(await db.initializeDatabase()).toBe('local');
    const now = new Date('2026-07-17T12:00:00Z');
    const row = (id, jobKey, status, trigger, finishedAt, metrics = {}) => ({
      id,
      jobKey,
      status,
      trigger,
      startedAt: finishedAt,
      finishedAt,
      metrics,
    });
    const maintenance = JOB_KEYS.NOTIFICATION_CLEANUP;
    const digest = JOB_KEYS.COMMUNITY_DIGEST;
    const records = [
      ...Array.from({ length: 35 }, (_, index) =>
        row(
          'manual-' + index,
          maintenance,
          index % 2 ? 'failed' : 'success',
          index % 3 ? 'manual' : 'dry-run',
          new Date(now - index * 1000).toISOString()
        )
      ),
      row('scheduled-failed', maintenance, 'failed', 'scheduler', '2026-07-17T10:00:00.000Z'),
      row('scheduled-success', maintenance, 'success', 'scheduler', '2026-07-17T09:00:00.000Z'),
      row('daily', digest, 'success', 'scheduler', '2026-07-17T08:01:00.000Z', {
        cadence: 'daily',
      }),
      row('weekly', digest, 'failed', 'scheduler', '2026-07-13T08:00:00.000Z', {
        cadence: 'weekly',
      }),
      row('unclassified', digest, 'failed', 'scheduler', '2026-07-16T08:00:00.000Z'),
    ];
    records.push(
      row(
        'manual-system-check',
        JOB_KEYS.SYSTEM_CHECKS,
        'success',
        'manual',
        '2026-07-17T11:55:00.000Z'
      )
    );
    records.push(
      row(
        'prompt-tick',
        JOB_KEYS.ACTION_PROMPTS,
        'success',
        'scheduler',
        '2026-07-17T09:01:00.000Z'
      )
    );
    const legacy = [
      { id: 'legacy-failure', status: 'fail', startedAt: '2026-07-17T03:00:00.000Z' },
      { id: 'legacy-success', status: 'pass', startedAt: '2026-07-16T03:00:00.000Z' },
    ];
    const fileData = new Map([
      ['background_job_runs.json', JSON.stringify(records)],
      ['system_checks.json', JSON.stringify(legacy)],
      ['audit_logs.json', '[]'],
      ['settings.json', '{}'],
      ['reviewRequests.json', '[]'],
    ]);
    const read = jest.spyOn(fs, 'readFileSync').mockImplementation(name => {
      const basename = path.basename(String(name));
      if (!fileData.has(basename)) throw new Error('Unexpected fixture read: ' + basename);
      return fileData.get(basename);
    });
    const write = jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw new Error('Unexpected write');
    });
    for (const historyLimit of [1, 6]) {
      const report = await getDashboardData({ db, now, historyLimit });
      expect(report.jobs.find(j => j.key === maintenance)).toMatchObject({
        health: 'failed',
        lastAttempt: '2026-07-17T10:00:00.000Z',
        lastFailure: '2026-07-17T10:00:00.000Z',
        lastSuccess: '2026-07-17T09:00:00.000Z',
      });
      expect(report.jobs.find(j => j.cadence === 'daily').health).toBe('healthy');
      expect(report.jobs.find(j => j.cadence === 'weekly').health).toBe('failed');
      expect(report.jobs.find(j => j.key === JOB_KEYS.SYSTEM_CHECKS)).toMatchObject({
        health: 'failed',
        evidenceSource: 'system_checks',
        lastAttempt: '2026-07-17T03:00:00.000Z',
        lastSuccess: '2026-07-16T03:00:00.000Z',
        lastFailure: '2026-07-17T03:00:00.000Z',
      });
      expect(report.unattributedDigest.map(r => r.id)).toEqual(['unclassified']);
    }
    // A newer shared scheduled success changes health without erasing the prior
    // reliable failure. An unavailable legacy source with manual-only shared
    // evidence is unavailable, not a clean first-use status.
    records.push(
      row(
        'shared-system-success',
        JOB_KEYS.SYSTEM_CHECKS,
        'success',
        'scheduler',
        '2026-07-17T11:56:00.000Z'
      )
    );
    fileData.set('background_job_runs.json', JSON.stringify(records));
    const recovered = await getDashboardData({ db, now, historyLimit: 1 });
    expect(recovered.jobs.find(j => j.key === JOB_KEYS.SYSTEM_CHECKS)).toMatchObject({
      health: 'healthy',
      lastFailure: '2026-07-17T03:00:00.000Z',
      evidenceSource: COLLECTION,
    });
    records.pop();
    fileData.set('background_job_runs.json', JSON.stringify(records));
    fileData.delete('system_checks.json');
    const unavailable = await getDashboardData({ db, now, historyLimit: 1 });
    expect(unavailable.jobs.find(j => j.key === JOB_KEYS.SYSTEM_CHECKS).health).toBe('unavailable');
    // A healthy scheduled tick is not evidence that the schedule settings were
    // read correctly. Corrupt singleton payloads must not silently become the
    // default schedule; a real empty singleton remains a valid default.
    const prompt = report => report.jobs.find(j => j.key === JOB_KEYS.ACTION_PROMPTS);
    expect(prompt(await getDashboardData({ db, now, historyLimit: 1 }))).toMatchObject({
      health: 'healthy',
      nextRun: '2026-07-18T09:00:00.000Z',
    });
    for (const malformed of ['null', '[]', 'true', '"broken"']) {
      fileData.set('settings.json', malformed);
      const report = await getDashboardData({ db, now, historyLimit: 1 });
      expect(prompt(report)).toMatchObject({
        health: 'unavailable',
        evidenceState: 'unavailable',
        nextRun: null,
        schedule: null,
        scheduleSource: 'unavailable',
      });
    }
    // Explicit environment schedule is still confirmed independently of settings.
    process.env.ACTION_PROMPTS_CRON = '0 9 * * *';
    expect(prompt(await getDashboardData({ db, now, historyLimit: 1 }))).toMatchObject({
      health: 'healthy',
      scheduleSource: 'environment',
      nextRun: '2026-07-18T09:00:00.000Z',
    });
    delete process.env.ACTION_PROMPTS_CRON;
    fileData.set('settings.json', '{}');
    expect(prompt(await getDashboardData({ db, now, historyLimit: 1 })).health).toBe('healthy');
    expect(read.mock.calls.some(([name]) => String(name).endsWith('.bak'))).toBe(false);
    expect(write).not.toHaveBeenCalled();
  } finally {
    jest.restoreAllMocks();
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
