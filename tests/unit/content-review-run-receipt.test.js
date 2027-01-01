'use strict';
const express = require('express');
const request = require('supertest');
jest.mock('../../middleware/auth', () => ({
  authRequired: (_req, _res, next) => next(),
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../services/contentReviewTask.service', () => ({
  listTasks: jest.fn(),
  getSettings: jest.fn(),
  updateSettings: jest.fn(),
}));
jest.mock('../../services/contentReviewScheduler', () => ({ run: jest.fn() }));
const scheduler = require('../../services/contentReviewScheduler');
const tasks = require('../../services/contentReviewTask.service');
const router = require('../../routes/admin-content-reviews');
const app = express();
app.use(express.json());
app.use('/api/admin/content-reviews', router);

describe('manual review result route with a synthetic scheduler double', () => {
  test.each([
    [
      { created: [], error: 'fixture unavailable' },
      503,
      { ok: false, outcome: 'failed', createdCount: null },
    ],
    [{ created: [], skipped: true }, 200, { ok: true, outcome: 'skipped', createdCount: 0 }],
    [
      { created: [], skipped: false, productChanges: { skipped: false, task: null } },
      200,
      { ok: true, outcome: 'no_new_tasks', createdCount: 0, deploymentSkipped: false },
    ],
    [
      {
        created: [{ id: 'monthly' }],
        skipped: false,
        productChanges: { skipped: false, task: { created: true, task: { id: 'deployment' } } },
      },
      200,
      { ok: true, outcome: 'created', createdCount: 2, deploymentSkipped: false },
    ],
    [
      {
        created: [{ id: 'monthly' }],
        skipped: false,
        productChanges: { error: 'fixture unavailable' },
      },
      200,
      { ok: false, outcome: 'partial', createdCount: 1 },
    ],
    [
      { created: [], skipped: false, productChanges: { skipped: true } },
      200,
      { ok: true, outcome: 'no_new_tasks', createdCount: 0, deploymentSkipped: true },
    ],
    [{ created: true }, 503, { ok: false, outcome: 'failed', createdCount: null }],
  ])('projects only an attributable result %#', async (result, status, receipt) => {
    scheduler.run.mockResolvedValueOnce(result);
    const response = await request(app).post('/api/admin/content-reviews/run').expect(status);
    expect(response.body).toEqual(receipt);
  });
  it('does not convert a rejected scheduler response into success', async () => {
    scheduler.run.mockRejectedValueOnce(new Error('fixture unavailable'));
    const response = await request(app).post('/api/admin/content-reviews/run').expect(503);
    expect(response.body).toEqual({ ok: false, outcome: 'failed', createdCount: null });
  });
});

describe('current review settings receipts from synthetic repository doubles', () => {
  test('settings read failure cannot be projected as an enabled or disabled digest', async () => {
    tasks.listTasks.mockResolvedValueOnce([]);
    tasks.getSettings.mockRejectedValueOnce(new Error('Unavailable'));
    expect((await request(app).get('/api/admin/content-reviews').expect(503)).body).toEqual({
      ok: false,
      error: 'Review queue unavailable',
    });
  });
  test('settings write failure is not acknowledged as a saved preference', async () => {
    tasks.updateSettings.mockRejectedValueOnce(new Error('Write unavailable'));
    expect(
      (
        await request(app)
          .put('/api/admin/content-reviews/settings')
          .send({ emailDigestEnabled: true })
          .expect(503)
      ).body.ok
    ).toBe(false);
  });
});
