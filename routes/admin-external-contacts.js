/**
 * Admin External Contacts — API Routes
 * CRUD endpoints for admins to manage external contact submissions.
 * Mounted at: /api/v1/admin/external-contacts
 */
'use strict';

const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const { authRequired, roleRequired } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { notificationLimiter } = require('../middleware/rateLimits');
const dbUnified = require('../db-unified');
const { editEnquiry, exact, read } = require('../services/adminEnquiryState.service');
const logger = require('../utils/logger');

const VALID_STATUSES = new Set(['new', 'in_review', 'replied', 'archived']);
const MAX_NOTE = 2000;

function esc(val, max = 500) {
  if (typeof val !== 'string') {
    return '';
  }
  return val.trim().slice(0, max);
}

// Accept only non-negative decimal integers, not arrays or fractional offsets.
function pageInteger(raw, minimum) {
  if (!/^\d+$/.test(typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '')) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= minimum ? value : null;
}

// ── GET /api/v1/admin/external-contacts ──────────────────────────────────────
router.get('/', authRequired, roleRequired('admin'), notificationLimiter, async (req, res) => {
  try {
    const {
      source,
      status,
      search,
      limit: rawLimit = 50,
      skip: rawSkip = 0,
      sort: rawSort = 'createdAt:desc',
    } = req.query;

    const requestedLimit = pageInteger(rawLimit, 1);
    const skip = pageInteger(rawSkip, 0);
    if (requestedLimit === null || skip === null) {
      res.status(400).json({ ok: false, error: 'Invalid pagination values' });
      return;
    }
    const limit = Math.min(requestedLimit, 100);

    let all = await dbUnified.read('external_contacts', {
      throwOnError: true,
      requireCurrent: true,
    });
    if (!Array.isArray(all)) {
      throw new Error('Enquiries unavailable.');
    }

    // Filters
    if (source) {
      all = all.filter(c => c.source === source);
    }
    if (status) {
      all = all.filter(c => c.status === status);
    }
    if (search) {
      const s = search.toLowerCase();
      all = all.filter(
        c =>
          (c.name || '').toLowerCase().includes(s) ||
          (c.email || '').toLowerCase().includes(s) ||
          (c.subject || '').toLowerCase().includes(s) ||
          (c.message || '').toLowerCase().includes(s)
      );
    }

    // Sort — field validated against allowlist to prevent internal field exposure
    const SORT_FIELDS = new Set([
      'createdAt',
      'receivedAt',
      'updatedAt',
      'status',
      'source',
      'name',
      'email',
    ]);
    const [rawSortField, rawSortDir] = rawSort.split(':');
    const sortField = SORT_FIELDS.has(rawSortField) ? rawSortField : 'createdAt';
    const sortDir = rawSortDir === 'asc' ? 'asc' : 'desc';
    all.sort((a, b) => {
      const va = a[sortField] || '';
      const vb = b[sortField] || '';
      if (va < vb) {
        return sortDir === 'asc' ? -1 : 1;
      }
      if (va > vb) {
        return sortDir === 'asc' ? 1 : -1;
      }
      // Equal primary values must have the same order across successive reads.
      const idA = String(a.id ?? '');
      const idB = String(b.id ?? '');
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    });

    const total = all.length;
    const start = Math.min(skip, total);
    const items = all.slice(start, start + limit);

    // Summary counts
    const summary = {
      total,
      new: all.filter(c => c.status === 'new').length,
      in_review: all.filter(c => c.status === 'in_review').length,
      replied: all.filter(c => c.status === 'replied').length,
      archived: all.filter(c => c.status === 'archived').length,
      vexi: all.filter(c => c.source === 'vexi').length,
      chlo: all.filter(c => c.source === 'chlo').length,
    };

    res.json({ ok: true, items, total, summary });
  } catch (err) {
    logger.error('[admin-ext-contacts] list error:', err.message);
    res.status(500).json({ ok: false, error: 'Failed to list contacts', items: [] });
  }
});

// ── GET /api/v1/admin/external-contacts/:id ───────────────────────────────────
router.get('/:id', authRequired, roleRequired('admin'), notificationLimiter, async (req, res) => {
  try {
    let contact = await read('external_contacts', req.params.id);
    if (!contact) {
      return res.status(404).json({ ok: false, error: 'Not found' });
    }
    // Mark as read on first open
    if (!contact.readAt) {
      await dbUnified.updateOne(
        'external_contacts',
        { id: req.params.id, readAt: exact(contact.readAt) },
        { $set: { readAt: new Date().toISOString() } },
        { throwOnError: true, requireCurrent: true }
      );
      contact = await read('external_contacts', req.params.id);
      if (!contact) {
        return res.status(404).json({ ok: false, error: 'Not found' });
      }
      if (!contact.readAt) {
        return res.status(500).json({ ok: false, error: 'Could not confirm read receipt.' });
      }
    }
    res.json({ ok: true, contact });
  } catch (err) {
    logger.error('[admin-ext-contacts] get error:', err.message);
    res.status(500).json({ ok: false, error: 'Failed to load contact' });
  }
});

// ── PATCH /api/v1/admin/external-contacts/:id ─────────────────────────────────
router.patch('/:id', authRequired, roleRequired('admin'), csrfProtection, async (req, res) => {
  try {
    const { status, notes, expectedUpdatedAt } = req.body || {};
    const updates = {};
    if (status !== undefined) {
      if (!VALID_STATUSES.has(status)) {
        return res.status(400).json({ ok: false, error: 'Invalid status' });
      }
      updates.status = status;
    }
    if (notes !== undefined) {
      if (typeof notes !== 'string') {
        return res.status(400).json({ ok: false, error: 'Invalid notes' });
      }
      updates.adminNotes = esc(notes, 5000);
    }
    const result = await editEnquiry(
      'external_contacts',
      req.params.id,
      updates,
      expectedUpdatedAt
    );
    if (result.error) {
      return res.status(result.status).json({ ok: false, error: result.error });
    }
    return res.json({ ok: true, contact: result.row, changed: result.changed });
  } catch (err) {
    logger.error('[admin-ext-contacts] patch error:', err.message);
    res.status(500).json({ ok: false, error: 'Could not save enquiry changes.' });
  }
});

// ── POST /api/v1/admin/external-contacts/:id/notes ────────────────────────────
router.post('/:id/notes', authRequired, roleRequired('admin'), csrfProtection, async (req, res) => {
  try {
    const body = esc(req.body?.body || '', MAX_NOTE);
    if (!body) {
      return res.status(400).json({ ok: false, error: 'Note body is required' });
    }

    const note = {
      id: crypto.randomUUID(),
      authorUserId: req.user.id,
      body,
      createdAt: new Date().toISOString(),
    };

    // The request has one note ID; when a concurrent status/note update
    // changes the revision, retry against that newer revision, not a stale one.
    let contact = await read('external_contacts', req.params.id);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!contact) {
        return res.status(404).json({ ok: false, error: 'Not found' });
      }
      const previous = contact.updatedAt;
      const saved = await dbUnified.updateOne(
        'external_contacts',
        { id: req.params.id, updatedAt: exact(previous) },
        {
          $push: { notes: note },
          $set: {
            updatedAt: new Date(
              Math.max(Date.now(), (Date.parse(previous) || 0) + 1)
            ).toISOString(),
          },
        },
        { throwOnError: true, requireCurrent: true }
      );
      if (saved) {
        return res.status(201).json({ ok: true, note });
      }
      contact = await read('external_contacts', req.params.id);
      if (contact?.notes?.some(item => item.id === note.id)) {
        return res.status(201).json({ ok: true, note });
      }
      if (contact && contact.updatedAt === previous) {
        return res.status(500).json({ ok: false, error: 'Could not confirm saved note.' });
      }
    }
    return res
      .status(409)
      .json({ ok: false, error: 'Enquiry changed while saving the note. Please retry.' });
  } catch (err) {
    logger.error('[admin-ext-contacts] add-note error:', err.message);
    res.status(500).json({ ok: false, error: 'Could not save note.' });
  }
});

module.exports = router;
