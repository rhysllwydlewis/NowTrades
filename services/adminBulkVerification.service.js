'use strict';

const db = require('../db-unified');
const { auditLog, AUDIT_ACTIONS } = require('../middleware/audit');
const { protectedAccountReason, accountWriteProof } = require('../utils/adminAccountSafety');
const { canResendVerification, canCorrectLocalEmail } = require('./userProvenance.service');
const validator = require('validator');
const logger = require('../utils/logger');

function eligibleForManualVerification(user) {
  return Boolean(
    user &&
    canCorrectLocalEmail(user) &&
    typeof user.email === 'string' &&
    validator.isEmail(user.email) &&
    canResendVerification(user)
  );
}

/** Preserve the distinction between administrator-approved verification and an
 * actual email-provider proof, and invalidate obsolete verification links. */
function manuallyVerify(user, actor, reason = 'Manually verified by admin') {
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

const { commitAuditedChange } = require('./adminAuditedChange.service');
const { accountIds, applyAccountBatch } = require('./adminAccountBatch.service');

function verificationOutcome(user) {
  if (user.verified === true || user.emailVerified === true) {
    return ['alreadyDone'];
  }
  return eligibleForManualVerification(user) ? null : ['ineligible', 'ineligible_account'];
}

async function applyBulkVerification(req, res) {
  const ids = accountIds(req.body?.userIds);
  if (!ids) {
    return res.status(400).json({ error: 'Supply 1–500 valid user identifiers.' });
  }
  try {
    const save = user => manuallyVerify(user, req.user, 'Bulk manually verified by admin');
    const { result } = await commitAuditedChange(
      () => applyAccountBatch(ids, req.user, verificationOutcome, save, { ineligible: 0 }),
      ({ result: counts }) =>
        auditLog({
          adminId: req.user.id,
          adminEmail: req.user.email,
          action: 'BULK_USERS_VERIFIED',
          targetType: 'users',
          targetId: 'bulk',
          details: {
            ...counts,
            userIds: ids,
            verifiedCount: counts.updated,
            alreadyVerifiedCount: counts.alreadyDone,
          },
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
        })
    );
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
    return res
      .status(error.status || 500)
      .json({ error: 'Failed to verify or update account records.' });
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
    const changed = await commitAuditedChange(
      async () => (await manuallyVerify(user, req.user)) === true,
      () =>
        auditLog({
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
        })
    );
    if (!changed) {
      return res
        .status(409)
        .json({ error: 'Account changed or could not be saved. Refresh and retry.' });
    }

    return res.json({
      success: true,
      message: 'User verified successfully',
      user: { id: user.id, email: user.email, verified: true },
    });
  } catch (error) {
    logger.error('Manual account verification failed:', error.message);
    return res.status(error.status || 500).json({ error: 'Failed to verify account' });
  }
}

module.exports = {
  applyBulkVerification,
  applyManualVerification,
  eligibleForManualVerification,
  manuallyVerify,
};
