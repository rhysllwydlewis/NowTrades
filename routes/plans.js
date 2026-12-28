/**
 * Plans Routes
 * Handles user wedding/event plans (timeline, budgets, checklists)
 */

'use strict';

const express = require('express');
const { createHash, randomUUID } = require('node:crypto');
const logger = require('../utils/logger');
const { authRequired, requireVerifiedUser } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter } = require('../middleware/rateLimits');
const dbUnified = require('../db-unified');
const { uid } = require('../store');
const { stripHtml } = require('../utils/helpers');
const {
  ownedProjects,
  ownedProject,
  withProjectCreationLock,
} = require('../services/customerProjects');

const router = express.Router();

const MAX_BUDGET_ITEMS = 500;
// Maximum plans allowed per user (free tier)
const MAX_PLANS_PER_USER = 3;
// Maximum packages per plan
const MAX_PACKAGES_PER_PLAN = 20;
// Maximum guests per event (sanity cap)
const MAX_GUESTS_PER_PLAN = 10000;
const MAX_BUDGET_AMOUNT = 1000000000;
const MAX_TIMELINE_ROWS = 500;
const CREATE_RETRY_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// New browser clients bind a submission to the account that populated the
// form; a sign-out/sign-in in a different tab must not write as another user.
function assertProjectAccount(req, res, next) {
  const claimed = req.get('X-Project-Account');
  if (claimed !== undefined && claimed !== req.user.id) {
    return res.status(409).json({
      code: 'SESSION_CHANGED',
      error: 'The signed-in account changed. Reopen your project before saving.',
    });
  }
  return next();
}

function publicProject(plan) {
  const result = { ...plan };
  delete result.creationRetryKey;
  delete result.creationFingerprint;
  return result;
}

/** A budget amount in pounds: finite, never negative, capped, rounded to pence. */
const budgetAmount = value => {
  const amount = parseFloat(value);
  if (!Number.isFinite(amount) || amount <= 0) {
    return 0;
  }
  return Math.round(Math.min(amount, MAX_BUDGET_AMOUNT) * 100) / 100;
};

const projectName = value =>
  typeof value === 'string' ? stripHtml(value.trim()).trim().slice(0, 200) : '';

// Null/empty is an explicit clear; undefined is the invalid-result sentinel.
function parseProjectDate(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const date = value.trim();
  if (!date) {
    return null;
  }
  if (Number.isNaN(Date.parse(date))) {
    return undefined;
  }

  // Date.parse normalises some impossible calendar dates (e.g. 31 February).
  // Check the calendar part separately without changing stored date/time formats.
  const isoDay = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(date)?.[1];
  if (isoDay && new Date(`${isoDay}T00:00:00Z`).toISOString().slice(0, 10) !== isoDay) {
    return undefined;
  }
  return date;
}

const validTimelineRows = value =>
  Array.isArray(value) &&
  value.every(item => item && typeof item === 'object' && !Array.isArray(item));

const objectRows = value =>
  Array.isArray(value)
    ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item))
    : [];

const budgetTotal = (items, field) =>
  items.reduce((pence, item) => pence + Math.round(budgetAmount(item[field]) * 100), 0) / 100;

/**
 * GET /api/me/plans
 * Get all plans for the current user
 */
router.get('/', authRequired, async (req, res) => {
  try {
    const userId = req.user.id;
    const userPlans = await ownedProjects(dbUnified, userId);

    res.json({
      ok: true,
      plans: userPlans.map(publicProject),
      count: userPlans.length,
      // So a page can say so before someone fills in the plan wizard and is refused at the end.
      limit: MAX_PLANS_PER_USER,
    });
  } catch (error) {
    logger.error('Error fetching plans:', error);
    res.status(500).json({
      error: 'Failed to fetch plans',
      details: process.env.NODE_ENV !== 'production' ? error.message : undefined,
    });
  }
});

/**
 * GET /api/me/plans/:id
 * Get a specific plan by ID
 */
router.get('/:id', authRequired, async (req, res) => {
  try {
    const userId = req.user.id;
    const { id } = req.params;
    const plan = await ownedProject(dbUnified, userId, id);

    if (!plan) {
      return res.status(404).json({ error: 'Plan not found' });
    }

    return res.json({ plan: publicProject(plan) });
  } catch (error) {
    logger.error('Error fetching plan:', error);
    return res.status(500).json({
      error: 'Failed to fetch plan',
      details: process.env.NODE_ENV !== 'production' ? error.message : undefined,
    });
  }
});

/**
 * POST /api/me/plans
 * Create a new plan
 * Body: { name, eventType, eventDate, location, guests, budget, notes, packages, timeline, checklist }
 */

router.post(
  '/',
  authRequired,
  requireVerifiedUser,
  assertProjectAccount,
  csrfProtection,
  writeLimiter,
  async (req, res) => {
    try {
      const userId = req.user.id;
      const {
        name,
        eventName,
        eventType,
        eventDate,
        date,
        location,
        guests,
        budget,
        notes,
        packages,
        timeline,
        checklist,
        requestId,
      } = req.body;

      if (
        requestId !== undefined &&
        (typeof requestId !== 'string' || !CREATE_RETRY_KEY.test(requestId))
      ) {
        return res.status(400).json({ error: 'Invalid project retry key' });
      }

      if (
        timeline !== undefined &&
        (!validTimelineRows(timeline) || timeline.length > MAX_TIMELINE_ROWS)
      ) {
        return res
          .status(400)
          .json({ error: `Timeline must contain at most ${MAX_TIMELINE_ROWS} activities` });
      }

      // Backward compatibility: older clients submit eventType without name,
      // while newer clients submit a human-friendly plan name.
      const resolvedType = projectName(eventType);
      const resolvedName =
        projectName(name) ||
        projectName(eventName) ||
        (resolvedType && projectName(`${resolvedType} Plan`));

      if (!resolvedName) {
        return res.status(400).json({ error: 'Plan name or event type is required' });
      }

      // Input sanitization (Bug 3.2)
      const sanitizedGuests = guests
        ? Math.max(0, Math.min(MAX_GUESTS_PER_PLAN, parseInt(guests, 10) || 0))
        : null;
      const sanitizedBudget = budget ? stripHtml(String(budget).trim()).slice(0, 100) : null;
      const sanitizedNotes = notes ? stripHtml(String(notes).trim()).slice(0, 2000) : null;
      const sanitizedPackages = Array.isArray(packages)
        ? packages
            .slice(0, MAX_PACKAGES_PER_PLAN)
            .map(p => String(p).trim())
            .filter(Boolean)
        : [];

      const resolvedDate = parseProjectDate(eventDate === undefined ? date : eventDate);
      if (resolvedDate === undefined) {
        return res.status(400).json({ error: 'Enter a valid project date' });
      }

      const now = new Date().toISOString();
      const newPlan = {
        id: uid('plan'),
        userId,
        name: resolvedName,
        eventName: eventName ? stripHtml(String(eventName).trim()).slice(0, 200) : null,
        eventType: resolvedType ? resolvedType.slice(0, 100) : null,
        eventDate: resolvedDate,
        date: resolvedDate, // legacy field support
        location: location ? stripHtml(String(location).trim()).slice(0, 200) : null,
        guests: sanitizedGuests,
        budget: sanitizedBudget,
        notes: sanitizedNotes,
        packages: sanitizedPackages,
        timeline: Array.isArray(timeline) ? timeline : [],
        checklist: Array.isArray(checklist) ? checklist : [],
        createdAt: now,
        updatedAt: now,
      };

      if (requestId !== undefined) {
        // Ignore server-generated identity and timestamps in the retry comparison.
        const draft = { ...newPlan, id: null, createdAt: null, updatedAt: null };
        newPlan.creationRetryKey = hash([userId, requestId.toLowerCase()]);
        newPlan.creationFingerprint = hash(draft);
      }
      const outcome = await withProjectCreationLock(dbUnified, async () => {
        const projects = await ownedProjects(dbUnified, userId);
        const existing =
          newPlan.creationRetryKey &&
          projects.find(project => project.creationRetryKey === newPlan.creationRetryKey);
        if (existing) {
          return existing.creationFingerprint === newPlan.creationFingerprint
            ? { status: 'saved', plan: existing, replayed: true }
            : { status: 'conflict' };
        }
        if (projects.length >= MAX_PLANS_PER_USER) {
          return { status: 'limit' };
        }
        const inserted = await dbUnified.insertOne('plans', newPlan, { throwOnError: true });
        if (!inserted) {
          throw Error('Project was not saved');
        }
        return { status: 'saved', plan: newPlan };
      });
      if (outcome.status === 'conflict') {
        return res.status(409).json({
          code: 'IDEMPOTENCY_CONFLICT',
          error: 'This retry key was already used for different project details.',
        });
      }
      if (outcome.status === 'limit') {
        return res.status(403).json({
          error: 'Plan limit reached',
          message: `You have reached the maximum of ${MAX_PLANS_PER_USER} plans. Please delete an existing plan to create a new one.`,
        });
      }

      // Return both modern and legacy success flags for compatibility.
      return res.status(200).json({
        ok: true,
        success: true,
        plan: publicProject(outcome.plan),
        ...(outcome.replayed ? { replayed: true } : {}),
      });
    } catch (error) {
      logger.error('Error creating plan:', error);
      return res.status(500).json({
        error: 'Failed to create plan',
        details: process.env.NODE_ENV !== 'production' ? error.message : undefined,
      });
    }
  }
);

/**
 * PATCH /api/me/plans/:id
 * Update an existing plan
 * Body: { name?, eventType?, eventDate?, location?, guests?, budget?, timeline?, checklist? }
 */
router.patch(
  '/:id',
  authRequired,
  requireVerifiedUser,
  assertProjectAccount,
  csrfProtection,
  writeLimiter,
  async (req, res) => {
    try {
      const userId = req.user.id;
      const { id } = req.params;
      const plan = await ownedProject(dbUnified, userId, id);

      if (!plan) {
        return res.status(404).json({ error: 'Plan not found' });
      }

      const {
        name,
        eventType,
        eventDate,
        location,
        guests,
        budget,
        notes,
        timeline,
        checklist,
        timelineBaseVersion,
      } = req.body;
      const planUpdates = {};
      const checkTimelineVersion = timeline !== undefined;
      const suppliedTimelineVersion = timelineBaseVersion !== undefined;
      const savedTimelineVersion = plan.timelineVersion || '';
      const timelineConflict = current =>
        res.status(409).json({
          code: 'SCHEDULE_CHANGED',
          error: 'This schedule was changed elsewhere. Reload before saving.',
          timelineVersion: current.timelineVersion || '',
        });
      if (
        suppliedTimelineVersion &&
        (!checkTimelineVersion || typeof timelineBaseVersion !== 'string')
      ) {
        return res
          .status(400)
          .json({ error: 'A valid timeline version is required for a schedule change' });
      }
      if (checkTimelineVersion) {
        // An old client may write a genuinely unversioned schedule once.
        // Once a version exists, all changes must present it. The actual
        // update still compares the persisted version, even on that first edit.
        if ((suppliedTimelineVersion ? timelineBaseVersion : '') !== savedTimelineVersion) {
          return timelineConflict(plan);
        }
      }

      // Update fields if provided — mirror POST sanitization rules
      if (name !== undefined) {
        planUpdates.name = projectName(name);
        if (!planUpdates.name) {
          return res.status(400).json({ error: 'Plan name is required' });
        }
      }
      if (eventType !== undefined) {
        planUpdates.eventType = eventType
          ? stripHtml(String(eventType).trim()).slice(0, 100)
          : null;
      }
      if (eventDate !== undefined) {
        const resolvedDate = parseProjectDate(eventDate);
        if (resolvedDate === undefined) {
          return res.status(400).json({ error: 'Enter a valid project date' });
        }
        planUpdates.eventDate = resolvedDate;
        // Plans made before `eventDate` existed (and every plan created here) also carry the date in
        // `date`, and readers take `eventDate || date`. Left behind, an old `date` brings a cleared
        // or changed date back, so the two always move together.
        planUpdates.date = planUpdates.eventDate;
      }
      if (location !== undefined) {
        planUpdates.location = location ? stripHtml(String(location).trim()).slice(0, 200) : null;
      }
      if (guests !== undefined) {
        planUpdates.guests = guests
          ? Math.max(0, Math.min(MAX_GUESTS_PER_PLAN, parseInt(guests, 10) || 0))
          : null;
      }
      if (budget !== undefined) {
        planUpdates.budget = budget ? stripHtml(String(budget).trim()).slice(0, 100) : null;
      }
      if (notes !== undefined) {
        planUpdates.notes = notes ? stripHtml(String(notes).trim()).slice(0, 2000) : null;
      }
      if (timeline !== undefined) {
        if (!Array.isArray(timeline)) {
          return res.status(400).json({ error: 'timeline must be an array' });
        }
        const oldCount = Array.isArray(plan.timeline) ? plan.timeline.length : 0;
        if (
          !validTimelineRows(timeline) ||
          (timeline.length > MAX_TIMELINE_ROWS && timeline.length > oldCount)
        ) {
          return res
            .status(400)
            .json({ error: 'Timeline contains invalid activities or is too large' });
        }
        planUpdates.timeline = timeline;
        planUpdates.timelineVersion = randomUUID();
      }
      if (checklist !== undefined) {
        if (!Array.isArray(checklist)) {
          return res.status(400).json({ error: 'checklist must be an array' });
        }
        planUpdates.checklist = checklist;
      }

      planUpdates.updatedAt = new Date().toISOString();
      const timelineFilter = savedTimelineVersion
        ? { timelineVersion: savedTimelineVersion }
        : { timelineVersion: { $in: [null, '', undefined] } };
      const saved = await dbUnified.updateOne(
        'plans',
        checkTimelineVersion ? { id, userId, ...timelineFilter } : { id, userId },
        { $set: planUpdates }
      );
      if (!saved) {
        if (checkTimelineVersion) {
          const current = await ownedProject(dbUnified, userId, id);
          if (!current) {
            return res.status(404).json({ error: 'Plan not found' });
          }
          if ((current.timelineVersion || '') !== savedTimelineVersion) {
            return timelineConflict(current);
          }
        }
        throw new Error('Project update was not persisted');
      }

      return res.json({
        success: true,
        plan: publicProject({ ...plan, ...planUpdates }),
      });
    } catch (error) {
      logger.error('Error updating plan:', error);
      return res.status(500).json({
        error: 'Failed to update plan',
        details: process.env.NODE_ENV !== 'production' ? error.message : undefined,
      });
    }
  }
);

/**
 * DELETE /api/me/plans/:id
 * Delete a plan
 */
router.delete(
  '/:id',
  authRequired,
  requireVerifiedUser,
  assertProjectAccount,
  csrfProtection,
  writeLimiter,
  async (req, res) => {
    try {
      const userId = req.user.id;
      const { id } = req.params;
      const plan = await ownedProject(dbUnified, userId, id);

      if (!plan) {
        res.status(404).json({ error: 'Plan not found' });
        return;
      }

      const removed = await dbUnified.deleteOne('plans', { id, userId }, { throwOnError: true });
      if (!removed) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      res.json({
        success: true,
        message: 'Plan deleted successfully',
      });
    } catch (error) {
      logger.error('Error deleting plan:', error);
      res.status(500).json({
        error: 'Failed to delete plan',
        details: process.env.NODE_ENV !== 'production' ? error.message : undefined,
      });
    }
  }
);

/**
 * GET /api/me/plans/:planId/budget
 * Get budget items for a plan
 */
router.get('/:planId/budget', authRequired, async (req, res) => {
  try {
    const userId = req.user.id;
    const { planId } = req.params;

    const plan = await ownedProject(dbUnified, userId, planId);

    if (!plan) {
      res.status(404).json({ error: 'Plan not found' });
      return;
    }

    const budgetItems = objectRows(plan.budgetItems);

    res.json({
      success: true,
      budgetItems,
      count: budgetItems.length,
      totalEstimated: budgetTotal(budgetItems, 'estimated'),
      totalActual: budgetTotal(budgetItems, 'actual'),
      totalPaid: budgetTotal(budgetItems, 'paid'),
    });
  } catch (error) {
    logger.error('Error fetching budget:', error);
    res.status(500).json({
      error: 'Failed to fetch budget',
      details: process.env.NODE_ENV !== 'production' ? error.message : undefined,
    });
  }
});

/**
 * GET /api/me/plans/:id/export
 * Export plan as PDF (P3-20: PDF Export for Plans)
 */
router.get('/:id/export', authRequired, async (req, res) => {
  try {
    const userId = req.user.id;
    const { id } = req.params;
    const plan = await ownedProject(dbUnified, userId, id);

    if (!plan) {
      res.status(404).json({ error: 'Plan not found' });
      return;
    }

    // Import PDFKit
    // eslint-plugin-node 11.x (unmaintained, predates nested conditional
    // exports maps) can't resolve pdfkit >=0.20's `exports["."].node.require`
    // field and reports it as missing, even though Node resolves it fine.
    // eslint-disable-next-line node/no-missing-require
    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({ margin: 50 });

    // Set response headers for PDF download
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="ef-plan-${plan.id}.pdf"`);

    // Pipe PDF to response
    doc.pipe(res);

    // Title
    doc.fontSize(24).font('Helvetica-Bold').text('NowTrades Project', { align: 'center' });
    doc.moveDown(0.5);

    // Plan Details
    doc
      .fontSize(18)
      .font('Helvetica-Bold')
      .text(plan.name || 'Untitled Project', 100, 120);
    doc.moveDown(0.5);

    doc.fontSize(12).font('Helvetica');
    if (plan.eventType) {
      doc.text(`Project Type: ${plan.eventType}`, 100, doc.y);
    }
    if (plan.eventDate) {
      doc.text(`Project Date: ${new Date(plan.eventDate).toLocaleDateString()}`, 100, doc.y + 20);
    }
    if (plan.location) {
      doc.text(`Location: ${plan.location}`, 100, doc.y + 20);
    }
    if (plan.guests) {
      doc.text(`Number of Guests: ${plan.guests}`, 100, doc.y + 20);
    }
    if (plan.budget) {
      // budget is stored as a display string (e.g. "£1,000–£3,000"); use it directly
      doc.text(`Budget: ${plan.budget}`, 100, doc.y + 20);
    }

    doc.moveDown(2);

    // Budget Items Section
    const budgetItems = objectRows(plan.budgetItems);
    if (budgetItems.length > 0) {
      doc.fontSize(14).font('Helvetica-Bold').text('Budget Breakdown', 100, doc.y);
      doc.moveDown(0.5);

      doc.fontSize(10).font('Helvetica');
      budgetItems.forEach((item, index) => {
        if (doc.y > 700) {
          doc.addPage();
        }
        doc.text(
          `${index + 1}. ${item.category || 'Other'} - ${item.item || 'Unnamed'}`,
          100,
          doc.y
        );
        doc.text(
          `   Estimated: £${budgetAmount(item.estimated).toFixed(2)} | Actual: £${budgetAmount(item.actual).toFixed(2)} | Paid: £${budgetAmount(item.paid).toFixed(2)}`,
          100,
          doc.y + 15
        );
        if (item.notes) {
          doc.text(`   Notes: ${item.notes}`, 100, doc.y + 15);
        }
        doc.moveDown(0.5);
      });

      // Total Budget Summary
      const totalEstimated = budgetTotal(budgetItems, 'estimated');
      const totalActual = budgetTotal(budgetItems, 'actual');
      const totalPaid = budgetTotal(budgetItems, 'paid');

      doc.moveDown(1);
      doc.fontSize(12).font('Helvetica-Bold');
      doc.text(`Total Estimated: £${totalEstimated.toFixed(2)}`, 100, doc.y);
      doc.text(`Total Actual: £${totalActual.toFixed(2)}`, 100, doc.y + 20);
      doc.text(`Total Paid: £${totalPaid.toFixed(2)}`, 100, doc.y + 20);
    }

    // Checklist Section
    const checklist = objectRows(plan.checklist);
    if (checklist.length > 0) {
      doc.addPage();
      doc.fontSize(14).font('Helvetica-Bold').text('Project Checklist', 100, 100);
      doc.moveDown(0.5);

      doc.fontSize(10).font('Helvetica');
      checklist.forEach((item, index) => {
        if (doc.y > 700) {
          doc.addPage();
        }
        const status = item.completed ? '✓' : '☐';
        doc.text(`${status} ${item.task || item.name || `Item ${index + 1}`}`, 100, doc.y);
        if (item.dueDate) {
          doc.text(`   Due: ${new Date(item.dueDate).toLocaleDateString()}`, 100, doc.y + 15);
        }
        doc.moveDown(0.5);
      });
    }

    // Timeline Section
    const schedule = objectRows(plan.timeline);
    if (schedule.length > 0) {
      doc.addPage();
      doc.fontSize(14).font('Helvetica-Bold').text('Project Schedule', 100, 100);
      doc.moveDown(0.5);

      doc.fontSize(10).font('Helvetica');
      schedule.forEach((item, index) => {
        if (doc.y > 700) {
          doc.addPage();
        }
        doc.text(
          `${item.time || ''} - ${item.title || item.activity || item.name || `Activity ${index + 1}`}`,
          100,
          doc.y
        );
        const details = item.description || item.notes;
        if (details) {
          doc.text(`   ${details}`, 100, doc.y + 15);
        }
        doc.moveDown(0.5);
      });
    }

    // Footer
    doc
      .fontSize(8)
      .font('Helvetica')
      .text(`Generated by NowTrades on ${new Date().toLocaleString()}`, 100, doc.page.height - 50, {
        align: 'center',
      });

    // Finalize PDF
    doc.end();
  } catch (error) {
    logger.error('Error exporting plan to PDF:', error);
    // If headers not sent yet, send error response
    if (!res.headersSent) {
      res.status(500).json({
        error: 'Failed to export PDF',
        details: process.env.NODE_ENV !== 'production' ? error.message : undefined,
      });
    }
  }
});

/**
 * POST /api/me/plans/:planId/budget
 * Save budget items for a plan
 * Body: { budgetItems: [{ category, item, estimated, actual, paid, notes }] }
 */
router.post(
  '/:planId/budget',
  authRequired,
  requireVerifiedUser,
  assertProjectAccount,
  csrfProtection,
  writeLimiter,
  async (req, res) => {
    try {
      const userId = req.user.id;
      const { planId } = req.params;
      const { budgetItems, baseVersion } = req.body;

      if (!Array.isArray(budgetItems)) {
        res.status(400).json({ error: 'budgetItems must be an array' });
        return;
      }
      if (budgetItems.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
        res.status(400).json({ error: 'Every budget item must be an object' });
        return;
      }

      const plan = await ownedProject(dbUnified, userId, planId);

      if (!plan) {
        res.status(404).json({ error: 'Plan not found' });
        return;
      }

      // A list that grew past the cap before it existed can still be edited or shrunk; it just
      // cannot get any longer.
      const savedCount = Array.isArray(plan.budgetItems) ? plan.budgetItems.length : 0;
      if (budgetItems.length > MAX_BUDGET_ITEMS && budgetItems.length > savedCount) {
        res.status(400).json({ error: `A budget can have at most ${MAX_BUDGET_ITEMS} items` });
        return;
      }

      // The list is saved whole, so a second tab or device working from an older copy would wipe
      // out the other's changes. A client that says which version it started from is refused when
      // the saved list has moved on; clients that send no version behave as before.
      const checkVersion = baseVersion !== undefined;
      const savedVersion = plan.budgetUpdatedAt || '';
      const sendConflict = current => {
        const latest = current || plan;
        res.status(409).json({
          error: 'This budget was changed somewhere else. Reload to see the latest.',
          budgetItems: latest.budgetItems || [],
          budgetUpdatedAt: latest.budgetUpdatedAt || '',
        });
      };
      if (checkVersion && savedVersion !== String(baseVersion || '')) {
        sendConflict();
        return;
      }

      const now = new Date().toISOString();

      // Validate and sanitize budget items
      const sanitizedItems = budgetItems.map(item => ({
        id:
          typeof item.id === 'string' && stripHtml(item.id).trim()
            ? stripHtml(item.id).trim().slice(0, 100)
            : uid('budget'),
        category: item.category ? stripHtml(String(item.category).trim()).slice(0, 100) : '',
        item: item.item ? stripHtml(String(item.item).trim()).slice(0, 200) : '',
        estimated: budgetAmount(item.estimated),
        actual: budgetAmount(item.actual),
        paid: budgetAmount(item.paid),
        notes: item.notes ? stripHtml(String(item.notes).trim()).slice(0, 500) : '',
        updatedAt: now,
      }));

      // The version is part of the update itself, so two saves that both read the same version
      // cannot both win: the second finds the version already moved on and matches nothing. The
      // filter uses the stored version, never the one the client sent.
      const versionFilter = savedVersion
        ? { budgetUpdatedAt: savedVersion }
        : { budgetUpdatedAt: { $in: [null, '', undefined] } };
      const saved = await dbUnified.updateOne(
        'plans',
        checkVersion ? { id: planId, userId, ...versionFilter } : { id: planId, userId },
        {
          $set: { budgetItems: sanitizedItems, budgetUpdatedAt: now, updatedAt: now },
        }
      );
      if (!saved) {
        // updateOne also answers false when the database call failed, which is not a conflict:
        // only report one when the saved list really has moved on.
        const current = await ownedProject(dbUnified, userId, planId);
        if (checkVersion && current && (current.budgetUpdatedAt || '') !== savedVersion) {
          sendConflict(current);
          return;
        }
        throw new Error('Budget was not saved');
      }

      res.json({
        success: true,
        budgetItems: sanitizedItems,
        budgetUpdatedAt: now,
        count: sanitizedItems.length,
      });
    } catch (error) {
      logger.error('Error saving budget:', error);
      res.status(500).json({
        error: 'Failed to save budget',
        details: process.env.NODE_ENV !== 'production' ? error.message : undefined,
      });
    }
  }
);

module.exports = router;
