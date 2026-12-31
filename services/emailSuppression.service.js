'use strict';

/**
 * Applies email suppression when Postmark reports a hard bounce, a spam
 * complaint, or a link-tracker unsubscribe. Keeps `users.emailUnsubscribed`
 * and the matching `newsletterSubscribers` row in sync so a bounced or
 * complained address is never re-targeted by a future campaign send.
 */

const dbUnified = require('../db-unified');
const logger = require('../utils/logger');
const { webhookEventKey } = require('./emailLog.service');

const REASON_HARD_BOUNCE = 'hard_bounce';
const REASON_SPAM_COMPLAINT = 'spam_complaint';
const REASON_LINK_UNSUBSCRIBE = 'link_tracker_unsubscribe';

function normaliseEmail(rawEmail) {
  return String(rawEmail || '')
    .trim()
    .toLowerCase();
}

async function suppressEmail(rawEmail, reason, extraUserFields = {}, eventKey = null) {
  const email = normaliseEmail(rawEmail);
  if (!email) {
    return { usersUpdated: false, newsletterUpdated: false };
  }

  const now = new Date().toISOString();

  const strict = { throwOnError: true, requireCurrent: true };
  const receiptId = eventKey ? `postmark:${eventKey}` : null;
  const [usersUpdated, newsletterUpdated] = await dbUnified.withTransaction(
    async () => {
      // Completion and consent changes commit together. Exact completed callbacks
      // never overwrite a deliberate later signup; incomplete effects remain retryable.
      const receipt = receiptId
        ? await dbUnified.findOne('email_webhook_receipts', { id: receiptId }, strict)
        : null;
      if (receipt?.suppressionCompletedAt) {
        return [false, false];
      }
      const users = await dbUnified.read('users', strict);
      const newsletter = await dbUnified.read('newsletterSubscribers', strict);
      if (!Array.isArray(users) || !Array.isArray(newsletter)) {
        throw new Error('Suppression data unavailable.');
      }
      async function suppressRows(collection, rows, updates, applied) {
        let changed = false;
        for (const row of rows) {
          if (normaliseEmail(row.email) !== email || applied(row)) {
            continue;
          }
          const filter = row.id
            ? { id: row.id, email: row.email }
            : row._id
              ? { _id: row._id, email: row.email }
              : { email: row.email };
          const saved = await dbUnified.updateOne(collection, filter, { $set: updates }, strict);
          if (saved !== true) {
            throw new Error('Email suppression receipt not saved.');
          }
          changed = true;
        }
        return changed;
      }
      const newsletterChanged = await suppressRows(
        'newsletterSubscribers',
        newsletter,
        {
          status: 'unsubscribed',
          confirmToken: null,
          confirmTokenExpiry: null,
          unsubscribedAt: now,
          unsubscribedReason: reason,
        },
        row =>
          row.status === 'unsubscribed' &&
          (row.confirmToken === null || row.confirmToken === undefined) &&
          (row.confirmTokenExpiry === null || row.confirmTokenExpiry === undefined)
      );
      const userChanged = await suppressRows(
        'users',
        users,
        {
          emailUnsubscribed: true,
          emailUnsubscribedAt: now,
          emailUnsubscribedReason: reason,
          ...extraUserFields,
        },
        row =>
          row.emailUnsubscribed === true &&
          (reason !== REASON_HARD_BOUNCE || row.emailBounced === true)
      );
      if (receiptId) {
        const completion = { suppressionCompletedAt: now, suppressionReason: reason };
        if (receipt) {
          if (
            (await dbUnified.updateOne(
              'email_webhook_receipts',
              { id: receiptId },
              { $set: completion },
              strict
            )) !== true
          ) {
            throw new Error('Email suppression completion not saved.');
          }
        } else {
          const result = await dbUnified.insertIfAbsent(
            'email_webhook_receipts',
            { id: receiptId },
            {
              id: receiptId,
              eventKey,
              state: 'suppression-effect',
              ...completion,
            }
          );
          if (!result?.inserted || result.document?.suppressionCompletedAt !== now) {
            throw new Error('Email suppression completion not saved.');
          }
        }
      }
      return [userChanged, newsletterChanged];
    },
    {
      requireRollback: true,
      lockCollections: [
        'users',
        'newsletterSubscribers',
        ...(receiptId ? ['email_webhook_receipts'] : []),
      ],
    }
  );

  if (usersUpdated || newsletterUpdated) {
    // `email` and `reason` come from the Postmark webhook payload, so they
    // are passed as structured metadata rather than interpolated into the
    // log message itself — a crafted value can't forge additional log
    // entries this way (CodeQL js/log-injection).
    logger.warn('[email-suppression] Suppressed address', {
      email,
      reason,
      usersUpdated: Boolean(usersUpdated),
      newsletterUpdated: Boolean(newsletterUpdated),
    });
  }

  return { usersUpdated: Boolean(usersUpdated), newsletterUpdated: Boolean(newsletterUpdated) };
}

/**
 * Applies suppression for a normalised Postmark webhook payload — expects
 * RecordType already aliased by routes/postmark-webhook.js's
 * normalizePostmarkPayload (Bounce -> Bounced, SubscriptionChange ->
 * SubscriptionChanged).
 */
function applyWebhookSuppression(payload = {}) {
  const recordType = payload.RecordType || payload.Type;
  const email = payload.Email || payload.Recipient;

  if (recordType === 'Bounced' && payload.Type === 'HardBounce') {
    return suppressEmail(
      email,
      REASON_HARD_BOUNCE,
      {
        emailBounced: true,
        emailBouncedAt: new Date().toISOString(),
        emailBouncedReason: payload.Description || payload.Details || null,
        emailBouncedType: payload.Type,
      },
      webhookEventKey(payload)
    );
  }

  if (recordType === 'SpamComplaint') {
    return suppressEmail(email, REASON_SPAM_COMPLAINT, {}, webhookEventKey(payload));
  }

  if (recordType === 'SubscriptionChanged' && payload.SuppressSending === true) {
    return suppressEmail(email, REASON_LINK_UNSUBSCRIBE, {}, webhookEventKey(payload));
  }

  return { usersUpdated: false, newsletterUpdated: false };
}

module.exports = {
  REASON_HARD_BOUNCE,
  REASON_SPAM_COMPLAINT,
  REASON_LINK_UNSUBSCRIBE,
  suppressEmail,
  applyWebhookSuppression,
};
