'use strict';

const { reportSummary } = require('../utils/reportEvidence');

const strict = { throwOnError: true, requireCurrent: true };
const openStatuses = new Set(['pending', 'reviewing', 'open']);

function decisionError(status, message) {
  throw Object.assign(new Error(message), { status, reportDecision: true });
}

function currentRevision(report) {
  if (report.updatedAt === null || report.updatedAt === undefined) {
    return null;
  }
  const revision = reportSummary(report).updatedAt;
  if (!revision) {
    decisionError(409, 'The case revision could not be confirmed. Reload and review it.');
  }
  return revision;
}

function nextRevision(previous) {
  return new Date(Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0)).toISOString();
}

function exact(value) {
  return value === undefined ? { $exists: false } : value;
}

function sameDecision(record, update) {
  return record && Object.entries(update).every(([field, value]) => record[field] === value);
}

/**
 * Close an existing report once using its reviewed status and revision.
 * No target moderation, account action or notice is performed: this records
 * the case decision and its audit in the same required transaction.
 */
async function recordReportDecision({
  db, auditLog, auditAction, id, expectedStatus, expectedUpdatedAt, changes, actor,
}) {
  return await db.withTransaction(async () => {
    const read = () => db.findOne('reports', { id }, strict);
    const report = await read();
    if (!report) {
      decisionError(404, 'Report not found');
    }
    const previous = currentRevision(report);
    if (!openStatuses.has(report.status) ||
        expectedStatus !== report.status ||
        expectedUpdatedAt !== previous) {
      decisionError(409, 'Report changed or is already decided. Reload and review the current case.');
    }

    const now = nextRevision(previous);
    const update = {
      ...changes,
      resolvedBy: actor.id,
      resolvedByEmail: actor.email,
      resolvedAt: now,
      updatedAt: now,
    };
    const saved = await db.updateOne(
      'reports',
      { id, status: report.status, updatedAt: exact(report.updatedAt) },
      { $set: update },
      strict
    );
    if (saved !== true) {
      const current = await read();
      if (!current || current.status !== report.status || currentRevision(current) !== previous) {
        decisionError(409, 'Report changed or is already decided. Reload and review the current case.');
      }
      decisionError(503, 'Report decision could not be confirmed. Reload and review the current case.');
    }

    const confirmed = await read();
    if (!sameDecision(confirmed, update)) {
      decisionError(503, 'Report decision could not be confirmed. Reload and review the current case.');
    }
    const auditEntry = {
      adminId: actor.id,
      adminEmail: actor.email,
      action: auditAction,
      targetType: 'report',
      targetId: id,
      details: {
        reportType: report.type,
        targetId: report.targetId,
        previousStatus: report.status,
        previousUpdatedAt: previous,
        decisionUpdatedAt: now,
        resolution: update.resolution,
        action: update.action,
        notes: update.resolutionNotes,
      },
    };
    const history = await auditLog(auditEntry);
    const persistedAudit =
      typeof history?.id === 'string' && history.id
        ? await db.findOne('audit_logs', { id: history.id }, strict)
        : null;
    if (
      !persistedAudit ||
      persistedAudit.id !== history.id ||
      !sameDecision(persistedAudit, {
        adminId: auditEntry.adminId,
        adminEmail: auditEntry.adminEmail,
        action: auditEntry.action,
        targetType: auditEntry.targetType,
        targetId: auditEntry.targetId,
      }) ||
      !sameDecision(persistedAudit.details, auditEntry.details)
    ) {
      decisionError(503, 'Report decision audit could not be confirmed. Reload and review the current case.');
    }
    return reportSummary(confirmed);
  }, { requireRollback: true, lockCollections: ['reports', 'audit_logs'] });
}

module.exports = { recordReportDecision };
