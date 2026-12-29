/**
 * Plans Routes
 * Handles user wedding/event plans (timeline, budgets, checklists)
 */

'use strict';

const express = require('express');
const { createHash, randomUUID } = require('node:crypto');
const logger = require('../utils/logger');
const {
  validateWorkspaceInput,
  getWorkspace,
  saveWorkspace,
  addWorkspacePdf,
} = require('../services/projectWorkspace');
const { authRequired, requireVerifiedUser } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter } = require('../middleware/rateLimits');
const dbUnified = require('../db-unified');
const { uid } = require('../store');
const { stripHtml } = require('../utils/helpers');
const { budgetText } = require('../services/budgetText');
const {
  ownedProjects,
  ownedProject,
  withProjectCreationLock,
} = require('../services/customerProjects');

const { parseSource, importDeviceBudget } = require('../services/deviceBudgetImport');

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
      error: 'The signed-in account changed. Reopen your project before continuing.',
    });
  }
  return next();
}

function publicProject(plan) {
  const result = { ...plan };
  delete result.deviceBudgetReceipts;
  delete result.creationRetryKey;
  delete result.creationFingerprint;
  // Contacts/checklist belong to the explicit selected-project workspace only.
  delete result.projectContacts;
  delete result.projectChecklist;
  delete result.detailsVersion;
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
router.get('/', authRequired, assertProjectAccount, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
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
router.get('/:id', authRequired, assertProjectAccount, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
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

function bindWorkspaceAccount(req, res, next) {
  const expected = req.get('X-Project-Account');
  if (!expected) {
    return res.status(400).json({ error: 'The selected project account is required' });
  }
  res.set('Cache-Control', 'private, no-store');
  if (expected !== req.user.id) {
    return assertProjectAccount(req, res, next);
  }
  if (req.user.role !== 'customer') {
    return res.status(403).json({ error: 'Customer accounts only' });
  }
  return next();
}

router.get('/:planId/workspace', authRequired, bindWorkspaceAccount, async (req, res) => {
  try {
    const plan = await ownedProject(dbUnified, req.user.id, req.params.planId);
    if (!plan) {
      return res.status(404).json({ error: 'Project not found' });
    }
    return res.json({ ok: true, workspace: getWorkspace(plan) });
  } catch (error) {
    logger.error('Error reading project workspace:', error.message);
    return res.status(500).json({ error: 'Could not load project contacts and checklist' });
  }
});

router.put(
  '/:planId/workspace',
  authRequired,
  bindWorkspaceAccount,
  requireVerifiedUser,
  csrfProtection,
  writeLimiter,
  async (req, res) => {
    let desired = null;
    try {
      desired = validateWorkspaceInput(req.body);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    try {
      const result = await saveWorkspace(dbUnified, req.user.id, req.params.planId, desired);
      return res.status(result.status).json(result.body);
    } catch (error) {
      logger.error('Error saving project workspace:', error.message);
      return res.status(500).json({ error: 'Could not save project contacts and checklist' });
    }
  }
);

/** Preserve the old wizard's sanitization for all ordinary project fields. */
const optionalProjectText = (value, max) =>
  value ? stripHtml(String(value).trim()).slice(0, max) : null;

const projectGuestCount = value =>
  value ? Math.max(0, Math.min(MAX_GUESTS_PER_PLAN, parseInt(value, 10) || 0)) : null;

const arrayOrEmpty = value => (Array.isArray(value) ? value : []);

function normalizedProjectPackages(value) {
  return arrayOrEmpty(value)
    .slice(0, MAX_PACKAGES_PER_PLAN)
    .map(item => String(item).trim())
    .filter(Boolean);
}

function projectProblem(status, error, extras = {}) {
  return { status, body: { error, ...extras } };
}

function createProjectIdentity(body) {
  const type = projectName(body.eventType);
  // Older clients supplied only eventType; newer clients supply a name.
  const name =
    projectName(body.name) || projectName(body.eventName) || (type && projectName(`${type} Plan`));
  return { name, type };
}

function createProjectRecord(body, userId, identity, resolvedDate) {
  const now = new Date().toISOString();
  return {
    id: uid('plan'),
    userId,
    name: identity.name,
    eventName: optionalProjectText(body.eventName, 200),
    eventType: identity.type.slice(0, 100) || null,
    eventDate: resolvedDate,
    date: resolvedDate, // legacy field support
    location: optionalProjectText(body.location, 200),
    guests: projectGuestCount(body.guests),
    budget: optionalProjectText(body.budget, 100),
    notes: optionalProjectText(body.notes, 2000),
    packages: normalizedProjectPackages(body.packages),
    timeline: arrayOrEmpty(body.timeline),
    checklist: arrayOrEmpty(body.checklist),
    createdAt: now,
    updatedAt: now,
  };
}

function prepareProjectCreation(body, userId) {
  const { requestId, timeline } = body;
  if (
    requestId !== undefined &&
    (typeof requestId !== 'string' || !CREATE_RETRY_KEY.test(requestId))
  ) {
    return { problem: projectProblem(400, 'Invalid project retry key') };
  }
  if (
    timeline !== undefined &&
    (!validTimelineRows(timeline) || timeline.length > MAX_TIMELINE_ROWS)
  ) {
    return {
      problem: projectProblem(400, `Timeline must contain at most ${MAX_TIMELINE_ROWS} activities`),
    };
  }
  const identity = createProjectIdentity(body);
  if (!identity.name) {
    return { problem: projectProblem(400, 'Plan name or event type is required') };
  }
  const resolvedDate = parseProjectDate(body.eventDate === undefined ? body.date : body.eventDate);
  if (resolvedDate === undefined) {
    return { problem: projectProblem(400, 'Enter a valid project date') };
  }
  const plan = createProjectRecord(body, userId, identity, resolvedDate);
  if (requestId !== undefined) {
    // Retry identity is independent of server-generated IDs/timestamps.
    const draft = { ...plan, id: null, createdAt: null, updatedAt: null };
    plan.creationRetryKey = hash([userId, requestId.toLowerCase()]);
    plan.creationFingerprint = hash(draft);
  }
  return { plan };
}

function persistProjectCreation(userId, newPlan) {
  return withProjectCreationLock(dbUnified, async () => {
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
}

function projectCreationResponse(outcome) {
  if (outcome.status === 'conflict') {
    return projectProblem(409, 'This retry key was already used for different project details.', {
      code: 'IDEMPOTENCY_CONFLICT',
    });
  }
  if (outcome.status === 'limit') {
    return projectProblem(403, 'Plan limit reached', {
      message: `You have reached the maximum of ${MAX_PLANS_PER_USER} plans. Please delete an existing plan to create a new one.`,
    });
  }
  // Return both modern and legacy success flags for compatibility.
  return {
    status: 200,
    body: {
      ok: true,
      success: true,
      plan: publicProject(outcome.plan),
      ...(outcome.replayed ? { replayed: true } : {}),
    },
  };
}

/**
 * POST /api/me/plans
 * Create a new plan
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
      const prepared = prepareProjectCreation(req.body, userId);
      if (prepared.problem) {
        return res.status(prepared.problem.status).json(prepared.problem.body);
      }
      const outcome = await persistProjectCreation(userId, prepared.plan);
      const result = projectCreationResponse(outcome);
      return res.status(result.status).json(result.body);
    } catch (error) {
      logger.error('Error creating plan:', error);
      return res.status(500).json({
        error: 'Failed to create plan',
        details: process.env.NODE_ENV !== 'production' ? error.message : undefined,
      });
    }
  }
);

function timelineConflict(current) {
  return projectProblem(409, 'This schedule was changed elsewhere. Reload before saving.', {
    code: 'SCHEDULE_CHANGED',
    timelineVersion: current.timelineVersion || '',
  });
}

function timelineRevisionGuard(body, current) {
  const check = body.timeline !== undefined;
  const supplied = body.timelineBaseVersion !== undefined;
  const version = current.timelineVersion || '';
  if (supplied && (!check || typeof body.timelineBaseVersion !== 'string')) {
    return {
      problem: projectProblem(400, 'A valid timeline version is required for a schedule change'),
    };
  }
  // An omitted version can only edit a genuinely unversioned schedule once.
  if (check && (supplied ? body.timelineBaseVersion : '') !== version) {
    return { problem: timelineConflict(current) };
  }
  return { check, version };
}

function patchTextFields(body, updates) {
  for (const [field, max] of [
    ['eventType', 100],
    ['location', 200],
    ['budget', 100],
    ['notes', 2000],
  ]) {
    if (body[field] !== undefined) {
      updates[field] = optionalProjectText(body[field], max);
    }
  }
  if (body.guests !== undefined) {
    updates.guests = projectGuestCount(body.guests);
  }
}

function patchIdentityAndDate(body, updates) {
  if (body.name !== undefined) {
    updates.name = projectName(body.name);
    if (!updates.name) {
      return projectProblem(400, 'Plan name is required');
    }
  }
  if (body.eventDate !== undefined) {
    const resolvedDate = parseProjectDate(body.eventDate);
    if (resolvedDate === undefined) {
      return projectProblem(400, 'Enter a valid project date');
    }
    // Clearing a date must also clear the older alias used by legacy readers.
    updates.eventDate = resolvedDate;
    updates.date = resolvedDate;
  }
  return null;
}

function patchScheduleFields(body, current, updates) {
  if (body.timeline !== undefined) {
    if (!Array.isArray(body.timeline)) {
      return projectProblem(400, 'timeline must be an array');
    }
    const oldCount = arrayOrEmpty(current.timeline).length;
    if (
      !validTimelineRows(body.timeline) ||
      (body.timeline.length > MAX_TIMELINE_ROWS && body.timeline.length > oldCount)
    ) {
      return projectProblem(400, 'Timeline contains invalid activities or is too large');
    }
    updates.timeline = body.timeline;
    updates.timelineVersion = randomUUID();
  }
  if (body.checklist !== undefined) {
    if (!Array.isArray(body.checklist)) {
      return projectProblem(400, 'checklist must be an array');
    }
    updates.checklist = body.checklist;
  }
  return null;
}

function prepareProjectPatch(body, current) {
  const guard = timelineRevisionGuard(body, current);
  if (guard.problem) {
    return { problem: guard.problem };
  }
  const updates = {};
  const identityProblem = patchIdentityAndDate(body, updates);
  if (identityProblem) {
    return { problem: identityProblem };
  }
  patchTextFields(body, updates);
  const scheduleProblem = patchScheduleFields(body, current, updates);
  if (scheduleProblem) {
    return { problem: scheduleProblem };
  }
  updates.updatedAt = new Date().toISOString();
  return { guard, updates };
}

function patchFilter(userId, id, guard) {
  const scope = { id, userId };
  if (!guard.check) {
    return scope;
  }
  // Compare and set even when the existing timeline has no version yet.
  return {
    ...scope,
    timelineVersion: guard.version || { $in: [null, '', undefined] },
  };
}

async function persistProjectPatch(userId, id, plan, { guard, updates }) {
  const saved = await dbUnified.updateOne('plans', patchFilter(userId, id, guard), {
    $set: updates,
  });
  if (saved) {
    return {
      status: 200,
      body: { success: true, plan: publicProject({ ...plan, ...updates }) },
    };
  }
  if (guard.check) {
    const current = await ownedProject(dbUnified, userId, id);
    if (!current) {
      return projectProblem(404, 'Plan not found');
    }
    if ((current.timelineVersion || '') !== guard.version) {
      return timelineConflict(current);
    }
  }
  throw new Error('Project update was not persisted');
}

/**
 * PATCH /api/me/plans/:id
 * Update an existing plan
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
      const prepared = prepareProjectPatch(req.body, plan);
      if (prepared.problem) {
        return res.status(prepared.problem.status).json(prepared.problem.body);
      }
      const result = await persistProjectPatch(userId, id, plan, prepared);
      return res.status(result.status).json(result.body);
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
  res.set('Cache-Control', 'private, no-store');
  try {
    const userId = req.user.id;
    const { id } = req.params;
    const plan = await ownedProject(dbUnified, userId, id);

    if (!plan) {
      res.status(404).json({ error: 'Plan not found' });
      return;
    }

    const workspace = getWorkspace(plan);

    // Import PDFKit
    // eslint-plugin-node 11.x (unmaintained, predates nested conditional
    // exports maps) can't resolve pdfkit >=0.20's `exports["."].node.require`
    // field and reports it as missing, even though Node resolves it fine.
    // eslint-disable-next-line node/no-missing-require
    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({ margin: 50, size: 'A4', bufferPages: true });
    const currency = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
    const dateText = value => {
      const date = new Date(value);
      return Number.isNaN(date.getTime())
        ? String(value)
        : date.toLocaleDateString('en-GB', { timeZone: 'UTC' });
    };
    const formatBudgetAmount = value => currency.format(budgetAmount(value));

    // Set response headers for PDF download
    res.setHeader('Content-Type', 'application/pdf');
    const filename = String(plan.id).replace(/[^a-zA-Z0-9_-]/g, '-');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="nowtrades-project-${filename}.pdf"`
    );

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
      doc.text(`Project Date: ${dateText(plan.eventDate)}`, 100, doc.y + 20);
    }
    if (plan.location) {
      doc.text(`Location: ${plan.location}`, 100, doc.y + 20);
    }
    if (plan.guests) {
      doc.text(`Legacy headcount: ${plan.guests}`, 100, doc.y + 20);
    }
    if (plan.budget) {
      // New plans store a numeric amount; historic plans can store a display range.
      // Do not turn a range into a single amount or remove it from the saved report.
      const target = String(plan.budget).trim();
      const numeric = /^\d+(?:\.\d{1,2})?$/.test(target) && Number(target) <= MAX_BUDGET_AMOUNT;
      const amount = numeric
        ? Number(target) > 0
          ? currency.format(Number(target))
          : 'Not set'
        : target;
      doc.text(`Budget: ${amount}`, 100, doc.y + 20);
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
          `   Estimated: ${formatBudgetAmount(item.estimated)} | Actual: ${budgetAmount(item.actual) > 0 ? formatBudgetAmount(item.actual) : 'Not known'} | Paid: ${formatBudgetAmount(item.paid)}`,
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
      doc.text(`Total Estimated: ${currency.format(totalEstimated)}`, 100, doc.y);
      doc.text(`Known actual costs: ${currency.format(totalActual)}`, 100, doc.y + 20);
      doc.text(`Total Paid: ${currency.format(totalPaid)}`, 100, doc.y + 20);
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
        const status = item.completed === true || item.done === true ? '[Done]' : '[Open]';
        doc.text(`${status} ${item.task || item.name || `Item ${index + 1}`}`, 100, doc.y);
        if (item.dueDate) {
          doc.text(`   Due: ${dateText(item.dueDate)}`, 100, doc.y + 15);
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
        const time = String(item.time || '');
        // datetime-local values do not have a timezone: preserve the stored wall-clock time.
        const local = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})(?::\d{2})?$/.exec(time);
        const readable =
          local && !Number.isNaN(Date.parse(time))
            ? `${local[3]}/${local[2]}/${local[1]} ${local[4]}`
            : time;
        doc.text(
          [readable, item.title || item.activity || item.name || `Activity ${index + 1}`]
            .filter(Boolean)
            .join(' - '),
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

    addWorkspacePdf(doc, workspace);

    // The reserved bottom margin is below all document content. PDFKit otherwise
    // auto-adds a blank page when text is written at page.height - margin.
    const range = doc.bufferedPageRange();
    const generated = new Date().toLocaleString('en-GB', { timeZone: 'Europe/London' });
    for (let page = range.start; page < range.start + range.count; page += 1) {
      doc.switchToPage(page);
      const bottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc
        .fontSize(8)
        .font('Helvetica')
        .text(
          `Generated by NowTrades on ${generated} | Page ${page - range.start + 1} of ${range.count}`,
          50,
          doc.page.height - 35,
          { align: 'center', width: doc.page.width - 100, lineBreak: false }
        );
      doc.page.margins.bottom = bottomMargin;
    }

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

router.post(
  '/:planId/budget-import',
  authRequired,
  requireVerifiedUser,
  bindWorkspaceAccount,
  csrfProtection,
  writeLimiter,
  async (req, res) => {
    const source = parseSource(req.body);
    if (!source) {
      return res
        .status(400)
        .json({ error: 'Invalid device budget. Its data has not been changed.' });
    }
    try {
      const result = await importDeviceBudget(dbUnified, req.user.id, req.params.planId, source);
      if (!result.plan) {
        return res.status(result.status).json({ error: result.error, code: result.code });
      }
      const { id, userId, budget, budgetUpdatedAt, budgetItems } = result.plan;
      return res.json({ id, userId, budget, budgetUpdatedAt, budgetItems });
    } catch (error) {
      logger.error('Error importing device budget:', error.message);
      return res
        .status(500)
        .json({ error: 'Could not confirm the import. Retry in this project.' });
    }
  }
);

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
        category: item.category ? budgetText(item.category).slice(0, 100) : '',
        item: item.item ? budgetText(item.item).slice(0, 200) : '',
        estimated: budgetAmount(item.estimated),
        actual: budgetAmount(item.actual),
        paid: budgetAmount(item.paid),
        notes: item.notes ? budgetText(item.notes).slice(0, 500) : '',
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
