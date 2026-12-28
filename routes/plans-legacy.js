/**
 * Plans & Notes Routes (Legacy)
 * Plan management, notes, guest plans, and PDF export endpoints
 */

'use strict';

const express = require('express');
const { randomBytes } = require('node:crypto');
const logger = require('../utils/logger');
const router = express.Router();
// eslint-plugin-node 11.x (unmaintained, predates nested conditional exports
// maps) can't resolve pdfkit >=0.20's `exports["."].node.require` field and
// reports it as missing, even though Node itself resolves it correctly.
// eslint-disable-next-line node/no-missing-require
const PDFDocument = require('pdfkit');
const { writeLimiter } = require('../middleware/rateLimits');
const { stripHtml } = require('../utils/helpers');
const {
  safePublicSupplier,
  stripPublicSupplierPrivateFields,
} = require('../utils/supplierPublicProfile');
const { addPublicProfilePath } = require('../utils/publicSupplierProfilePath');
const {
  ownedProjects,
  withProjectCreationLock,
  isLegacyShortlistRow,
  legacyShortlistFilter,
} = require('../services/customerProjects');
const { isPublicSupplier } = require('../services/publicSupplierSeo.service');
const { getAccountRestriction } = require('../utils/accountRestriction');

// These will be injected by server.js during route mounting
let dbUnified = null;
let authRequired = null;
let csrfProtection = null;
let roleRequired = null;
let uid = null;

// Field limits — mirror routes/plans.js for consistency
const MAX_NOTES_LENGTH = 2000;
const MAX_PACKAGES_PER_PLAN = 20;
const MAX_GUESTS_PER_PLAN = 10000;

/**
 * Initialize dependencies from server.js
 * @param {Object} deps - Dependencies object
 */
function initializeDependencies(deps) {
  if (!deps) {
    throw new Error('Plans-legacy routes: dependencies object is required');
  }

  // Validate required dependencies
  const required = ['dbUnified', 'authRequired', 'csrfProtection', 'roleRequired', 'uid'];

  const missing = required.filter(key => deps[key] === undefined);
  if (missing.length > 0) {
    throw new Error(`Plans-legacy routes: missing required dependencies: ${missing.join(', ')}`);
  }

  dbUnified = deps.dbUnified;
  authRequired = deps.authRequired;
  csrfProtection = deps.csrfProtection;
  roleRequired = deps.roleRequired;
  uid = deps.uid;
}

/**
 * Deferred middleware wrappers
 * These are safe to reference in route definitions at require() time
 * because they defer the actual middleware call to request time,
 * when dependencies are guaranteed to be initialized.
 */
function applyAuthRequired(req, res, next) {
  if (!authRequired) {
    return res.status(503).json({ error: 'Auth service not initialized' });
  }
  return authRequired(req, res, next);
}

function applyRoleRequired(role) {
  return (req, res, next) => {
    if (!roleRequired) {
      return res.status(503).json({ error: 'Role service not initialized' });
    }
    return roleRequired(role)(req, res, next);
  };
}

function applyCsrfProtection(req, res, next) {
  if (!csrfProtection) {
    return res.status(503).json({ error: 'CSRF service not initialized' });
  }
  return csrfProtection(req, res, next);
}

function applyWriteLimiter(req, res, next) {
  return writeLimiter(req, res, next);
}

/**
 * Middleware: Verify plan ownership
 */
function planOwnerOnly(req, res, next) {
  if (!req.userId) {
    res.status(403).json({ error: 'Not logged in' });
    return;
  }
  next();
}

// ---------- Plan Routes ----------

// Deprecation middleware for legacy plan endpoints (Bug 3.4)
function deprecationWarning(req, res, next) {
  res.setHeader('Deprecation', 'true');
  res.setHeader('Sunset', 'Sat, 01 Jan 2027 00:00:00 GMT');
  res.setHeader('Link', '</api/v1/me/plans>; rel="successor-version"');
  next();
}

function bindLegacyAccount(req, res, next) {
  const expectedAccount = req.get('X-Project-Account');
  if (expectedAccount !== undefined && expectedAccount !== req.user.id) {
    return res
      .status(409)
      .json({ code: 'SESSION_CHANGED', error: 'Your signed-in account changed.' });
  }
  res.set('Cache-Control', 'private, no-store');
  return next();
}

async function visibleHistoricalSuppliers(suppliers) {
  const owners = [...new Set(suppliers.map(supplier => supplier.ownerUserId).filter(Boolean))];
  const users = owners.length
    ? await dbUnified.find('users', { id: { $in: owners } }, { throwOnError: true })
    : [];
  const validOwners = new Set(
    users.filter(user => !getAccountRestriction(user)).map(user => String(user.id))
  );
  return suppliers.filter(supplier => isPublicSupplier(supplier, validOwners));
}

router.get(
  '/plan',
  deprecationWarning,
  applyWriteLimiter,
  applyAuthRequired,
  bindLegacyAccount,
  async (req, res) => {
    try {
      if (req.user.role !== 'customer') {
        res.status(403).json({ error: 'Customers only' });
        return;
      }
      const historicalRows = await dbUnified.find(
        'plans',
        { userId: req.user.id },
        { throwOnError: true }
      );
      const ids = [
        ...new Set(historicalRows.filter(isLegacyShortlistRow).map(row => row.supplierId)),
      ];
      if (!ids.length) {
        res.json({ items: [] });
        return;
      }
      const suppliers = await dbUnified.find(
        'suppliers',
        { id: { $in: ids }, approved: true },
        { throwOnError: true }
      );
      const pkgs = await dbUnified.find(
        'packages',
        { supplierId: { $in: ids }, featured: true },
        { throwOnError: true }
      );
      const items = (await visibleHistoricalSuppliers(suppliers)).map(supplier =>
        addPublicProfilePath(
          safePublicSupplier(stripPublicSupplierPrivateFields(supplier), {
            featuredSupplier: pkgs.some(
              pkg => pkg.supplierId === supplier.id && pkg.featured === true
            ),
          })
        )
      );
      res.json({ items });
    } catch (error) {
      logger.error('Error reading plan:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

router.post(
  '/plan',
  deprecationWarning,
  applyWriteLimiter,
  applyAuthRequired,
  bindLegacyAccount,
  applyCsrfProtection,
  async (req, res) => {
    try {
      if (req.user.role !== 'customer') {
        res.status(403).json({ error: 'Customers only' });
        return;
      }
      const { supplierId } = req.body || {};
      if (typeof supplierId !== 'string' || !supplierId.trim()) {
        res.status(400).json({ error: 'Missing supplierId' });
        return;
      }
      const approvedSupplier = await dbUnified.findOne(
        'suppliers',
        {
          id: supplierId,
          approved: true,
        },
        { throwOnError: true }
      );
      if (!approvedSupplier || !(await visibleHistoricalSuppliers([approvedSupplier])).length) {
        res.status(404).json({ error: 'Supplier not found' });
        return;
      }
      const saved = await dbUnified.insertIfAbsent(
        'plans',
        legacyShortlistFilter(req.user.id, supplierId),
        {
          id: uid('pln'),
          userId: req.user.id,
          supplierId,
          createdAt: new Date().toISOString(),
        }
      );
      if (!saved?.document || !isLegacyShortlistRow(saved.document)) {
        throw new Error('Could not save legacy shortlist row');
      }
      res.json({ ok: true });
    } catch (error) {
      logger.error('Error saving plan:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

router.delete(
  '/plan/:supplierId',
  deprecationWarning,
  applyWriteLimiter,
  applyAuthRequired,
  bindLegacyAccount,
  applyCsrfProtection,
  async (req, res) => {
    try {
      if (req.user.role !== 'customer') {
        res.status(403).json({ error: 'Customers only' });
        return;
      }
      const removed = await dbUnified.deleteMany(
        'plans',
        legacyShortlistFilter(req.user.id, req.params.supplierId),
        { throwOnError: true }
      );
      res.json({ ok: true, removed });
    } catch (error) {
      logger.error('Error deleting plan:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// ---------- Notes Routes ----------

router.get('/notes', applyAuthRequired, async (req, res) => {
  try {
    if (req.user.role !== 'customer') {
      res.status(403).json({ error: 'Customers only' });
      return;
    }
    const savedNote = await dbUnified.findOne('notes', { userId: req.user.id });
    res.json({ text: savedNote?.text || '' });
  } catch (error) {
    logger.error('Error reading notes:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/notes', applyAuthRequired, applyCsrfProtection, async (req, res) => {
  try {
    if (req.user.role !== 'customer') {
      res.status(403).json({ error: 'Customers only' });
      return;
    }
    const noteText = stripHtml(String(req.body?.text || '').trim()).slice(0, MAX_NOTES_LENGTH);
    const now = new Date().toISOString();
    const saved = await dbUnified.upsertOne(
      'notes',
      { userId: req.user.id },
      { text: noteText, updatedAt: now },
      { id: uid('nte'), createdAt: now }
    );
    if (!saved) {
      throw new Error('Could not save notes');
    }
    res.json({ ok: true });
  } catch (error) {
    logger.error('Error saving notes:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// No shipped client calls these singleton endpoints. NowTrades supports
// multiple projects per owner; a singleton write cannot select one safely.
function retiredSingletonProject(_req, res) {
  return res.status(410).json({
    error: 'This project endpoint has been retired. Use /api/me/plans and select a project by ID.',
  });
}

router.post('/me/plan/save', deprecationWarning, retiredSingletonProject);
router.get('/me/plan', deprecationWarning, retiredSingletonProject);

// ---------- Guest Plan Creation ----------

/**
 * Create a guest plan (no authentication required)
 * POST /api/plans/guest
 * Returns: { ok: true, plan: {...}, token: 'secret-token' }
 */
router.post('/plans/guest', applyWriteLimiter, applyCsrfProtection, async (req, res) => {
  try {
    const { eventType, eventName, location, date, guests, budget, packages } = req.body || {};

    if (!eventType) {
      res.status(400).json({ error: 'Event type is required' });
      return;
    }

    // Generate a secure token for guest plan claiming
    const token = `gst_${randomBytes(32).toString('hex')}`;

    // Sanitize inputs — mirrors POST /api/me/plans sanitization
    const sanitizedGuests = guests
      ? Math.max(0, Math.min(MAX_GUESTS_PER_PLAN, parseInt(guests, 10) || 0))
      : null;
    let resolvedDate = date || null;
    if (resolvedDate) {
      const dateObj = new Date(resolvedDate);
      if (isNaN(dateObj.getTime())) {
        resolvedDate = null;
      }
    }
    const sanitizedPackages = Array.isArray(packages)
      ? packages
          .slice(0, MAX_PACKAGES_PER_PLAN)
          .map(p => String(p).trim())
          .filter(Boolean)
      : [];

    const newPlan = {
      id: uid('pln'),
      userId: null, // No user yet
      guestToken: token,
      eventType: stripHtml(String(eventType).trim()).slice(0, 100),
      eventName: eventName ? stripHtml(String(eventName).trim()).slice(0, 200) : '',
      location: location ? stripHtml(String(location).trim()).slice(0, 200) : '',
      date: resolvedDate,
      guests: sanitizedGuests,
      budget: budget ? stripHtml(String(budget).trim()).slice(0, 100) : '',
      packages: sanitizedPackages,
      isGuestPlan: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const newLegacyPlanInserted = await dbUnified.insertOne('plans', newPlan);
    if (!newLegacyPlanInserted) {
      logger.error('[PLANS-LEGACY] newPlan insertOne failed', { planId: newPlan.id });
      res.status(500).json({ error: 'Failed to create plan. Please try again.' });
      return;
    }

    res.json({
      ok: true,
      plan: newPlan,
      token, // Frontend stores this to claim later
    });
  } catch (error) {
    logger.error('Error creating guest plan:', error);
    res.status(500).json({ error: 'Failed to create guest plan' });
  }
});

// ---------- Claim Guest Plan ----------

/**
 * Claim a guest plan and attach to authenticated user
 * POST /api/me/plans/claim
 * Body: { token: 'guest-token' }
 */
router.post(
  '/me/plans/claim',
  applyAuthRequired,
  applyRoleRequired('customer'),
  applyCsrfProtection,
  async (req, res) => {
    try {
      const { token } = req.body || {};

      if (typeof token !== 'string' || !token.trim()) {
        res.status(400).json({ error: 'Guest plan token is required' });
        return;
      }

      const result = await withProjectCreationLock(dbUnified, async () => {
        const pending = { guestToken: token, isGuestPlan: true, userId: null };
        const guestPlan = await dbUnified.findOne('plans', pending, { throwOnError: true });
        if (!guestPlan) {
          return { status: 404, body: { error: 'Guest plan not found or already claimed' } };
        }
        const projects = await ownedProjects(dbUnified, req.user.id);
        if (projects.length) {
          return {
            status: 400,
            body: {
              error: 'You already have a plan. Guest plan cannot be claimed.',
              existingPlanId: projects[0].id,
            },
          };
        }
        const claimedAt = new Date().toISOString();
        const ownership = {
          userId: req.user.id,
          isGuestPlan: false,
          claimedAt,
          updatedAt: claimedAt,
        };
        const saved = await dbUnified.updateOne(
          'plans',
          { id: guestPlan.id, ...pending },
          { $set: ownership, $unset: { guestToken: '' } },
          { throwOnError: true }
        );
        if (!saved) {
          return { status: 404, body: { error: 'Project not found or already claimed' } };
        }
        const plan = { ...guestPlan, ...ownership };
        delete plan.guestToken;
        return { status: 200, body: { ok: true, plan, message: 'Project successfully claimed!' } };
      });
      res.status(result.status).json(result.body);
    } catch (error) {
      logger.error('Error claiming guest plan:', error);
      res.status(500).json({ error: 'Failed to claim guest plan' });
    }
  }
);

// ---------- PDF Export ----------

router.get('/plan/export/pdf', applyAuthRequired, planOwnerOnly, async (req, res) => {
  try {
    const savedPlan = await dbUnified.findOne('plans', { userId: req.userId });
    if (!savedPlan) {
      res.status(400).json({ error: 'No plan saved' });
      return;
    }

    // New projects store their fields on the record, whereas the retired planner
    // saved a nested document. Prepare either shape before starting the PDF stream.
    const legacy = savedPlan.plan;
    const summary = legacy
      ? legacy.summary || {}
      : {
          name: savedPlan.name,
          type: savedPlan.eventType,
          date: savedPlan.eventDate || savedPlan.date,
          location: savedPlan.location,
          budget: savedPlan.budget,
        };
    const summaryText = JSON.stringify(summary, null, 2);
    const scheduleText = JSON.stringify((legacy || savedPlan).timeline || [], null, 2);
    const notesText = String((legacy || savedPlan).notes || 'None');

    // Load only the suppliers referenced by the legacy planner; no new lookups
    // are needed to export a flat project record.
    const supplierIds = (legacy?.suppliers || []).map(supplier => supplier.id);
    const supplierDocs = supplierIds.length
      ? await Promise.all(supplierIds.map(id => dbUnified.findOne('suppliers', { id })))
      : [];
    const suppliers = supplierDocs.filter(Boolean);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename=event_plan.pdf');

    const doc = new PDFDocument({ margin: 50 });
    doc.pipe(res);

    doc.fontSize(22).text('NowTrades — Project Plan', { align: 'center' });
    doc.moveDown();
    doc.fontSize(14).text(`Generated: ${new Date().toLocaleString()}`);
    doc.moveDown();

    doc.fontSize(16).text('Project Summary', { underline: true });
    doc.fontSize(12).text(summaryText);
    doc.moveDown();

    doc.fontSize(16).text('Project Schedule', { underline: true });
    doc.fontSize(12).text(scheduleText);
    doc.moveDown();

    doc.fontSize(16).text('Tradespeople', { underline: true });
    suppliers.forEach(supplier => {
      doc.fontSize(14).text(supplier.name);
      doc.fontSize(12).text(supplier.category);
      doc.moveDown();
    });

    doc.fontSize(16).text('Notes', { underline: true });
    doc.fontSize(12).text(notesText);
    doc.moveDown();

    doc.end();
  } catch (error) {
    logger.error('Error generating PDF export:', error);
    // Only send error response if headers not already sent (PDF streaming may have started)
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

module.exports = router;
module.exports.initializeDependencies = initializeDependencies;
