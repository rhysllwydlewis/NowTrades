'use strict';

const { createHash } = require('crypto');
const db = require('../db-unified');
const { emailDeliveryOutcome } = require('./emailDeliveryReceipt');

const COLLECTION = 'admin_password_reset_receipts';
const STRICT = { throwOnError: true, requireCurrent: true };
const transact = work =>
  db.withTransaction(work, {
    requireRollback: true,
    lockCollections: ['users', COLLECTION, 'audit_logs'],
  });
const hash = value => createHash('sha256').update(value).digest('hex');
const exact = (row, key) => (Object.hasOwn(row, key) ? row[key] : { $exists: false });
const readUser = id => db.findOne('users', { id }, STRICT);
const readReceipt = id => db.findOne(COLLECTION, { id }, STRICT);
const receiptId = (actorId, userId, requestId) =>
  `admin-reset-${hash(JSON.stringify([actorId, userId, requestId]))}`;
const fail = message => Object.assign(new Error(message), { status: 503 });
const uncertainStatuses = new Set(['dispatching', 'unknown', 'queued']);
const notSentStatuses = new Set(['failed', 'outbox', 'suppressed']);

function isCurrent(user, receipt) {
  return (
    typeof user?.resetToken === 'string' &&
    hash(user.resetToken) === receipt.tokenFingerprint &&
    user.resetTokenExpiresAt === receipt.expiresAt &&
    hash(String(user.email || '')) === receipt.recipientFingerprint &&
    Date.parse(receipt.expiresAt) > Date.now()
  );
}

function validPriorIssuance(user, now = Date.now()) {
  return (
    typeof user?.resetToken === 'string' &&
    user.resetToken.length > 0 &&
    Number.isFinite(Date.parse(user.resetTokenExpiresAt)) &&
    Date.parse(user.resetTokenExpiresAt) > now
  );
}

function unchangedAccount(prior, current) {
  // A concurrent security or identity edit must not resurrect old issuance.
  // The snapshots exist only in the request, never in the durable receipt.
  return [
    'id',
    'email',
    'updatedAt',
    'role',
    'passwordHash',
    'password',
    'passwordChangedAt',
    'accessChangedAt',
    'twoFactorChangedAt',
    'passwordResetRequired',
    'suspended',
    'deleted',
  ].every(key => prior[key] === current[key]);
}

function result(receipt, user, duplicate = false) {
  const current = isCurrent(user, receipt);
  const recorded = receipt.deliveryStatus !== 'dispatching';
  const emailStatus = recorded ? receipt.deliveryStatus : 'unknown';
  const success = emailStatus === 'accepted' && current;
  const labels = {
    accepted: current
      ? 'Password reset issued; email accepted by provider. Delivery is not confirmed.'
      : 'Email was accepted previously, but this reset is no longer current.',
    outbox: 'Outbox only. No password reset email was sent.',
    suppressed: 'Preview suppression. No password reset email was sent.',
    failed: 'Password reset email failed; no usable link was confirmed.',
    queued: 'Password reset email queued; provider acceptance is not confirmed.',
    unknown:
      'Password reset email outcome is unconfirmed. Check the original request before retrying.',
  };
  const priorMessage =
    receipt.previousIssuanceDisposition === 'restored'
      ? ' The previous valid issuance was restored.'
      : receipt.previousIssuanceDisposition === 'not_restored'
        ? ' The previous issuance could not safely be restored. Review the account before issuing another reset.'
        : '';
  return {
    success,
    issuanceRecorded: true,
    issuanceCurrent: current,
    receiptRecorded: recorded,
    emailStatus,
    requestId: receipt.requestId,
    expiresAt: receipt.expiresAt,
    duplicate,
    message: (labels[emailStatus] || labels.unknown) + priorMessage,
    previousIssuanceDisposition: receipt.previousIssuanceDisposition || null,
  };
}

async function reserve({ userId, actorId, requestId, forced, generateToken, auditIssued }) {
  const id = receiptId(actorId, userId, requestId);
  return transact(async () => {
    const user = await readUser(userId);
    if (!user) {
      return { error: 'User not found', status: 404 };
    }
    const previous = await readReceipt(id);
    if (previous) {
      if (previous.forced !== forced) {
        return { error: 'Reset request was used for a different action.', status: 409 };
      }
      return { response: result(previous, user, true) };
    }
    const pending = await db.find(
      COLLECTION,
      { userId, deliveryStatus: { $in: [...uncertainStatuses] } },
      STRICT
    );
    if (pending.some(receipt => isCurrent(user, receipt))) {
      return {
        error:
          'A reset is already issued with an unconfirmed email outcome. Review the original request or wait for its expiry.',
        status: 409,
      };
    }
    if (typeof user.email !== 'string' || !user.email.trim()) {
      return { error: 'The account has no email address.', status: 400 };
    }

    // Keep the established reset credential generation and lifetime. Never
    // store the raw credential in the operation receipt or return it to staff.
    const token = generateToken();
    const issuedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const receipt = {
      id,
      userId,
      actorId,
      requestId,
      forced,
      issuedAt,
      expiresAt,
      tokenFingerprint: hash(token),
      recipientFingerprint: hash(user.email),
      deliveryStatus: 'dispatching',
      hadValidPriorIssuance: validPriorIssuance(user),
    };
    const saved = await db.updateOne(
      'users',
      {
        id: userId,
        email: user.email,
        resetToken: exact(user, 'resetToken'),
        resetTokenExpiresAt: exact(user, 'resetTokenExpiresAt'),
      },
      { $set: { resetToken: token, resetTokenExpiresAt: expiresAt } },
      STRICT
    );
    if (saved !== true || !isCurrent(await readUser(userId), receipt)) {
      throw fail('Password reset issuance was not confirmed; no email was attempted.');
    }
    const inserted = await db.insertIfAbsent(COLLECTION, { id }, receipt);
    if (!inserted?.inserted || inserted.document?.id !== id) {
      throw fail('Password reset issuance receipt could not be saved; no email was attempted.');
    }
    if (!(await auditIssued(receipt))) {
      throw fail('Password reset audit could not be saved; no email was attempted.');
    }
    return { user, token, receipt };
  });
}

async function confirm({ reservation, outcome, auditDelivery }) {
  return transact(async () => {
    const { receipt } = reservation;
    const recorded = await readReceipt(receipt.id);
    if (!recorded) {
      throw fail('Password reset receipt unavailable.');
    }
    let user = await readUser(receipt.userId);
    if (recorded.deliveryStatus !== 'dispatching') {
      return result(recorded, user, true);
    }
    const current = isCurrent(user, receipt);
    const knownUnsent = notSentStatuses.has(outcome);
    let previousIssuanceDisposition =
      knownUnsent && receipt.hadValidPriorIssuance ? 'not_restored' : null;

    // Do not force reset when delivery failed or was merely suppressed/queued.
    // A known-unsent replacement can restore the immediately preceding valid
    // issuance only while the replacement is still current and the original
    // account/recipient context is unchanged. Previous credential material is
    // held only in the in-flight reservation, never the receipt or audit.
    if (current && (knownUnsent || (receipt.forced && outcome === 'accepted'))) {
      const prior = reservation.user;
      const canRestore =
        knownUnsent &&
        receipt.hadValidPriorIssuance &&
        validPriorIssuance(prior) &&
        unchangedAccount(prior, user);
      const update = knownUnsent
        ? canRestore
          ? {
              $set: {
                resetToken: prior.resetToken,
                resetTokenExpiresAt: prior.resetTokenExpiresAt,
              },
            }
          : { $unset: { resetToken: '', resetTokenExpiresAt: '' } }
        : { $set: { passwordResetRequired: true, updatedAt: new Date().toISOString() } };
      const saved = await db.updateOne(
        'users',
        {
          id: receipt.userId,
          email: user.email,
          resetToken: user.resetToken,
          resetTokenExpiresAt: receipt.expiresAt,
        },
        update,
        STRICT
      );
      if (saved !== true) {
        throw fail('Password reset account outcome could not be confirmed.');
      }
      user = await readUser(receipt.userId);
      const confirmed = knownUnsent
        ? canRestore
          ? user?.resetToken === prior.resetToken &&
            user.resetTokenExpiresAt === prior.resetTokenExpiresAt &&
            unchangedAccount(prior, user)
          : !!user &&
            (user.resetToken === null || user.resetToken === undefined) &&
            (user.resetTokenExpiresAt === null || user.resetTokenExpiresAt === undefined)
        : isCurrent(user, receipt) && user.passwordResetRequired === true;
      if (!confirmed) {
        throw fail('Password reset account outcome could not be confirmed.');
      }
      if (canRestore) {
        previousIssuanceDisposition = 'restored';
      }
    }
    const final = {
      ...recorded,
      deliveryStatus: outcome,
      deliveryRecordedAt: new Date().toISOString(),
      previousIssuanceDisposition,
    };
    const saved = await db.updateOne(
      COLLECTION,
      { id: receipt.id, deliveryStatus: 'dispatching' },
      {
        $set: {
          deliveryStatus: final.deliveryStatus,
          deliveryRecordedAt: final.deliveryRecordedAt,
          previousIssuanceDisposition: final.previousIssuanceDisposition,
        },
      },
      STRICT
    );
    if (saved !== true || !(await auditDelivery(final, isCurrent(user, receipt)))) {
      throw fail('Password reset delivery receipt could not be confirmed.');
    }
    return result(final, user);
  });
}

async function issueAdminPasswordReset(options) {
  const reservation = await reserve(options);
  if (reservation.error || reservation.response) {
    return reservation;
  }
  let outcome;
  try {
    outcome = emailDeliveryOutcome(await options.send(reservation.user, reservation.token));
  } catch (error) {
    outcome = error?.deliveryOutcome === 'failed' ? 'failed' : 'unknown';
  }
  try {
    return {
      response: await confirm({ reservation, outcome, auditDelivery: options.auditDelivery }),
    };
  } catch {
    // Durable reservation fences repeat requests even if receipt persistence
    // failed after provider handoff. Do not report provider acceptance or retry.
    return { response: { ...result(reservation.receipt, null), issuanceCurrent: null } };
  }
}

module.exports = { issueAdminPasswordReset };
