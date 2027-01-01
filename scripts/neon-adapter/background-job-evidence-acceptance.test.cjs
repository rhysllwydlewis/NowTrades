'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('read-only dashboard keeps the same scheduled evidence at limit 1 and 6', async () => {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.E2E_MODE, 'full');
  assert.equal(process.env.CI, 'true');
  assert.equal(process.env.NOWTRADES_LOCAL_ACCEPTANCE, 'true');
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/nowtrades_e2e');
  assert.equal(require('./config')().localAcceptance, true);
  const db = require('../../db-unified'),
    driver = require('../../db');
  const {
    getDashboardData,
    COLLECTION,
    JOB_KEYS,
  } = require('../../services/backgroundJobTelemetry.service');
  const now = new Date('2026-07-17T12:00:00Z');
  try {
    await db.initializeDatabase();
    assert.equal(db.getDatabaseType(), 'mongodb');
    const synthetic = [];
    for (let i = 0; i < 30; i++) {
      synthetic.push({
        id: `fixture-${i}`,
        jobKey: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
        status: 'success',
        trigger: 'manual',
        finishedAt: new Date(now.getTime() - i * 1000).toISOString(),
      });
    }
    synthetic.push(
      {
        id: 'fixture-fail',
        jobKey: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
        status: 'failed',
        trigger: 'scheduler',
        finishedAt: '2026-07-17T10:00:00Z',
      },
      {
        id: 'fixture-success',
        jobKey: JOB_KEYS.REVIEW_REQUEST_MAINTENANCE,
        status: 'success',
        trigger: 'scheduler',
        finishedAt: '2026-07-17T09:00:00Z',
      }
    );
    synthetic.push(
      {
        id: 'digest-daily',
        jobKey: JOB_KEYS.COMMUNITY_DIGEST,
        status: 'success',
        trigger: 'scheduler',
        metrics: { cadence: 'daily' },
        finishedAt: '2026-07-17T08:02:00Z',
      },
      {
        id: 'digest-weekly',
        jobKey: JOB_KEYS.COMMUNITY_DIGEST,
        status: 'failed',
        trigger: 'scheduler',
        metrics: { cadence: 'weekly' },
        finishedAt: '2026-07-13T08:02:00Z',
      },
      {
        id: 'digest-unlabelled',
        jobKey: JOB_KEYS.COMMUNITY_DIGEST,
        status: 'failed',
        trigger: 'scheduler',
        metrics: {},
        finishedAt: '2026-07-16T08:02:00Z',
      }
    );
    synthetic.push(
      {
        id: 'date-manual',
        jobKey: JOB_KEYS.DATE_MANAGEMENT,
        status: 'success',
        trigger: 'manual',
        finishedAt: '2026-07-17T11:59:01Z',
      },
      {
        id: 'checks-manual',
        jobKey: JOB_KEYS.SYSTEM_CHECKS,
        status: 'success',
        trigger: 'manual',
        finishedAt: '2026-07-17T11:55:00Z',
      }
    );
    assert.ok(await db.insertOne('audit_logs', {
      id: 'date-activity',
      action: 'AUTO_DATE_UPDATE',
      timestamp: '2026-07-17T11:59:30Z',
    }, { throwOnError: true }));
    assert.ok(await db.insertOne('system_checks', {
      id: 'checks-scheduled',
      status: 'fail',
      startedAt: '2026-07-17T03:00:00Z',
    }, { throwOnError: true }));
    process.env.COMMUNITY_DIGEST_ENABLED = 'true';
    process.env.SYSTEM_CHECKS_ENABLED = 'true';
    for (const row of synthetic) {
      assert.ok(await db.insertOne(COLLECTION, row, { throwOnError: true }));
    }
    for (const historyLimit of [1, 6]) {
      const data = await getDashboardData({ now, historyLimit });
      const job = data.jobs.find(j => j.key === JOB_KEYS.REVIEW_REQUEST_MAINTENANCE);
      assert.equal(job.lastFailure, '2026-07-17T10:00:00.000Z');
      assert.equal(job.lastSuccess, '2026-07-17T09:00:00.000Z');
      assert.equal(job.history.length, historyLimit);
      assert.equal(data.jobs.find(j => j.cadence === 'daily').health, 'healthy');
      assert.equal(data.jobs.find(j => j.cadence === 'weekly').health, 'failed');
      assert.equal(data.unattributedDigest[0].id, 'digest-unlabelled');
      const date = data.jobs.find(j => j.key === JOB_KEYS.DATE_MANAGEMENT);
      assert.equal(date.health, 'unknown');
      assert.equal(date.lastAttempt, null);
      assert.equal(date.lastSuccess, null);
      assert.equal(date.evidenceSource, COLLECTION);
      const checks = data.jobs.find(j => j.key === JOB_KEYS.SYSTEM_CHECKS);
      assert.equal(checks.health, 'failed');
      assert.equal(checks.lastFailure, '2026-07-17T03:00:00.000Z');
      assert.equal(checks.evidenceSource, 'system_checks');
    }
  } finally {
    await driver.close();
  }
});
