'use strict';

const { isDeepStrictEqual } = require('node:util');
const DEFAULT_MAINTENANCE_MESSAGE = "We're performing scheduled maintenance. We'll be back soon!";
const REVIEWED_DURATIONS = new Set([15, 30, 60, 120, 240, 480, 1440]);

function validTimestamp(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  ) {
    return false;
  }
  const day = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
  return (
    Number.isFinite(day) &&
    new Date(day).toISOString().slice(0, 10) === value.slice(0, 10) &&
    Number.isFinite(Date.parse(value))
  );
}

function validMaintenanceRecord(record) {
  return !(
    !record ||
    typeof record !== 'object' ||
    Array.isArray(record) ||
    typeof record.enabled !== 'boolean' ||
    (record.message !== null && record.message !== undefined && typeof record.message !== 'string')
  );
}

function validMaintenanceTiming(record, duration, expiresAt, updatedAt) {
  return !(
    (duration !== null && (!Number.isSafeInteger(duration) || duration <= 0)) ||
    (expiresAt !== null && !validTimestamp(expiresAt)) ||
    (updatedAt !== null && !validTimestamp(updatedAt)) ||
    (record.enabled && (duration === null) !== (expiresAt === null))
  );
}

// A missing setting in a successfully read singleton is the existing OFF
// default. A malformed stored record is not a confirmed state.
function maintenanceSnapshot(value) {
  const record =
    value === undefined ? { enabled: false, message: DEFAULT_MAINTENANCE_MESSAGE } : value;
  if (!validMaintenanceRecord(record)) {
    return null;
  }
  const rawDuration = record.duration ?? null;
  const duration =
    typeof rawDuration === 'string' && /^\d+$/.test(rawDuration)
      ? Number(rawDuration)
      : rawDuration;
  const expiresAt = record.expiresAt ?? null;
  const updatedAt = record.updatedAt ?? null;
  if (!validMaintenanceTiming(record, duration, expiresAt, updatedAt)) {
    return null;
  }
  return {
    enabled: record.enabled,
    message: record.message ?? '',
    duration,
    expiresAt,
    updatedAt,
  };
}

function validReviewedRequest(current, requested, now) {
  const snapshot = maintenanceSnapshot(current);
  if (!snapshot || !isDeepStrictEqual(requested.reviewedMaintenance, snapshot)) {
    return false;
  }
  if (snapshot.enabled && snapshot.expiresAt !== null && Date.parse(snapshot.expiresAt) <= now) {
    return false;
  }
  if (
    typeof requested.enabled !== 'boolean' ||
    typeof requested.message !== 'string' ||
    (requested.duration !== null && !REVIEWED_DURATIONS.has(requested.duration))
  ) {
    return false;
  }
  const retain = snapshot.enabled && requested.enabled && snapshot.duration === requested.duration;
  return (
    retain === Object.hasOwn(requested, 'retainExpiresAt') &&
    (!retain || requested.retainExpiresAt === snapshot.expiresAt)
  );
}

function retainedMaintenanceDeadline(current, requested, enabled, minutes) {
  const reviewed = requested.retainExpiresAt;
  const existing = current?.expiresAt ?? null;
  const valid =
    reviewed === null || (typeof reviewed === 'string' && Number.isFinite(Date.parse(reviewed)));
  if (
    !valid ||
    enabled !== true ||
    current?.enabled !== true ||
    (current.duration ? Number(current.duration) : null) !== minutes ||
    existing !== reviewed
  ) {
    return { conflict: true };
  }
  // Even an elapsed deadline is still the reviewed deadline, not a fresh timer.
  return { expiresAt: existing };
}

function maintenanceDeadline(current, requested, now = Date.now()) {
  const { enabled, duration } = requested;
  const minutes = duration ? Number(duration) : null;

  if (
    Object.hasOwn(requested, 'reviewedMaintenance') &&
    !validReviewedRequest(current, requested, now)
  ) {
    return { conflict: true };
  }

  if (Object.prototype.hasOwnProperty.call(requested, 'retainExpiresAt')) {
    return retainedMaintenanceDeadline(current, requested, enabled, minutes);
  }

  // Legacy callers and deliberately changed durations retain their existing behavior.
  return {
    expiresAt: enabled && minutes > 0 ? new Date(now + minutes * 60 * 1000).toISOString() : null,
  };
}

module.exports = { maintenanceDeadline, maintenanceSnapshot, DEFAULT_MAINTENANCE_MESSAGE };
