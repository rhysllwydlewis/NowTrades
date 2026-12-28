'use strict';

const db = require('../db-unified');
const { auditLog, AUDIT_ACTIONS } = require('../middleware/audit');
const { protectedAccountReason, accountWriteProof } = require('../utils/adminAccountSafety');
const { canResendVerification, inferSignupMethod } = require('./userProvenance.service');
const validator = require('validator');
const logger = require('../utils/logger');

function eligibleForManualVerification(user) {
  return Boolean(
    user &&
    ['email_password', 'unknown'].includes(inferSignupMethod(user)) &&
    typeof user.email === 'string' &&
    validator.isEmail(user.email) &&
    canResendVerification(user)
  );
}

/** Preserve the distinction between administrator-approved verification and an
 * actual email-provider proof, and invalidate obsolete verification links. */
async function manuallyVerify(user, actor, reason = 'Manually verified by admin') {
  const now = new Date().toISOString();
  return db.updateOne(
    'users',
    accountWriteProof(user, [
      'verified',
      'emailVerified',
      'verificationMethod',
      'signupMethod',
      'authProvider',
      'authProviderIds.google',
      'authProviderIds.facebook',
      'authProviderIds.apple',
      'googleSub',
      'facebookSub',
      'appleSub',
      'passwordHash',
      'verificationToken',
      'emailVerificationToken',
    ]),
    {
      $set: {
        verified: true,
        emailVerified: true,
        verifiedAt: now,
        verificationMethod: 'manual_admin',
        verifiedBy: { type: 'admin', userId: actor.id, reason },
        emailDeliveryStatus: 'not_required',
        verificationToken: null,
        verificationTokenExpiresAt: null,
        emailVerificationToken: null,
        emailVerificationTokenExpiresAt: null,
        updatedAt: now,
      },
    },
    { throwOnError: true }
  );
}

function idFor(user) {
  return user?.id || (user?._id ? String(user._id) : null);
}

async function applyBulkVerification(req, res) {
  const { userIds } = req.body || {};
  if (
    !Array.isArray(userIds) ||
    !userIds.length ||
    userIds.length > 500 ||
    userIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 128)
  ) {
    return res.status(400).json({ error: 'Supply 1–500 valid user identifiers.' });
  }
  const ids = [...new Set(userIds)];
  try {
    const users = await db.read('users', { throwOnError: true });
    if (!Array.isArray(users)) {
      return res.status(503).json({ error: 'Unable to verify requested account records.' });
    }
    const byId = new Map(users.map(user => [idFor(user), user]));
    const result = {
      updated: 0,
      alreadyDone: 0,
      skippedProtected: 0,
      ineligible: 0,
      notFound: 0,
      failed: 0,
      totalRequested: ids.length,
      skipped: [],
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
      if (user.verified === true || user.emailVerified === true) {
        result.alreadyDone += 1;
        continue;
      }
      if (!eligibleForManualVerification(user)) {
        result.ineligible += 1;
        result.skipped.push({ id, reason: 'ineligible_account' });
        continue;
      }
      let saved;
      try {
        saved = await manuallyVerify(user, req.user, 'Bulk manually verified by admin');
      } catch {
        saved = false;
      }
      if (saved !== true) {
        result.failed += 1;
        result.skipped.push({ id, reason: 'not_saved' });
        continue;
      }
      result.updated += 1;
    }
    await auditLog({
      adminId: req.user.id,
      adminEmail: req.user.email,
      action: 'BULK_USERS_VERIFIED',
      targetType: 'users',
      targetId: 'bulk',
      details: {
        ...result,
        userIds: ids,
        verifiedCount: result.updated,
        alreadyVerifiedCount: result.alreadyDone,
      },
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });
    const message = result.failed
      ? `${result.updated} account(s) verified; ${result.failed} could not be saved. Refresh and retry.`
      : `Successfully verified ${result.updated} user(s)`;
    return res.status(result.failed ? (result.updated ? 207 : 409) : 200).json({
      success: result.failed === 0,
      ...(result.failed && result.updated === 0 ? { error: message } : {}),
      message,
      ...result,
      count: result.updated,
      verifiedCount: result.updated,
      alreadyVerifiedCount: result.alreadyDone,
    });
  } catch (error) {
    logger.error('Bulk account verification failed:', error.message);
    return res.status(500).json({ error: 'Failed to verify or update account records.' });
  }
}

async function applyManualVerification(req, res) {
  try {
    const user = await db.findOne('users', { id: req.params.id }, { throwOnError: true });
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    const protectedReason = protectedAccountReason(user, req.user);
    if (protectedReason) {
      return res
        .status(protectedReason === 'self' ? 400 : 403)
        .json({ error: 'This account is protected' });
    }
    if (user.verified === true || user.emailVerified === true) {
      return res.status(400).json({ error: 'User is already verified' });
    }
    if (!eligibleForManualVerification(user)) {
      return res
        .status(400)
        .json({ error: 'Account is not eligible for manual email verification' });
    }
    if ((await manuallyVerify(user, req.user)) !== true) {
      return res
        .status(409)
        .json({ error: 'Account changed or could not be saved. Refresh and retry.' });
    }
    await auditLog({
      adminId: req.user.id,
      adminEmail: req.user.email,
      action: AUDIT_ACTIONS.USER_VERIFIED,
      targetType: 'user',
      targetId: user.id,
      details: {
        email: user.email,
        verificationMethod: 'manual_admin',
        verifiedByType: 'admin',
        adminActorId: req.user.id,
      },
    });
    return res.json({
      success: true,
      message: 'User verified successfully',
      user: { id: user.id, email: user.email, verified: true },
    });
  } catch (error) {
    logger.error('Manual account verification failed:', error.message);
    return res.status(500).json({ error: 'Failed to verify account' });
  }
}

module.exports = {
  applyBulkVerification,
  applyManualVerification,
  eligibleForManualVerification,
  manuallyVerify,
};
