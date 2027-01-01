'use strict';

const express = require('express');
const { authRequired, roleRequired } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter } = require('../middleware/rateLimits');
const reviewTasks = require('../services/contentReviewTask.service');
const scheduler = require('../services/contentReviewScheduler');
const { contentReviewRunReceipt } = require('../services/contentReviewRunReceipt');

const router = express.Router();
router.use(authRequired, roleRequired('admin'));

router.get('/', async (_req, res) => {
  try {
    const [tasks, settings] = await Promise.all([
      reviewTasks.listTasks({ requireCurrent: true }),
      reviewTasks.getSettings(),
    ]);
    return res.json({ ok: true, tasks, settings });
  } catch {
    return res.status(503).json({ ok: false, error: 'Review queue unavailable' });
  }
});

router.post('/run', writeLimiter, csrfProtection, async (_req, res) => {
  try {
    const result = await scheduler.run('manual');
    const receipt = contentReviewRunReceipt(result);
    return res.status(receipt.outcome === 'failed' ? 503 : 200).json(receipt);
  } catch {
    return res.status(503).json({ ok: false, outcome: 'failed', createdCount: null });
  }
});

router.put('/settings', writeLimiter, csrfProtection, async (req, res) => {
  try {
    const settings = await reviewTasks.updateSettings(req.body || {}, req.user);
    return res.json({ ok: true, settings });
  } catch {
    return res
      .status(503)
      .json({ ok: false, error: 'Review settings change could not be confirmed' });
  }
});

router.patch('/:id', writeLimiter, csrfProtection, async (req, res) => {
  try {
    const task = await reviewTasks.updateTask(req.params.id, req.body || {}, req.user);
    if (!task) {
      return res.status(404).json({ ok: false, error: 'Review task not found' });
    }
    return res.json({ ok: true, task });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error.message });
  }
});

module.exports = router;
