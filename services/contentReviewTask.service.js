'use strict';

const { isDeepStrictEqual } = require('node:util');
const dbUnified = require('../db-unified');
const logger = require('../utils/logger');
const postmark = require('../utils/postmark');
const { notifyAdmins } = require('./notifyAdmins.service');
const { reviewFollowUp, openFollowUp, applyFollowUp } = require('./contentReviewFollowUp');
const STRICT = { requireCurrent: true, throwOnError: true };

const TASK_COLLECTION = 'content_review_tasks';
const SETTINGS_COLLECTION = 'content_review_settings';
const SETTINGS_ID = 'content-review-automation';
const ALLOWED_STATUSES = new Set([
  'open',
  'in_review',
  'completed',
  'needs_changes',
  'legal_review',
]);
const ALLOWED_OUTCOMES = new Set([
  'no_change',
  'content_update_required',
  'policy_update_required',
  'operational_change_required',
  'solicitor_review_required',
]);

const DEFAULT_SETTINGS = Object.freeze({
  id: SETTINGS_ID,
  enabled: true,
  emailDigestEnabled: false,
});

function reviewPeriod(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    timeZone: 'Europe/London',
  }).formatToParts(now);
  const value = name => parts.find(part => part.type === name)?.value;
  return `${value('year')}-${value('month')}`;
}

function periodLabel(period) {
  return new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/London',
  }).format(new Date(`${period}-15T12:00:00Z`));
}

async function readStoredSettings() {
  const current = await dbUnified.findOne(SETTINGS_COLLECTION, { id: SETTINGS_ID }, STRICT);
  if (
    current !== null &&
    (!current ||
      current.id !== SETTINGS_ID ||
      ['enabled', 'emailDigestEnabled'].some(
        key => Object.hasOwn(current, key) && typeof current[key] !== 'boolean'
      ))
  ) {
    throw new Error('Review settings unavailable');
  }
  return current;
}

async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await readStoredSettings()) };
}

async function updateSettings(updates, actor) {
  const current = await readStoredSettings();
  const requested = {};
  if (updates.enabled !== undefined) {
    requested.enabled = Boolean(updates.enabled);
  }
  if (updates.emailDigestEnabled !== undefined) {
    requested.emailDigestEnabled = Boolean(updates.emailDigestEnabled);
  }
  if (actor?.id === 'system' && updates.lastInspectedDeploymentSha !== undefined) {
    requested.lastInspectedDeploymentSha = String(updates.lastInspectedDeploymentSha || '') || null;
  }
  const fields = {
    ...requested,
    updatedAt: new Date().toISOString(),
    updatedBy: actor?.id || actor?.email || 'system',
  };
  const changed = Object.keys(requested).length > 0;
  if (current) {
    if (changed) {
      await dbUnified.updateOne(SETTINGS_COLLECTION, { id: SETTINGS_ID }, fields, STRICT);
    }
  } else {
    const result = await dbUnified.insertIfAbsent(
      SETTINGS_COLLECTION,
      { id: SETTINGS_ID },
      {
        ...DEFAULT_SETTINGS,
        lastInspectedDeploymentSha: null,
        ...fields,
      }
    );
    if (result?.inserted === false && result.document?.id === SETTINGS_ID && changed) {
      // A simultaneous first write may initialize the other fields. Apply only
      // this request's explicit changes, never stale defaults.
      await dbUnified.updateOne(SETTINGS_COLLECTION, { id: SETTINGS_ID }, fields, STRICT);
    }
  }
  const saved = await readStoredSettings();
  if (
    !saved ||
    Object.entries(requested).some(([key, value]) => !isDeepStrictEqual(saved[key], value))
  ) {
    throw new Error('Review settings change could not be confirmed');
  }
  return { ...DEFAULT_SETTINGS, ...saved };
}

function taskDefinitions(period) {
  const label = periodLabel(period);
  return [
    {
      id: `article-review-${period}`,
      type: 'article_monthly_review',
      title: `Confirm article content review — ${label}`,
      description:
        'Confirm that the article library remains accurate. Publication and material-update SEO dates are not changed by this task.',
    },
    {
      id: `policy-review-${period}`,
      type: 'policy_monthly_triage',
      title: `Policy and product-change triage — ${label}`,
      description:
        'Review material product, provider, privacy, Community, payment, location, messaging and upload changes for policy impact.',
    },
  ];
}

async function sendDigest(created, settings) {
  if (!created.length) {
    return;
  }
  const actionUrl = '/admin-content?tab=legalDates';
  await notifyAdmins({
    type: 'reminder',
    title: `${created.length} content review task${created.length === 1 ? '' : 's'} due`,
    message: created.map(task => task.title).join('; '),
    actionUrl,
    actionText: 'Review tasks',
    priority: 'high',
    metadata: { category: 'content_review', taskIds: created.map(task => task.id) },
  });
  if (!settings.emailDigestEnabled) {
    return;
  }
  const admins = await dbUnified.find('users', { role: 'admin' });
  const baseUrl = process.env.APP_BASE_URL || process.env.BASE_URL || 'https://nowtrades.com';
  await Promise.all(
    admins
      .filter(admin => admin.email)
      .map(admin =>
        postmark
          .sendMail({
            to: admin.email,
            subject: 'NowTrades content and policy reviews are due',
            text: `${created.map(task => `- ${task.title}`).join('\n')}\n\nReview: ${baseUrl}${actionUrl}`,
            tags: ['admin', 'content-review'],
          })
          .catch(error => logger.warn('[content-review] email digest failed:', error.message))
      )
  );
}

function sameReviewIdentity(stored, task) {
  return Boolean(
    stored &&
    stored.id === task.id &&
    stored.type === task.type &&
    (task.type === 'product_policy_impact'
      ? stored.source?.headSha === task.source.headSha
      : stored.period === task.period)
  );
}

async function persistReviewTask(task) {
  const existing = await dbUnified.findOne(TASK_COLLECTION, { id: task.id }, STRICT);
  if (existing) {
    if (!sameReviewIdentity(existing, task)) {
      throw new Error('Existing review task identity could not be confirmed');
    }
    return { task: existing, created: false };
  }
  const result = await dbUnified.insertIfAbsent(TASK_COLLECTION, { id: task.id }, task);
  const stored = await dbUnified.findOne(TASK_COLLECTION, { id: task.id }, STRICT);
  if (
    !sameReviewIdentity(stored, task) ||
    typeof result?.inserted !== 'boolean' ||
    !sameReviewIdentity(result.document, task)
  ) {
    throw new Error('Review task creation could not be confirmed');
  }
  if (
    result.inserted &&
    Object.entries(task).some(([key, value]) => !isDeepStrictEqual(stored[key], value))
  ) {
    throw new Error('Created review task could not be confirmed');
  }
  return { task: stored, created: result.inserted };
}

async function ensureMonthlyTasks(now = new Date()) {
  const settings = await getSettings();
  if (!settings.enabled) {
    return { created: [], settings, skipped: true };
  }
  const period = reviewPeriod(now);
  const created = [];
  for (const definition of taskDefinitions(period)) {
    const timestamp = now.toISOString();
    const task = {
      ...definition,
      period,
      status: 'open',
      outcome: null,
      note: '',
      assignedTo: null,
      dueAt: `${period}-07T17:00:00.000Z`,
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      completedBy: null,
    };
    const result = await persistReviewTask(task);
    if (result.created) {
      created.push(result.task);
    }
  }
  await sendDigest(created, settings);
  return { created, settings, skipped: false };
}

function projectTask(task) {
  return { ...task, followUp: reviewFollowUp(task) };
}

async function listTasks({ requireCurrent = false } = {}) {
  const tasks = requireCurrent
    ? await dbUnified.read(TASK_COLLECTION, STRICT)
    : await dbUnified.read(TASK_COLLECTION);
  if (requireCurrent && !Array.isArray(tasks)) {
    throw new Error('Review queue unavailable');
  }
  return (Array.isArray(tasks) ? tasks : [])
    .map(projectTask)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

function taskRevision(task) {
  const previous = Date.parse(task.updatedAt);
  const time = Number.isFinite(previous) ? Math.max(Date.now(), previous + 1) : Date.now();
  return new Date(time).toISOString();
}

async function saveTask(task, next) {
  const filter = {
    id: task.id,
    updatedAt: task.updatedAt === undefined ? { $exists: false } : task.updatedAt,
  };
  const written = await dbUnified.updateOne(TASK_COLLECTION, filter, next, STRICT);
  if (written !== true) {
    throw new Error('Review task changed or could not be saved. Refresh and retry.');
  }
  const stored = await dbUnified.findOne(TASK_COLLECTION, { id: task.id }, STRICT);
  if (
    !stored ||
    Object.entries(next).some(([key, value]) => !isDeepStrictEqual(stored[key], value))
  ) {
    throw new Error('Saved review could not be confirmed. Refresh and retry.');
  }
  return projectTask(stored);
}

function reviewOutcomeDraft(task, updates) {
  const status = updates.status || task.status;
  const outcome = updates.outcome === undefined ? task.outcome : updates.outcome;
  if (!ALLOWED_STATUSES.has(status)) {
    throw new Error('Unsupported review status');
  }
  if (outcome && !ALLOWED_OUTCOMES.has(outcome)) {
    throw new Error('Unsupported review outcome');
  }
  if (status === 'completed' && !outcome) {
    throw new Error('A completed review requires an outcome');
  }
  const note =
    typeof updates.note === 'string' ? updates.note.trim().slice(0, 4000) : task.note || '';
  return { status, outcome, note };
}

async function recordReviewOutcome(task, updates, actorId, now) {
  const { status, outcome, note } = reviewOutcomeDraft(task, updates);
  if (task.status === 'completed') {
    if (status === task.status && outcome === task.outcome && note === (task.note || '')) {
      return projectTask(task);
    }
    throw new Error(
      'Completed review evidence cannot be overwritten. Record follow-up work separately.'
    );
  }
  const next = {
    status,
    outcome,
    note,
    assignedTo:
      updates.assignedTo === undefined ? (task.assignedTo ?? null) : updates.assignedTo || null,
    updatedAt: now,
    completedAt: status === 'completed' ? now : null,
    completedBy: status === 'completed' ? actorId : null,
  };
  if (status === 'completed' && outcome !== 'no_change') {
    next.followUp = openFollowUp({ ...task, ...next }, actorId, now);
  }
  return saveTask(task, next);
}

async function updateTask(id, updates, actor) {
  const task = await dbUnified.findOne(TASK_COLLECTION, { id }, STRICT);
  if (!task) {
    return null;
  }
  if (
    Object.hasOwn(updates, 'expectedUpdatedAt') &&
    updates.expectedUpdatedAt !== (task.updatedAt ?? null)
  ) {
    throw new Error('Review task changed. Refresh and retry.');
  }
  const now = taskRevision(task);
  const actorId = actor?.id || actor?.email || 'admin';
  if (updates.followUp !== undefined) {
    if (actor?.id === 'ops-bot') {
      throw new Error('An administrator must record follow-up work.');
    }
    return saveTask(task, {
      followUp: applyFollowUp(task, updates.followUp, actorId, now),
      updatedAt: now,
    });
  }
  return recordReviewOutcome(task, updates, actorId, now);
}

async function createProductChangeTask({ headSha, baseSha, files }) {
  const id = `product-policy-review-${String(headSha).slice(0, 16)}`;
  const now = new Date().toISOString();
  const task = {
    id,
    type: 'product_policy_impact',
    title: 'Product changes may require a policy review',
    description: `${files.length} relevant file${files.length === 1 ? '' : 's'} changed between deployments. Review the affected features and record whether policy wording or operational controls need to change.`,
    source: { headSha, baseSha, files: files.slice(0, 100) },
    period: reviewPeriod(),
    status: 'open',
    outcome: null,
    note: '',
    assignedTo: null,
    dueAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    completedBy: null,
  };
  const result = await persistReviewTask(task);
  if (result.created) {
    await sendDigest([result.task], await getSettings());
  }
  return result;
}

module.exports = {
  ALLOWED_OUTCOMES,
  ALLOWED_STATUSES,
  DEFAULT_SETTINGS,
  SETTINGS_COLLECTION,
  TASK_COLLECTION,
  ensureMonthlyTasks,
  createProductChangeTask,
  getSettings,
  listTasks,
  periodLabel,
  reviewPeriod,
  updateSettings,
  updateTask,
};
