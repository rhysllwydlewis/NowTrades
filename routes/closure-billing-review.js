'use strict';

const express = require('express');
const { authRequired } = require('../middleware/auth');
const { requireCurrentOwner } = require('../middleware/ownerAuthority');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter } = require('../middleware/rateLimits');
const closure = require('../services/accountClosureBilling');

const router = express.Router();
router.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.use(authRequired, requireCurrentOwner);

router.get('/', async (req, res) => {
  const offset = req.query.offset ?? '0';
  if (typeof offset !== 'string' || !/^(0|[1-9]\d{0,6})$/.test(offset)) {
    return res.status(400).json({ error: 'Invalid offset.' });
  }
  try {
    return res.json(await closure.runtime().list(Number(offset)));
  } catch {
    return res.status(503).json({ error: 'Billing review is unavailable.' });
  }
});

router.post('/:id/recheck', writeLimiter, csrfProtection, async (req, res) => {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(req.params.id)) {
    return res.status(404).json({ error: 'Case not found.' });
  }
  try {
    const result = await closure.runtime().recheck(req.params.id);
    return result ? res.json(result) : res.status(404).json({ error: 'Case not found.' });
  } catch {
    return res.status(503).json({ error: 'Billing review is unavailable.' });
  }
});

module.exports = router;
