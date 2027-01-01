'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const db = require('../db-unified');
const { faqRows, faqDisplayFields, orderedFaqRows } = require('./publicFaq.service');
const { auditLog } = require('../middleware/audit');
const {
  PUBLIC_BANNER,
  NOTIFICATION_ONLY,
  isUnverifiedLegacyNotice,
  adminAnnouncement,
} = require('../utils/announcementVisibility');

const JOURNAL = 'admin_content_edit_receipts';
const STRICT = { requireCurrent: true, throwOnError: true };
const LIST = { announcement: 'announcements', faq: 'faqs' };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const err = (status, message) => Object.assign(new Error(message), { status });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const comparable = value => JSON.parse(JSON.stringify(value));

function revision(row, kind) {
  if (typeof row.editRevision === 'string' && row.editRevision) return row.editRevision;
  const keys =
    kind === 'faq'
      ? ['question', 'answer', 'category', 'order']
      : [
          'message',
          'type',
          'active',
          'visibility',
          'notificationAudience',
          'publicationUnverified',
        ];
  const item = kind === 'faq' ? row : adminAnnouncement(row);
  return `legacy-${digest([row.id, ...keys.map(key => item[key] ?? null)])}`;
}
function view(row, kind) {
  return {
    ...(kind === 'faq' ? { ...row, ...faqDisplayFields(row) } : adminAnnouncement(row)),
    editRevision: revision(row, kind),
  };
}
async function readContent() {
  const content = await db.read('content', STRICT);
  if (!content || typeof content !== 'object' || Array.isArray(content))
    throw err(503, 'Content is unavailable.');
  return content;
}
function items(content, kind) {
  if (kind === 'faq') {
    return faqRows(content);
  }
  const rows = content[LIST[kind]];
  if (rows === undefined) return [];
  if (!Array.isArray(rows)) throw err(503, 'Content records are unavailable.');
  return rows;
}
async function list(kind) {
  const content = await readContent();
  const rows = kind === 'faq' ? orderedFaqRows(content) : items(content, kind);
  return rows.map(row => view(row, kind));
}
async function detail(kind, id) {
  const row = items(await readContent(), kind).find(item => item.id === id);
  if (!row) throw err(404, 'Content item not found.');
  return view(row, kind);
}
function cleanText(value, label, max, required) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    throw err(400, `Enter a valid ${label} (up to ${max} characters).`);
  return value.trim();
}
function fields(kind, action, body) {
  if (action === 'delete') return {};
  const out = {};
  if (kind === 'faq') {
    out.question = cleanText(body.question, 'question', 500, action === 'create');
    out.answer = cleanText(body.answer, 'answer', 20000, action === 'create');
    out.category = cleanText(body.category, 'category', 120, false);
    if (body.order !== undefined) {
      if (!Number.isSafeInteger(body.order) || body.order < 0 || body.order > 100000)
        throw err(400, 'FAQ order must be a whole number between 0 and 100000.');
      out.order = body.order;
    }
  } else {
    out.message = cleanText(body.message, 'message', 10000, action === 'create');
    out.type = cleanText(body.type, 'type', 32, false);
    if (
      out.type !== undefined &&
      !['info', 'warning', 'success', 'maintenance', 'urgent'].includes(out.type)
    )
      throw err(400, 'Invalid announcement type.');
    if (body.active !== undefined && typeof body.active !== 'boolean')
      throw err(400, 'Invalid public banner status.');
    out.active = body.active;
  }
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined));
}
async function findReceipt(id, actor) {
  if (!UUID.test(id)) throw err(400, 'A valid edit request ID is required.');
  const receipt = await db.findOne(JOURNAL, { id }, STRICT);
  if (!receipt || receipt.actorId !== actor) return null;
  return receipt.receipt;
}
function checkRevision(current, expected, kind) {
  if (typeof expected !== 'string' || !expected)
    throw err(428, 'Review the current item before changing it.');
  if (revision(current, kind) !== expected)
    throw err(
      409,
      'This item has changed. Your changes were not applied. Review the current version before retrying.'
    );
}
function buildEditedRow({
  kind, current, changes, body, user, targetId, newRevision, now, defaultOrder,
}) {
  if (
    kind === 'announcement' &&
    changes.active === true &&
    current?.visibility === NOTIFICATION_ONLY
  ) {
    throw err(400, 'An in-app-only notice cannot become a public banner.');
  }
  const reviewed =
    kind === 'announcement' &&
    current &&
    isUnverifiedLegacyNotice(current) &&
    changes.active === true;
  if (reviewed && (body.confirmPublicRepublish !== true || !changes.message)) {
    throw err(409, 'Review the message and explicitly confirm public republishing.');
  }
  return {
    ...(current ||
      (kind === 'faq'
        ? { category: 'General', order: defaultOrder }
        : { type: 'info', active: false, visibility: PUBLIC_BANNER })),
    ...changes,
    ...(reviewed ? { visibility: PUBLIC_BANNER } : {}),
    ...(current?.visibility === NOTIFICATION_ONLY ? { active: false } : {}),
    id: targetId,
    editRevision: newRevision,
    ...(current
      ? { updatedAt: now, updatedBy: user.email }
      : { createdAt: now, createdBy: user.email }),
  };
}

async function persistEditedRow({ kind, action, id, body, user, changes }) {
  const content = await readContent();
  const rows = items(content, kind);
  const index = action === 'create' ? -1 : rows.findIndex(item => item.id === id);
  const current = rows[index];
  if (action !== 'create' && !current) {
    throw err(404, 'Content item not found.');
  }
  if (current) {
    checkRevision(current, body.expectedRevision, kind);
  }
  const now = new Date().toISOString();
  const targetId = current?.id || `${kind}_${randomUUID()}`;
  const newRevision = randomUUID();
  // Only new FAQ rows need a default order. Never normalize stored rows
  // before revision hashing or readback.
  const defaultOrder =
    kind === 'faq' && action === 'create'
      ? Math.min(100000, rows.reduce((max, item) => Math.max(max, faqDisplayFields(item).order), 0) + 1)
      : undefined;
  const row =
    action === 'delete'
      ? null
      : buildEditedRow({
          kind, current, changes, body, user, targetId, newRevision, now, defaultOrder,
        });
  const next = [...rows];
  if (action === 'delete') {
    next.splice(index, 1);
  } else if (current) {
    next[index] = row;
  } else {
    next.push(row);
  }
  if (!(await db.write('content', { ...content, [LIST[kind]]: next }))) {
    throw err(503, 'Content save was not confirmed.');
  }
  const stored = items(await readContent(), kind).find(item => item.id === targetId);
  if (
    action === 'delete'
      ? stored !== undefined
      : !stored || !isDeepStrictEqual(comparable(stored), comparable(row))
  ) {
    throw err(503, 'Content readback did not match; the edit was not confirmed.');
  }
  return { stored, targetId, newRevision, now };
}

async function recordEditReceipt({
  kind,
  action,
  user,
  actorId,
  signature,
  requestId,
  targetId,
  newRevision,
  now,
}) {
  const suffix = { create: 'CREATED', update: 'UPDATED', delete: 'DELETED' }[action];
  const audit = await auditLog({
    adminId: actorId,
    adminEmail: user.email,
    action: `${kind.toUpperCase()}_${suffix}`,
    targetType: kind,
    targetId,
    details: { requestId, revision: newRevision },
  });
  if (!audit?.id) {
    throw err(503, 'The edit audit could not be saved.');
  }
  // Replay only the immutable receipt, never an old body or private notice after deletion.
  const receipt = {
    success: true,
    requestId,
    kind,
    action,
    id: targetId,
    editRevision: newRevision,
  };
  if (
    !(await db.insertOne(
      JOURNAL,
      { id: requestId, actorId, signature, receipt, createdAt: now },
      STRICT
    )) ||
    !isDeepStrictEqual(comparable((await findReceipt(requestId, actorId)) || null), receipt)
  ) {
    throw err(503, 'The edit receipt could not be saved.');
  }
  return receipt;
}

async function commit({ kind, action, id, body, user }) {
  if (!Object.hasOwn(LIST, kind) || !['create', 'update', 'delete'].includes(action))
    throw err(400, 'Invalid content edit.');
  if (!user?.id) throw err(403, 'Staff account required.');
  const requestId = body?.requestId;
  if (typeof requestId !== 'string' || !UUID.test(requestId))
    throw err(400, 'A valid edit request ID is required.');
  const changes = fields(kind, action, body);
  const actorId = String(user.id);
  const signature = digest([
    kind,
    action,
    id || null,
    body.expectedRevision || null,
    changes,
    body.confirmPublicRepublish === true,
  ]);
  const result = await db.withTransaction(
    async () => {
      const previous = await db.findOne(JOURNAL, { id: requestId }, STRICT);
      if (previous) {
        if (previous.actorId !== actorId || previous.signature !== signature) {
          throw err(409, 'This edit request was used for a different change.');
        }
        return { ...previous.receipt, replayed: true };
      }
      const { stored, targetId, newRevision, now } = await persistEditedRow({
        kind,
        action,
        id,
        body,
        user,
        changes,
      });
      const receipt = await recordEditReceipt({
        kind,
        action,
        user,
        actorId,
        signature,
        requestId,
        targetId,
        newRevision,
        now,
      });
      return { ...receipt, ...(stored ? { [kind]: view(stored, kind) } : {}) };
    },
    { requireRollback: true, lockCollections: ['content', JOURNAL, 'audit_logs'] }
  );
  return result;
}
// Notification bookkeeping shares this singleton with the editors. Never write
// the pre-dispatch snapshot back after awaited delivery. Keep network sends
// outside the transaction and touch only the selected notice under the same lock.
async function mutateNotice(id, change) {
  const result = await db.withTransaction(
    async () => {
      const content = await readContent();
      const rows = items(content, 'announcement');
      const index = rows.findIndex(item => item.id === id);
      const updated = change(index < 0 ? null : rows[index]);
      if (!updated || updated.id !== id) throw err(409, 'The selected notice no longer matches.');
      const next = [...rows];
      if (index < 0) next.push(updated);
      else next[index] = updated;
      if (!(await db.write('content', { ...content, announcements: next })))
        throw err(503, 'Notice save was not confirmed.');
      const actual = items(await readContent(), 'announcement').find(item => item.id === id);
      if (!actual || !isDeepStrictEqual(comparable(actual), comparable(updated)))
        throw err(503, 'Notice readback did not match.');
      return actual;
    },
    { requireRollback: true, lockCollections: ['content'] }
  );
  return result;
}

module.exports = { commit, detail, list, findReceipt, readContent, mutateNotice };
