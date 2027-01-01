'use strict';

const express = require('express');
const validator = require('validator');
const dbUnified = require('../db-unified');
const { authRequired, roleRequired } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const logger = require('../utils/logger');
const riskService = require('../services/partnerRegistrationRiskService');
const workbench = require('../utils/partnerAppealWorkbench');

const router = express.Router();
router.use(authRequired, roleRequired('admin'));

function limitValue(value, fallback = 100, max = 500) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(1, parsed)) : fallback;
}

const WORKBENCH_COLLECTIONS = {
  appeals: 'partner_abuse_appeals',
  events: 'partner_abuse_events',
  overrides: 'partner_abuse_overrides',
};
const WORKBENCH_READ = { throwOnError: true, requireCurrent: true };

router.get('/workbench', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const kind = req.query.kind || 'appeals';
    if (typeof kind !== 'string' || !Object.hasOwn(WORKBENCH_COLLECTIONS, kind)) {
      return res.status(400).json({ error: 'Unknown review queue.' });
    }
    const status = req.query.status;
    if (kind === 'appeals' && status && !workbench.APPEAL_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Unknown appeal status.' });
    }
    const rows = await dbUnified.read(WORKBENCH_COLLECTIONS[kind], WORKBENCH_READ);
    const matching =
      kind === 'appeals' && status ? rows.filter(row => row.status === status) : rows;
    const result = workbench.pageRows(workbench.ordered(matching), req.query.page);
    return res.json({ ...result, items: result.items.map(row => workbench.summary(kind, row)) });
  } catch {
    return res.status(503).json({ error: 'Review queue unavailable.' });
  }
});

async function workbenchAppeal(id) {
  return dbUnified.findOne('partner_abuse_appeals', { id }, WORKBENCH_READ);
}

router.get('/workbench/appeals/:id', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const row = await workbenchAppeal(req.params.id);
    if (!row) {
      return res.status(404).json({ error: 'Appeal not found.' });
    }
    const related =
      typeof row.emailIdentityHash === 'string' && row.emailIdentityHash
        ? await dbUnified.find(
            'partner_abuse_events',
            { canonicalEmailHash: row.emailIdentityHash },
            WORKBENCH_READ
          )
        : [];
    return res.json({
      appeal: workbench.appealDetail(row),
      relatedEvents: workbench
        .ordered(related)
        .slice(0, 20)
        .map(item => workbench.summary('events', item)),
      relatedEventCount: related.length,
    });
  } catch {
    return res.status(503).json({ error: 'Appeal evidence unavailable.' });
  }
});

router.patch('/workbench/appeals/:id', csrfProtection, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const { status, internalNote, expectedStatus, expectedUpdatedAt } = req.body || {};
    const note = typeof internalNote === 'string' ? internalNote.trim() : '';
    if (
      !workbench.APPEAL_STATUSES.has(status) ||
      !workbench.APPEAL_STATUSES.has(expectedStatus) ||
      !Object.hasOwn(req.body || {}, 'expectedUpdatedAt') ||
      note.length < 20 ||
      note.length > 1000
    ) {
      return res
        .status(400)
        .json({ error: 'A reviewed status and review note of 20–1000 characters are required.' });
    }
    const row = await workbenchAppeal(req.params.id);
    if (!row) {
      return res.status(404).json({ error: 'Appeal not found.' });
    }
    if (row.status !== expectedStatus || (row.updatedAt ?? null) !== expectedUpdatedAt) {
      return res
        .status(409)
        .json({ error: 'Appeal changed. Reopen the current case before deciding.' });
    }
    const previous = Date.parse(row.updatedAt);
    const updatedAt = new Date(
      Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)
    ).toISOString();
    const changes = {
      status,
      internalNote: note,
      reviewedBy: req.user.id,
      reviewedAt: updatedAt,
      updatedAt,
    };
    const saved = await dbUnified.updateOne(
      'partner_abuse_appeals',
      {
        id: row.id,
        status: expectedStatus,
        updatedAt: Object.hasOwn(row, 'updatedAt') ? row.updatedAt : { $exists: false },
      },
      { $set: changes },
      WORKBENCH_READ
    );
    if (!saved) {
      return res.status(409).json({ error: 'Appeal changed or the review was not saved.' });
    }
    const current = await workbenchAppeal(row.id);
    if (!current || !Object.entries(changes).every(([key, value]) => current[key] === value)) {
      return res.status(503).json({ error: 'Review receipt unavailable.' });
    }
    return res.json({ ok: true, appeal: workbench.appealDetail(current) });
  } catch {
    return res.status(503).json({ error: 'Review could not be confirmed.' });
  }
});

router.get('/events', async (req, res) => {
  try {
    const limit = limitValue(req.query.limit);
    const outcome = String(req.query.outcome || '').trim();
    const riskLevel = String(req.query.riskLevel || '').trim();
    let events = (await dbUnified.read('partner_abuse_events')) || [];
    if (outcome) events = events.filter(event => event.outcome === outcome);
    if (riskLevel) events = events.filter(event => event.riskLevel === riskLevel);
    events.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return res.json({ items: events.slice(0, limit), total: events.length });
  } catch (error) {
    logger.error('[ADMIN-PARTNER-ABUSE] Failed to list events', { error: error.message });
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/appeals', async (req, res) => {
  try {
    const limit = limitValue(req.query.limit);
    const status = String(req.query.status || '').trim();
    let appeals = (await dbUnified.read('partner_abuse_appeals')) || [];
    if (status) appeals = appeals.filter(appeal => appeal.status === status);
    appeals.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return res.json({ items: appeals.slice(0, limit), total: appeals.length });
  } catch (error) {
    logger.error('[ADMIN-PARTNER-ABUSE] Failed to list appeals', { error: error.message });
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/appeals/:id', csrfProtection, async (req, res) => {
  try {
    const allowed = new Set(['open', 'accepted', 'rejected', 'resolved']);
    const status = String(req.body?.status || '').trim();
    const note = String(req.body?.internalNote || '').trim();
    if (!allowed.has(status)) return res.status(400).json({ error: 'Invalid appeal status.' });
    if (status !== 'open' && note.length < 20) {
      return res
        .status(400)
        .json({ error: 'A resolution note of at least 20 characters is required.' });
    }
    const now = new Date().toISOString();
    const updated = await dbUnified.updateOne(
      'partner_abuse_appeals',
      { id: req.params.id },
      {
        $set: {
          status,
          internalNote: note || null,
          reviewedBy: req.user.id,
          reviewedAt: status === 'open' ? null : now,
          updatedAt: now,
        },
      }
    );
    if (!updated) return res.status(404).json({ error: 'Appeal not found.' });
    return res.json({ ok: true });
  } catch (error) {
    logger.error('[ADMIN-PARTNER-ABUSE] Failed to update appeal', { error: error.message });
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/overrides', async (_req, res) => {
  try {
    const overrides = (await dbUnified.read('partner_abuse_overrides')) || [];
    overrides.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return res.json({ items: overrides.slice(0, 200), total: overrides.length });
  } catch (error) {
    logger.error('[ADMIN-PARTNER-ABUSE] Failed to list overrides', { error: error.message });
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/overrides', csrfProtection, async (req, res) => {
  try {
    const email = String(req.body?.email || '')
      .trim()
      .toLowerCase();
    const reason = String(req.body?.reason || '').trim();
    if (!validator.isEmail(email)) return res.status(400).json({ error: 'Valid email required.' });
    if (reason.length < 20) {
      return res.status(400).json({ error: 'Override reason must be at least 20 characters.' });
    }
    const override = await riskService.createRegistrationOverride({
      email,
      reason,
      adminUserId: req.user.id,
      expiresInDays: req.body?.expiresInDays,
    });
    return res.status(201).json({ ok: true, override });
  } catch (error) {
    logger.error('[ADMIN-PARTNER-ABUSE] Failed to create override', { error: error.message });
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/overrides/:id/revoke', csrfProtection, async (req, res) => {
  try {
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 20) {
      return res.status(400).json({ error: 'Revocation reason must be at least 20 characters.' });
    }
    const updated = await dbUnified.updateOne(
      'partner_abuse_overrides',
      { id: req.params.id },
      {
        $set: {
          revokedAt: new Date().toISOString(),
          revokedBy: req.user.id,
          revokeReason: reason.slice(0, 1000),
        },
      }
    );
    if (!updated) return res.status(404).json({ error: 'Override not found.' });
    return res.json({ ok: true });
  } catch (error) {
    logger.error('[ADMIN-PARTNER-ABUSE] Failed to revoke override', { error: error.message });
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/config', (_req, res) => {
  const config = riskService.getConfig();
  return res.json({
    mode: config.mode,
    retentionDays: config.retentionDays,
    appealRetentionDays: config.appealRetentionDays,
    reviewScore: config.reviewScore,
    blockScore: config.blockScore,
    ipWindowHours: config.ipWindowHours,
    ipRegistrationMax: config.ipRegistrationMax,
    subnetRegistrationMax: config.subnetRegistrationMax,
    browserRegistrationMax: config.browserRegistrationMax,
    deviceNetworkRegistrationMax: config.deviceNetworkRegistrationMax,
    referralRegistrationMax: config.referralRegistrationMax,
    domainRegistrationMax: config.domainRegistrationMax,
    reputationProviderConfigured: Boolean(process.env.PARTNER_ABUSE_IP_REPUTATION_URL),
  });
});

module.exports = router;
