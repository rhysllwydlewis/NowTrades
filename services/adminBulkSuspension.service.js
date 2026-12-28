'use strict';

const db = require('../db-unified');
const { auditLog } = require('../middleware/audit');
const { protectedAccountReason, accountWriteProof } = require('../utils/adminAccountSafety');
const { dropLiveSessions, suspensionHasExpired } = require('../utils/accountRestriction');
const logger = require('../utils/logger');

const MAX_DURATION_MS = 365 * 86400000;
const MAX_ACCOUNTS = 500;

function parseSuspensionDuration(text) {
  if (text === undefined || text === null || text === '') {
    return { duration: null, expiresAt: null };
  }
  if (typeof text !== 'string' || text.length > 60) {
    return null;
  }
  const clean = text.trim().toLowerCase();
  if (!clean) {
    return { duration: null, expiresAt: null };
  }
  const matcher = /(\d{1,6})\s*(days?|d|hours?|h|minutes?|mins?|m)(?:\s*|$)/gu;
  let consumed = 0;
  let milliseconds = 0;
  for (const match of clean.matchAll(matcher)) {
    if (match.index !== consumed) {
      return null;
    }
    consumed += match[0].length;
    const value = Number(match[1]);
    const unit = match[2][0];
    const factor = unit === 'd' ? 86400000 : unit === 'h' ? 3600000 : 60000;
    milliseconds += value * factor;
  }
  if (consumed !== clean.length || milliseconds <= 0 || milliseconds > MAX_DURATION_MS) {
    return null;
  }
  return { duration: clean, expiresAt: new Date(Date.now() + milliseconds).toISOString() };
}

function identifier(user) {
  return user?.id || (user?._id ? String(user._id) : null);
}

function resultSummary(totalRequested) {
  return {
    updated: 0,
    alreadyDone: 0,
    skippedProtected: 0,
    notFound: 0,
    failed: 0,
    disconnectFailures: 0,
    totalRequested,
    skipped: [],
  };
}

async function applyBulkSuspension(req, res) {
  const { userIds, suspended = true, reason, duration } = req.body || {};
  if (
    !Array.isArray(userIds) ||
    !userIds.length ||
    userIds.length > MAX_ACCOUNTS ||
    userIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 128)
  ) {
    return res.status(400).json({ error: 'Supply 1–500 valid user identifiers.' });
  }
  if (
    typeof suspended !== 'boolean' ||
    (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > 500))
  ) {
    return res
      .status(400)
      .json({ error: 'Supply a boolean suspension state and a reason of at most 500 characters.' });
  }
  const timing = suspended
    ? parseSuspensionDuration(duration)
    : { duration: null, expiresAt: null };
  if (!timing) {
    return res
      .status(400)
      .json({ error: 'Suspension duration must be a valid period up to 365 days.' });
  }
  const ids = [...new Set(userIds)];
  try {
    const users = await db.read('users', { throwOnError: true });
    if (!Array.isArray(users)) {
      return res.status(503).json({ error: 'Unable to verify requested accounts.' });
    }
    const byId = new Map(users.map(user => [identifier(user), user]));
    const result = resultSummary(ids.length);
    const now = new Date().toISOString();
    const changes = {
      suspended,
      suspendedAt: suspended ? now : null,
      suspendedBy: suspended ? req.user.id : null,
      suspensionReason: suspended ? reason?.trim() || 'Bulk suspension' : null,
      suspensionDuration: timing.duration,
      suspensionExpiresAt: timing.expiresAt,
      suspendedUntil: timing.expiresAt,
      suspendedReason: null,
      updatedAt: now,
    };
    for (const id of ids) {
      const user = byId.get(id);
      if (!user) {
        result.notFound += 1;
        result.skipped.push({ id, reason: 'not_found' });
        continue;
      }
      if (protectedAccountReason(user, req.user)) {
        result.skippedProtected += 1;
        result.skipped.push({ id, reason: 'protected_account' });
        continue;
      }
      const alreadySuspended = user.suspended === true && !suspensionHasExpired(user);
      if ((suspended && alreadySuspended) || (!suspended && user.suspended !== true)) {
        result.alreadyDone += 1;
        continue;
      }
      let saved;
      try {
        saved = await db.updateOne(
          'users',
          accountWriteProof(user, [
            'suspended',
            'suspendedAt',
            'suspensionExpiresAt',
            'suspendedUntil',
          ]),
          { $set: changes },
          { throwOnError: true }
        );
      } catch {
        saved = false;
      }
      if (saved !== true) {
        result.failed += 1;
        result.skipped.push({ id, reason: 'not_saved' });
        continue;
      }
      result.updated += 1;
      if (suspended && user.id) {
        try {
          dropLiveSessions(user.id);
        } catch {
          result.disconnectFailures += 1;
          logger.warn('A saved suspension could not immediately disconnect its live session');
        }
      }
    }
    await auditLog({
      adminId: req.user.id,
      adminEmail: req.user.email,
      action: suspended ? 'BULK_USERS_SUSPENDED' : 'BULK_USERS_UNSUSPENDED',
      targetType: 'users',
      targetId: 'bulk',
      details: {
        ...result,
        count: result.updated,
        userIds: ids,
        reason: changes.suspensionReason,
        duration: timing.duration,
      },
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });
    const verb = suspended ? 'suspended' : 'unsuspended';
    const savedMessage = result.failed
      ? `${result.updated} account(s) ${verb}; ${result.failed} account(s) could not be saved. Refresh and retry.`
      : `Successfully ${verb} ${result.updated} user(s)`;
    const message = result.disconnectFailures
      ? `${savedMessage}. ${result.disconnectFailures} live session(s) could not be disconnected immediately.`
      : savedMessage;
    const partial = result.failed > 0 || result.disconnectFailures > 0;
    return res.status(partial ? (result.updated ? 207 : 409) : 200).json({
      success: !partial,
      ...(result.failed && result.updated === 0 ? { error: message } : {}),
      message,
      ...result,
      count: result.updated,
      updatedCount: result.updated,
    });
  } catch (error) {
    logger.error('Bulk account suspension failed:', error.message);
    return res.status(500).json({ error: 'Failed to verify or update account suspension.' });
  }
}

module.exports = { applyBulkSuspension, parseSuspensionDuration };
