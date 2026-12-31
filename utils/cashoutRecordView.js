'use strict';

const SUMMARY_FIELDS = [
  'id',
  'method',
  'denominationGbp',
  'pointsHeld',
  'status',
  'createdAt',
  'updatedAt',
  'approvedAt',
  'rejectedAt',
  'processingAt',
  'deliveredAt',
];
const ADMIN_FIELDS = [
  'partnerId',
  'partnerUserId',
  'fraudRiskLevel',
  'fraudRiskScore',
  'fraudReviewRequired',
  'fraudReviewedAt',
  'reconciliationStatus',
  'reconciledAt',
  'reconciliationRecoveryState',
  'reconciledBy',
];
const CASE_FIELDS = [
  'partnerMessage',
  'adminResponseMessage',
  'adminInternalNotes',
  'holdTxnId',
  'finalRedeemTxnId',
  'finalRedeemReversalTxnId',
  'adminUserIdApproved',
  'pointsPerGbpSnapshot',
  'reconciliationReviewNote',
];
const STATUS = new Set(['submitted', 'approved', 'rejected', 'processing', 'delivered']);
const POLICY_CODES = new Set([
  'PARTNER_PROGRAMME_PAUSED',
  'PARTNER_CASHOUTS_PAUSED',
  'PARTNER_CASHOUT_PARTNER_NOT_ACTIVE',
  'PARTNER_CASHOUT_IDENTITY_REJECTED',
  'PARTNER_CASHOUT_IDENTITY_REVIEW_REQUIRED',
  'PARTNER_CASHOUT_IDENTITY_REVIEW_EXPIRED',
  'PARTNER_CASHOUT_IDENTITY_CHANGED',
  'PARTNER_CASHOUT_EMAIL_UNVERIFIED',
  'PARTNER_CASHOUT_IDENTITY_MISSING',
  'PARTNER_CASHOUT_AMOUNT_INVALID',
  'PARTNER_CASHOUT_SINGLE_LIMIT',
  'PARTNER_CASHOUT_FIRST_LIMIT',
  'PARTNER_CASHOUT_OPEN_REQUEST_LIMIT',
  'PARTNER_CASHOUT_LIMIT_REACHED',
  'PARTNER_CASHOUT_RECONCILIATION_FAILED',
  'PARTNER_CASHOUT_24H_LIMIT',
  'PARTNER_CASHOUT_30D_LIMIT',
  'PARTNER_CASHOUT_STORAGE_UNAVAILABLE',
  'PARTNER_CASHOUT_LOCK_STORAGE_UNAVAILABLE',
]);
const pick = (record, fields) =>
  Object.fromEntries(
    fields.filter(key => Object.hasOwn(record || {}, key)).map(key => [key, record[key]])
  );
const hasNote = value => typeof value === 'string' && Boolean(value.trim());

function deliveryEvidence(details) {
  // Fulfilment evidence belongs to the selected staff case, not the queue or partner history.
  const result = {};
  for (const key of ['code', 'reference', 'last4']) {
    if (typeof details?.[key] === 'string' && details[key].trim()) {
      result[key] = details[key];
    }
  }
  return Object.keys(result).length ? result : null;
}

function adminCashoutSummary(record) {
  return {
    ...pick(record, [...SUMMARY_FIELDS, ...ADMIN_FIELDS]),
    // Keep the actual reconciliation state and issue codes for safety review, not raw evidence.
    reconciliationIssues: Array.isArray(record.reconciliationIssues)
      ? record.reconciliationIssues
          .map(item => ({ code: item?.code }))
          .filter(item => typeof item.code === 'string')
      : [],
    fraudSummary: {
      riskLevel: record.fraudRiskLevel || 'not_assessed',
      riskScore: record.fraudRiskScore ?? null,
      reviewRequired: record.fraudReviewRequired === true,
      reviewedAt: record.fraudReviewedAt || null,
    },
    deliveryEvidenceProvided: Boolean(deliveryEvidence(record.deliveryDetails)),
    responseMessageRecorded: hasNote(record.adminResponseMessage),
    internalNotesRecorded: hasNote(record.adminInternalNotes),
  };
}

function adminCashoutCase(record, partner) {
  return {
    ...adminCashoutSummary(record),
    ...pick(record, CASE_FIELDS),
    deliveryDetails: deliveryEvidence(record.deliveryDetails),
    // The current identity review belongs to this partner only. An explicitly
    // conflicting owner identity is not evidence for the selected request.
    cashoutIdentityReviewNote:
      partner?.id === record.partnerId &&
      (!partner.userId || !record.partnerUserId || partner.userId === record.partnerUserId) &&
      hasNote(partner.cashoutIdentityReviewNote)
        ? partner.cashoutIdentityReviewNote
        : null,
  };
}

function adminCashoutReceipt(record) {
  return {
    ...adminCashoutSummary(record),
    ...pick(record, ['holdTxnId', 'finalRedeemTxnId', 'finalRedeemReversalTxnId']),
  };
}

function partnerCashoutView(record) {
  return {
    ...pick(record, SUMMARY_FIELDS),
    ...pick(record, ['partnerMessage', 'adminResponseMessage']),
  };
}

function opsEventView(event) {
  const details = event.details || {};
  const data = {};
  for (const key of ['fromStatus', 'toStatus', 'targetStatus']) {
    if (STATUS.has(details[key])) {
      data[key] = details[key];
    }
  }
  if (STATUS.has(details.status) || ['pending', 'verified'].includes(details.status)) {
    data.status = details.status;
  }
  for (const key of ['httpStatus', 'denominationGbp']) {
    if (typeof details[key] === 'number' && Number.isFinite(details[key])) {
      data[key] = details[key];
    }
  }
  for (const key of ['ok', 'programmePaused', 'cashoutsPaused']) {
    if (typeof details[key] === 'boolean') {
      data[key] = details[key];
    }
  }
  if (typeof details.recoveryState === 'string' && /^[a-z_]{1,64}$/.test(details.recoveryState)) {
    data.recoveryState = details.recoveryState;
  }
  for (const key of ['issueCodes', 'limitViolations']) {
    if (Array.isArray(details[key])) {
      data[key] = details[key].filter(
        value =>
          typeof value === 'string' && /^(?:PARTNER_CASHOUT|CASHOUT)_[A-Z0-9_]{1,75}$/.test(value)
      );
    }
  }
  return {
    ...pick(event, ['id', 'action', 'phase', 'requestId', 'partnerId', 'adminUserId', 'createdAt']),
    reason:
      event.action === 'cashout_submission_blocked' && POLICY_CODES.has(event.reason)
        ? event.reason
        : null,
    reasonRecorded: event.reasonRecorded === true || hasNote(event.reason),
    details: data,
  };
}

module.exports = {
  adminCashoutSummary,
  adminCashoutCase,
  adminCashoutReceipt,
  partnerCashoutView,
  opsEventView,
  deliveryEvidence,
};
