'use strict';

const crypto = require('crypto');
const express = require('express');
const logger = require('../utils/logger');
const dbUnified = require('../db-unified');
const emailLogService = require('../services/emailLog.service');
const emailSuppression = require('../services/emailSuppression.service');
const { removeLoadedRouterRoute } = require('../utils/legacyRouterRoute');

const removedLegacyPostmarkRoutes = removeLoadedRouterRoute(
  require.resolve('./webhooks'),
  '/postmark',
  'post'
);
if (removedLegacyPostmarkRoutes > 0) {
  logger.info('[postmark-webhook] Disabled obsolete legacy /postmark handler');
}

const router = express.Router();
const DELIVERY_FAILURE_STATUSES = new Set(['bounced', 'complained', 'suppressed', 'failed']);
const POSTMARK_RECORD_TYPE_ALIASES = {
  Delivery: 'Delivered',
  Bounce: 'Bounced',
  Open: 'Opened',
  Click: 'LinkClicked',
  SubscriptionChange: 'SubscriptionChanged',
};

function hasWebhookCredentials() {
  return !!(process.env.POSTMARK_WEBHOOK_USER && process.env.POSTMARK_WEBHOOK_PASS);
}

function basicAuthValid(req) {
  const auth = req.get('authorization') || '';
  if (!auth.startsWith('Basic ')) {
    return false;
  }
  let decoded = '';
  try {
    decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
  } catch (_err) {
    return false;
  }
  const separator = decoded.indexOf(':');
  if (separator < 0) {
    return false;
  }
  const user = decoded.slice(0, separator);
  const pass = decoded.slice(separator + 1);
  return (
    timingSafeStringEqual(user, process.env.POSTMARK_WEBHOOK_USER) &&
    timingSafeStringEqual(pass, process.env.POSTMARK_WEBHOOK_PASS)
  );
}

function timingSafeStringEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function normalizePostmarkPayload(payload = {}) {
  const recordType = payload.RecordType || payload.Type;
  const normalizedRecordType = POSTMARK_RECORD_TYPE_ALIASES[recordType] || recordType;
  return {
    ...payload,
    RecordType: normalizedRecordType,
  };
}

async function syncReviewRequestDelivery(result, payload = {}) {
  if (!result || !result.matched || !result.id) {
    return false;
  }

  return dbUnified.withTransaction(
    async () => {
      const strict = { throwOnError: true, requireCurrent: true };
      const emailLog = await emailLogService.getLog(result.id);
      if (!emailLog || emailLog.template !== 'review-request') {
        return false;
      }

      let reviewRequest = await dbUnified.findOne(
        'reviewRequests',
        {
          emailLogId: result.id,
        },
        strict
      );
      if (!reviewRequest && emailLog.postmarkMessageId) {
        reviewRequest = await dbUnified.findOne(
          'reviewRequests',
          {
            providerMessageId: emailLog.postmarkMessageId,
          },
          strict
        );
      }
      if (!reviewRequest) {
        return false;
      }

      const eventAt = emailLog.statusEventAt || emailLog.lastEventAt || new Date().toISOString();
      const status = emailLog.status || 'unknown';
      const updates = {
        deliveryStatus: status,
        deliveryUpdatedAt: eventAt,
      };
      // A later-delivered earlier-in-time callback still supplies useful
      // independent evidence without downgrading the strongest state.
      const evidence = Array.isArray(emailLog.events) ? emailLog.events : [];
      function timestampFor(type, fallbackStatus) {
        const latest = evidence
          .filter(event => event.type === type)
          .map(event => event.timestamp)
          .filter(Boolean)
          .sort()
          .at(-1);
        return latest || (status === fallbackStatus ? eventAt : null);
      }
      for (const [type, field, fallbackStatus] of [
        ['Delivered', 'deliveredAt', 'delivered'],
        ['Opened', 'emailOpenedAt', 'opened'],
        ['LinkClicked', 'emailClickedAt', 'clicked'],
      ]) {
        const at = timestampFor(type, fallbackStatus);
        if (at && (!reviewRequest[field] || at >= reviewRequest[field])) {
          updates[field] = at;
        }
      }
      if (['delivered', 'opened', 'clicked'].includes(status)) {
        updates.retryable = false;
      } else if (DELIVERY_FAILURE_STATUSES.has(status)) {
        updates.deliveryFailedAt = eventAt;
        updates.lastError = `Postmark delivery status: ${status}`;
        const bounce = evidence
          .filter(event => event.type === 'Bounced')
          .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))[0];
        const inactive =
          bounce?.details?.bounceInactive ??
          (payload.RecordType === 'Bounced' ? payload.Inactive : undefined);
        updates.retryable = status === 'bounced' && inactive === false;
        if (reviewRequest.status === 'pending' || reviewRequest.status === 'sent') {
          updates.id = `rreq_${crypto.randomUUID()}`;
          updates.status = 'failed';
          updates.failedAt = eventAt;
        }
      }
      if (Object.keys(updates).every(key => updates[key] === reviewRequest[key])) {
        return true;
      }
      const saved = await dbUnified.updateOne(
        'reviewRequests',
        { id: reviewRequest.id },
        {
          $set: updates,
        },
        strict
      );
      if (saved !== true) {
        throw new Error('Review delivery receipt not saved.');
      }
      return true;
    },
    { requireRollback: true, lockCollections: ['email_logs', 'reviewRequests'] }
  );
}

router.post('/postmark', express.json({ limit: '128kb' }), async (req, res) => {
  const isProduction = process.env.NODE_ENV === 'production';
  if (!hasWebhookCredentials()) {
    if (isProduction || process.env.POSTMARK_WEBHOOK_ENABLED === 'true') {
      logger.warn('[postmark-webhook] Credentials missing; rejecting webhook request.');
      return res.status(503).json({ ok: false, error: 'Webhook is not configured.' });
    }
  } else if (!basicAuthValid(req)) {
    return res.status(401).set('WWW-Authenticate', 'Basic realm="Postmark Webhook"').json({
      ok: false,
      error: 'Invalid webhook credentials.',
    });
  }

  const payload = req.body || {};
  const type = payload.RecordType || payload.Type;
  if (!type || typeof payload !== 'object' || Array.isArray(payload)) {
    return res.status(400).json({ ok: false, error: 'Invalid Postmark webhook payload.' });
  }

  const normalizedPayload = normalizePostmarkPayload(payload);

  try {
    let result = await emailLogService.appendWebhookEvent(normalizedPayload);
    // A suppression event can legitimately arrive without a message ID, but
    // an unknown supplied ID may simply have arrived ahead of its send log.
    if (
      result.reason === 'missing_message_id' &&
      normalizedPayload.RecordType === 'SubscriptionChanged'
    ) {
      result = { ...result, ...(await emailLogService.recordStandaloneEvent(normalizedPayload)) };
    }
    result.suppression = await emailSuppression.applyWebhookSuppression(normalizedPayload);
    if (!result.recorded) {
      return res
        .status(503)
        .json({
          ok: false,
          matched: false,
          reason: result.reason || 'unconfirmed',
          suppression: result.suppression,
          reviewRequestUpdated: false,
        });
    }
    result.reviewRequestUpdated = await syncReviewRequestDelivery(result, normalizedPayload);
    return res.json({ ok: true, ...result });
  } catch (err) {
    logger.error('[postmark-webhook] Failed to process webhook:', err.message);
    return res.status(503).json({ ok: false, reason: 'processing_failed' });
  }
});

module.exports = router;
module.exports.normalizePostmarkPayload = normalizePostmarkPayload;
module.exports.syncReviewRequestDelivery = syncReviewRequestDelivery;
