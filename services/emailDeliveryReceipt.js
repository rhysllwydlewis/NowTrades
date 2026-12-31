'use strict';

// Provider acceptance is not delivery. Do not infer a send from an outbox
// identifier or from a resolved promise without provider evidence.
function emailDeliveryOutcome(result) {
  if (
    result?.previewSuppressed ||
    result?.status === 'suppressed' ||
    result?.emailLogStatus === 'suppressed'
  ) {
    return 'suppressed';
  }
  if (result?.deliveryOutcome === 'failed' || result?.deliveryOutcome === 'unknown') {
    return result.deliveryOutcome;
  }
  if (
    result?.status === 'failed' ||
    result?.emailLogStatus === 'failed' ||
    (typeof result?.ErrorCode === 'number' && result.ErrorCode !== 0)
  ) {
    return 'failed';
  }
  if (result?.provider === 'outbox' || result?.status === 'disabled') {
    return result.outboxSaved === false ? 'failed' : 'outbox';
  }
  if (
    result?.provider === 'postmark' &&
    typeof result.PostmarkMessageID === 'string' &&
    result.PostmarkMessageID.trim()
  ) {
    return 'accepted';
  }
  if (result?.status === 'queued' && result.queueJobId) {
    return 'queued';
  }
  return 'unknown';
}

function campaignOutcomeCounts(total = 0) {
  return {
    total,
    accepted: 0,
    delivered: 0,
    queued: 0,
    suppressed: 0,
    outbox: 0,
    failed: 0,
    unknown: 0,
    outboxUnavailable: 0,
  };
}

function describeCampaign(stats) {
  return `${stats.accepted} accepted by provider, ${stats.queued} queued, ${stats.suppressed} suppressed, ${stats.outbox} outbox, ${stats.failed} failed, ${stats.unknown} unconfirmed out of ${stats.total}. Delivery requires callback evidence.${stats.pending ? ` ${stats.pending} recipients still pending; resume the same campaign.` : ''}${stats.claimed ? ` ${stats.claimed} dispatches have no settled receipt and will not be resent automatically.` : ''}${stats.outboxUnavailable ? ` Outbox metadata unavailable for ${stats.outboxUnavailable}.` : ''}`;
}

module.exports = { emailDeliveryOutcome, campaignOutcomeCounts, describeCampaign };
