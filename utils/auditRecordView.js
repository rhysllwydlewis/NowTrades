'use strict';

// Normalize existing audit shapes without editing the underlying history. Broad readers
// receive selected operational metadata only: request bodies and arbitrary snapshots can
// contain private text and credentials. Full decision reasons are exposed only by the
// separately authorized, single-record detail view.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_NUMBERS = new Set([
  'amount',
  'amountGbp',
  'amountPence',
  'amountMinor',
  'refundAmount',
  'requestedAmount',
  'refundedAmount',
  'pointsHeld',
  'denominationGbp',
  'count',
  'updatedCount',
  'deletedCount',
  'failedCount',
  'skippedCount',
  'unchangedCount',
  'notifiedCount',
  'suppliersTagged',
  'duration',
  'intervalSeconds',
  'delaySeconds',
  'deletedServices',
]);
const SAFE_FLAGS = new Set([
  'approved',
  'verified',
  'featured',
  'enabled',
  'active',
  'suspended',
  'banned',
  'notified',
  'providerConfirmed',
  'internalNotesChanged',
  'responseMessageChanged',
  'repairedLegacyFlags',
  'success',
  'dryRun',
  'force',
]);
const SAFE_LABELS = new Set([
  'status',
  'statusFrom',
  'statusTo',
  'outcome',
  'state',
  'previousStatus',
  'newStatus',
  'category',
  'source',
  'mode',
  'tier',
  'previousTier',
  'newTier',
  'role',
  'previousRole',
  'newRole',
  'duration',
  'endDate',
  'expiresAt',
  'startDate',
  'format',
  'currency',
  'providerStatus',
  'emailStatus',
  'action',
  'targetType',
  'method',
]);
const SAFE_CHANGE_FIELDS = new Set([
  'status',
  'state',
  'role',
  'tier',
  'approved',
  'verified',
  'enabled',
  'suspended',
  'banned',
  'featured',
  'category',
]);
const REASON_LABELS = {
  reason: 'Reason',
  rejectionReason: 'Rejection reason',
  verificationNotes: 'Verification notes',
  suspensionReason: 'Suspension reason',
  banReason: 'Restriction reason',
  resolutionNotes: 'Resolution notes',
  moderationReason: 'Moderation reason',
  refundReason: 'Refund reason',
};

const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
function identifier(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return text(value) || (typeof value?.toHexString === 'function' ? value.toHexString() : null);
}
function dateIso(value) {
  if (typeof value !== 'string' && !(value instanceof Date)) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function auditDateBound(value, bound) {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  const day = value.trim();
  if (DATE_ONLY.test(day)) {
    if (dateIso(day)?.slice(0, 10) !== day) {
      return null;
    }
    return bound === 'end' ? `${day}T23:59:59.999Z` : `${day}T00:00:00.000Z`;
  }
  return dateIso(day);
}
const filterKey = value => text(value)?.toLowerCase() || '';
const safeLabel = value =>
  typeof value === 'string' && value.length <= 100 && /^[\w .:/+-]+$/u.test(value) ? value : null;

function projectActor(entry) {
  const flatId = identifier(entry.adminId) || identifier(entry.actorId);
  const nestedId = identifier(entry.actor?.id);
  const compatible = !flatId || !nestedId || flatId === nestedId;
  return {
    id: flatId || nestedId,
    email:
      text(entry.adminEmail) ||
      text(entry.actorEmail) ||
      (compatible ? text(entry.actor?.email) : null),
    role:
      text(entry.adminRole) ||
      text(entry.actorRole) ||
      (compatible ? text(entry.actor?.role) : null),
  };
}

function projectResource(entry) {
  const flatId = identifier(entry.targetId) || identifier(entry.resourceId);
  const nestedId = identifier(entry.resource?.id);
  const compatible = !flatId || !nestedId || flatId === nestedId;
  return {
    type:
      text(entry.targetType) ||
      text(entry.resourceType) ||
      (compatible ? text(entry.resource?.type) : null),
    id: flatId || nestedId,
  };
}

function projectMetadata(details, action, targetType) {
  const clean = {};
  for (const [key, value] of Object.entries(details || {})) {
    if (SAFE_NUMBERS.has(key) && typeof value === 'number' && Number.isFinite(value)) {
      clean[key] = value;
    } else if (SAFE_FLAGS.has(key) && typeof value === 'boolean') {
      clean[key] = value;
    } else if (SAFE_LABELS.has(key) && safeLabel(value) !== null) {
      clean[key] = value;
    } else if (key === 'mediaTypes' && value && typeof value === 'object') {
      clean[key] = Object.fromEntries(
        ['photos', 'videos']
          .filter(type => typeof value[type] === 'boolean')
          .map(type => [type, value[type]])
      );
    }
  }
  // The partner admin writers use a legacy from/to pair and record actual point balances.
  // Interpret these only for the documented action and resource, never arbitrary snapshots.
  if (
    (action === 'partner_status_changed' && targetType === 'partner') ||
    (action === 'partner_payout_status_changed' && targetType === 'partner_payout')
  ) {
    const from = safeLabel(details?.from);
    const to = safeLabel(details?.to);
    if (from !== null) {
      clean.statusFrom = from;
    }
    if (to !== null) {
      clean.statusTo = to;
    }
  }
  const decisionNumbers =
    action === 'partner_credits_adjusted' && targetType === 'partner'
      ? ['balanceBefore', 'balanceAfter']
      : action === 'partner_payout_status_changed' && targetType === 'partner_payout'
        ? ['payoutPoints', 'payoutValueGbp']
        : [];
  for (const key of decisionNumbers) {
    if (typeof details?.[key] === 'number' && Number.isFinite(details[key])) {
      clean[key] = details[key];
    }
  }
  return clean;
}

function projectChanges(changes) {
  const clean = {};
  for (const key of SAFE_CHANGE_FIELDS) {
    const change = changes?.[key];
    if (!change || typeof change !== 'object') {
      continue;
    }
    const values = {};
    for (const side of ['before', 'after']) {
      const value = change[side];
      if (typeof value === 'boolean' || safeLabel(value) !== null) {
        values[side] = value;
      }
    }
    if (Object.keys(values).length) {
      clean[key] = values;
    }
  }
  return clean;
}

function recordedReasons(entry, action, targetType) {
  const details = entry.details || {};
  const labels = { ...REASON_LABELS };
  if (
    targetType === 'supplier' &&
    [
      'supplier_approved',
      'supplier_rejected',
      'supplier_verified',
      'supplier_approval_revoked',
    ].includes(action)
  ) {
    labels.notes = 'Verification notes';
  } else if (targetType === 'partner' && action === 'partner_credits_adjusted') {
    labels.notes = 'Credit adjustment reason';
  }
  // Never inspect request body, query/params, arbitrary notes, or snapshots.
  return Object.entries(labels).flatMap(([key, label]) =>
    typeof details[key] === 'string' && details[key].trim() ? [{ label, text: details[key] }] : []
  );
}

function normalizeAuditRecord(entry, { includeReason = false } = {}) {
  const actor = projectActor(entry);
  const resource = projectResource(entry);
  const action = filterKey(entry.action);
  const type = filterKey(resource.type);
  const details = projectMetadata(entry.details, action, type);
  const changes = projectChanges(entry.changes);
  const reasons = recordedReasons(entry, action, type);
  const statusFrom = safeLabel(
    details.statusFrom ?? details.previousStatus ?? changes.status?.before ?? changes.state?.before
  );
  const statusTo = safeLabel(
    details.statusTo ?? details.newStatus ?? changes.status?.after ?? changes.state?.after
  );
  const timestamp = dateIso(entry.timestamp) || dateIso(entry.createdAt);
  return {
    id: typeof entry.id === 'number' ? entry.id : identifier(entry.id) || identifier(entry._id),
    adminId: actor.id,
    adminEmail: actor.email,
    actorRole: actor.role,
    actor,
    action: text(entry.action),
    targetType: resource.type,
    targetId: resource.id,
    resource,
    timestamp,
    createdAt: timestamp,
    details,
    changes,
    statusFrom,
    statusTo,
    status:
      statusTo || safeLabel(details.outcome || details.status || details.state || entry.status),
    hasReason: reasons.length > 0,
    ...(includeReason ? { reasons } : {}),
  };
}

function filterNormalizedAuditRecords(entries, filters = {}) {
  const adminId = identifier(filters.adminId ?? filters.actorId);
  const adminEmail = filterKey(filters.adminEmail ?? filters.actorEmail);
  const action = filterKey(filters.action);
  const targetId = identifier(filters.targetId ?? filters.resourceId);
  const targetTypes =
    text(filters.targetType ?? filters.resourceType)
      ?.split(',')
      .map(filterKey)
      .filter(Boolean) || [];
  const from = auditDateBound(filters.startDate, 'start');
  const until = auditDateBound(filters.endDate, 'end');
  return entries
    .filter(entry => entry && typeof entry === 'object')
    .map(entry => normalizeAuditRecord(entry))
    .filter(
      log =>
        (!adminId || log.adminId === adminId) &&
        (!adminEmail || filterKey(log.adminEmail) === adminEmail) &&
        (!action || filterKey(log.action) === action) &&
        (!targetTypes.length || targetTypes.includes(filterKey(log.targetType))) &&
        (!targetId || log.targetId === targetId) &&
        (!from || (log.timestamp && log.timestamp >= from)) &&
        (!until || (log.timestamp && log.timestamp <= until))
    )
    .sort(
      (a, b) =>
        (b.timestamp || '').localeCompare(a.timestamp || '') ||
        String(a.id ?? '').localeCompare(String(b.id ?? ''))
    );
}

module.exports = { normalizeAuditRecord, filterNormalizedAuditRecords, auditDateBound, filterKey };
