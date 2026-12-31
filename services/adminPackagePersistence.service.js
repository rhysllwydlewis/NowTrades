'use strict';

const { isDeepStrictEqual } = require('node:util');
const { randomUUID } = require('node:crypto');
const { approvalDecision } = require('./seoRecordLifecycle.util');
const logger = require('../utils/logger');

const strictPackageStorage = { throwOnError: true, requireCurrent: true };
const HISTORY_LIMIT = 20;
const exact = value => (value === undefined ? { $exists: false } : value);
// Database values are JSON-shaped; compare persisted values, not incidental realm/prototype identity.
const canonical = value => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const same = (a, b) => isDeepStrictEqual(canonical(a), canonical(b));

function packageError(status, error, code) {
  return Object.assign(new Error(error), { status, code, packageDecision: true });
}

function snapshot(row) {
  // Older writes copied the entire history into every previous state. The
  // top-level entries already retain those versions; do not copy them again.
  const state = { ...row };
  delete state.versionHistory;
  return state;
}

function appendVersionHistory(row, actorId, timestamp) {
  const old = Array.isArray(row.versionHistory) ? row.versionHistory : [];
  const entries = old
    .filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry))
    .slice(-(HISTORY_LIMIT - 1))
    .map(entry => {
      const flat = snapshot(entry);
      if (
        flat.previousState &&
        typeof flat.previousState === 'object' &&
        !Array.isArray(flat.previousState)
      ) {
        flat.previousState = snapshot(flat.previousState);
      }
      return flat;
    });
  return [...entries, { timestamp, editedBy: actorId, previousState: snapshot(row) }];
}

function nextPackageRevision(row) {
  const before = Date.parse(row.updatedAt);
  return new Date(Math.max(Date.now(), Number.isFinite(before) ? before + 1 : 0)).toISOString();
}

function requireApproval(row) {
  const decision = approvalDecision(row);
  if (!decision.allowed) {throw packageError(409, 'Fixture approval blocked', decision.reason);}
}

function strictBoolean(value, field) {
  if (typeof value !== 'boolean')
    {throw packageError(400, `${field} must be a boolean`, 'FIELD_INVALID');}
  return value;
}

async function writeFlatPackageAudit(db, req, action, row, details = {}) {
  const timestamp = new Date().toISOString();
  const record = {
    id: `audit_${randomUUID()}`,
    adminId: req.user.id,
    adminEmail: req.user.email || null,
    action,
    targetType: 'package',
    targetId: row.id,
    timestamp,
    createdAt: timestamp,
    details,
  };
  return db.insertOne('audit_logs', record, strictPackageStorage);
}

async function confirmPackageAudit(writeAudit, ...args) {
  let audit;
  try {
    audit = await writeAudit(...args);
  } catch {
    // A strict storage failure and an unconfirmed return both prevent the
    // transaction from committing. Neither is a successful service receipt.
    audit = null;
  }
  if (!audit) {
    throw packageError(
      503,
      'The service audit could not be saved. No changes were committed.',
      'PACKAGE_AUDIT_UNAVAILABLE'
    );
  }
}

async function confirmCreatedPackage(
  db,
  build,
  writeAudit,
  lockCollections = ['packages', 'audit_logs']
) {
  return db.withTransaction(
    async () => {
      const record = await build();
      if (record.approved === true) {requireApproval(record);}
      const inserted = await db.insertOne('packages', record, strictPackageStorage);
      if (!inserted || inserted.id !== record.id) {
        throw packageError(
          503,
          'Service creation could not be confirmed.',
          'PACKAGE_WRITE_UNCONFIRMED'
        );
      }
      const row = await db.findOne('packages', { id: record.id }, strictPackageStorage);
      if (!row || !Object.entries(record).every(([field, value]) => same(row[field], value))) {
        throw packageError(
          503,
          'Service creation could not be confirmed.',
          'PACKAGE_WRITE_UNCONFIRMED'
        );
      }
      await confirmPackageAudit(writeAudit, row);
      return { outcome: 'changed', changed: true, package: row };
    },
    { requireRollback: true, lockCollections }
  );
}

async function confirmPackageEdit(db, id, actorId, buildChanges, writeAudit) {
  return db.withTransaction(
    async () => {
      const previous = await db.findOne('packages', { id }, strictPackageStorage);
      if (!previous) {throw packageError(404, 'Service not found', 'PACKAGE_NOT_FOUND');}
      const proposed = await buildChanges(previous);
      if (proposed.approved === true) {
        requireApproval(previous);
        requireApproval({ ...previous, ...proposed });
      }
      const changedFields = Object.fromEntries(
        Object.entries(proposed).filter(([field, value]) => !same(previous[field], value))
      );
      if (!Object.keys(changedFields).length) {
        return { outcome: 'skipped', changed: false, package: previous };
      }
      const updatedAt = nextPackageRevision(previous);
      const fields = {
        ...changedFields,
        updatedAt,
        lastEditedBy: actorId,
        versionHistory: appendVersionHistory(previous, actorId, updatedAt),
      };
      const filter = { id, updatedAt: exact(previous.updatedAt) };
      for (const field of Object.keys(changedFields)) {filter[field] = exact(previous[field]);}
      const changes = Object.fromEntries(
        Object.keys(changedFields).map(field => [
          field,
          { before: previous[field], after: changedFields[field] },
        ])
      );
      const saved = await db.updateOne('packages', filter, { $set: fields }, strictPackageStorage);
      if (!saved)
        {throw packageError(
          409,
          'Service changed or the write could not be confirmed. Refresh and retry.',
          'PACKAGE_WRITE_UNCONFIRMED'
        );}
      const row = await db.findOne('packages', { id }, strictPackageStorage);
      if (!row || !Object.entries(fields).every(([field, value]) => same(row[field], value))) {
        throw packageError(
          503,
          'Service edit could not be confirmed.',
          'PACKAGE_WRITE_UNCONFIRMED'
        );
      }
      await confirmPackageAudit(writeAudit, row, changes);
      return { outcome: 'changed', changed: true, package: row };
    },
    { requireRollback: true, lockCollections: ['packages', 'audit_logs'] }
  );
}

async function confirmPackageFlag(db, req, id, key, requested, action, options = {}) {
  strictBoolean(requested, key);
  return confirmPackageEdit(
    db,
    id,
    req.user.id,
    previous => {
      if (key === 'approved' && requested) {requireApproval(previous);}
      if (key === 'approved' && !requested && options.rejectionReason !== undefined) {
        if (previous.approved === false && previous.rejectedAt && previous.rejectionReason === options.rejectionReason) {return {};}
        return { approved: false, rejectedAt: nextPackageRevision(previous), rejectedBy: req.user.id, rejectionReason: options.rejectionReason };
      }
      if (previous[key] === requested) {return {};}
      return {
        [key]: requested,
        [`${key}By`]: req.user.id,
        ...(key === 'approved' && requested ? { approvedAt: nextPackageRevision(previous) } : {}),
      };
    },
    (row, changes) => writeFlatPackageAudit(db, req, action, row, { changes, [key]: requested })
  );
}

async function confirmPackageFlagBatch(db, req, ids, key, requested, action, options) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id)) {
    throw packageError(400, 'A non-empty list of service IDs is required', 'INVALID_INPUT');
  }
  const results = [];
  for (const id of [...new Set(ids)]) {
    try {
      const result = await confirmPackageFlag(db, req, id, key, requested, action, options);
      results.push({ id, outcome: result.outcome });
    } catch (error) {
      results.push({
        id,
        outcome: 'failed',
        error: error.packageDecision ? error.message : 'Service change could not be confirmed',
        ...(error.packageDecision && error.code ? { code: error.code } : {}),
      });
    }
  }
  return {
    results,
    updatedCount: results.filter(row => row.outcome === 'changed').length,
    skippedCount: results.filter(row => row.outcome === 'skipped').length,
    failedCount: results.filter(row => row.outcome === 'failed').length,
  };
}

function packageFailure(res, error, fallback) {
  if (error.packageDecision)
    {return res
      .status(error.status)
      .json({
        success: false,
        ok: false,
        outcome: 'failed',
        error: error.message,
        code: error.code,
      });}
  if (error.code === 'TRANSACTION_REQUIRED')
    {return res
      .status(503)
      .json({
        success: false,
        ok: false,
        outcome: 'failed',
        error: 'Service changes require transactional storage.',
      });}
  logger.error(fallback, { error: error.message });
  return res.status(500).json({ success: false, ok: false, outcome: 'failed', error: fallback });
}

function invalidateConfirmedPackageChange(result) {
  if (!result.changed && !(result.updatedCount > 0)) {return;}
  try {
    require('../routes/suppliers').invalidatePackageCaches();
  } catch (error) {
    // Persistence is already confirmed; a cache failure is not a failed edit.
    logger.warn('Service cache could not be refreshed after confirmed change', error.message);
  }
}

module.exports = {
  strictPackageStorage,
  packageError,
  strictBoolean,
  confirmCreatedPackage,
  confirmPackageEdit,
  confirmPackageFlag,
  confirmPackageFlagBatch,
  packageFailure,
  invalidateConfirmedPackageChange,
  appendVersionHistory,
  writeFlatPackageAudit,
};
