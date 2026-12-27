'use strict';

// Operations are private review records. Neither rule approval nor access review
// changes eligibility rules, login privileges, a registry balance or a payout.
const { randomUUID } = require('crypto');
const OPS_FIELDS = Object.freeze({
  SUBMIT_ORG_REVIEW: [
    'orgId',
    'reference',
    'notes',
    'legalChecked',
    'eligibilityChecked',
    'authorityChecked',
  ],
  REQUEST_ORG_EVIDENCE: ['orgId', 'requestedEvidence', 'responseDeadline'],
  HOLD_ORG: ['orgId', 'reason'],
  CREATE_RULE_DRAFT: ['version', 'schemeYear', 'summary', 'sourceUrl'],
  SUBMIT_RULE_DRAFT: ['ruleId'],
  REVIEW_RULE_DRAFT: ['ruleId', 'approved', 'notes'],
  REQUEST_STAFF_ACCESS: ['staffId', 'scope', 'reason'],
  REVIEW_STAFF_ACCESS: ['accessId', 'approved', 'notes'],
  ASSIGN_CASE: ['caseId'],
  REFER_CASE: ['caseId', 'reference', 'notes'],
  MARK_ADMIN_NOTIFICATION_READ: ['notificationId'],
  RECORD_REPORT_EXPORT: ['report'],
  RECORD_EVIDENCE_VIEW: ['dealId', 'side'],
});
const SCOPES = {
  SUBMIT_ORG_REVIEW: 'verify',
  REQUEST_ORG_EVIDENCE: 'verify',
  HOLD_ORG: 'verify',
  CREATE_RULE_DRAFT: 'rules',
  SUBMIT_RULE_DRAFT: 'rules',
  REVIEW_RULE_DRAFT: 'rules',
  REQUEST_STAFF_ACCESS: 'access',
  REVIEW_STAFF_ACCESS: 'access',
  ASSIGN_CASE: 'support',
  REFER_CASE: 'support',
  MARK_ADMIN_NOTIFICATION_READ: 'audit',
  RECORD_EVIDENCE_VIEW: 'review',
};
const hasScope = (actor, scope) =>
  actor?.role === 'admin' && Array.isArray(actor.scopes) && actor.scopes.includes(scope);
function requireScope(actor, scope) {
  if (!hasScope(actor, scope)) {
    fail('FORBIDDEN', 'This action is outside your operational scope.', 403);
  }
}
const STAFF_SCOPES = [
  'Verification review',
  'Private matching',
  'Deal review',
  'Reconciliation',
  'Commission reporting',
  'Support',
  'Audit',
  'Scheme rules',
  'Staff access reviews',
];
function fail(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  error.statusCode = status;
  throw error;
}
function string(value, name, max = 220) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > max ||
    Array.from(value).some(character => {
      const characterCode = character.charCodeAt(0);
      return characterCode === 127 || (characterCode < 32 && ![9, 10, 13].includes(characterCode));
    })
  ) {
    fail('INVALID_INPUT', `Enter a valid ${name} (up to ${max} characters).`);
  }
  return value.trim();
}
const values = collection =>
  Array.isArray(collection) ? collection : Object.values(collection || {});
const allOrgs = state => values(state?.organisations || state?.orgs);
const find = (list, id) => values(list).find(item => item.id === id);
function requireAdmin(actor) {
  if (!actor?.id || actor.role !== 'admin') {
    fail('FORBIDDEN', 'Restricted to Exchange operations staff.', 403);
  }
}
function orgFor(state, actor, id) {
  const org = find(allOrgs(state), id);
  if (!org) {
    fail('NOT_FOUND', 'Organisation not found.', 404);
  }
  if (
    id === actor.orgId ||
    org.ownerId === actor.id ||
    org.applicantId === actor.id ||
    org.createdBy === actor.id ||
    org.submittedBy === actor.id
  ) {
    fail('CONFLICT_OF_INTEREST', 'You cannot review your own organisation.', 403);
  }
  return org;
}
function shape(extras) {
  return {
    reviews: [],
    rules: [],
    accessRequests: [],
    caseActions: [],
    events: [],
    read: [],
    ...extras?.gov,
  };
}
function event(gov, actor, type, reference, now) {
  gov.events.push({
    id: randomUUID(),
    type,
    reference,
    actorId: actor.id,
    createdAt: now,
    result: 'Recorded',
  });
}
function readyReview(extras, id) {
  return shape(extras).reviews.find(r => r.orgId === id);
}
function assertOrgApproval(extras, actor, orgId) {
  requireAdmin(actor);
  requireScope(actor, 'verify');
  const review = readyReview(extras, orgId);
  if (review?.status !== 'awaiting_approval') {
    fail('REVIEW_REQUIRED', 'A documented first review is required.', 409);
  }
  if (orgId === actor.orgId || review.reviewerId === actor.id) {
    fail(
      'SEPARATE_REVIEW_REQUIRED',
      'A different, unaffiliated officer must confirm this review.',
      403
    );
  }
}
function recordOrgDecision(extras, actor, payload, now) {
  const gov = structuredClone(shape(extras)),
    row = gov.reviews.find(r => r.orgId === payload.orgId);
  if (row) {
    row.status = payload.approved ? 'approved' : 'rejected';
    row.blocked = !payload.approved;
    row.decidedBy = actor.id;
    row.updatedAt = now;
  }
  event(
    gov,
    actor,
    payload.approved ? 'ORG_APPROVAL_RECORDED' : 'ORG_REJECTION_RECORDED',
    payload.orgId,
    now
  );
  return { ...extras, gov };
}
// Block dependent sandbox mutations, but allow dispute, cancellation, evidence
// requests and factual external callbacks; external records are not editable by staff.
function assertOperational(extras, actor, command, state) {
  const type = command.type,
    payload = command.payload || {};
  if (
    ![
      'CREATE_ORDER',
      'EDIT_ORDER',
      'UPDATE_ORDER',
      'REVISE_ORDER',
      'MATCH',
      'ACCEPT_OFFER',
      'COUNTER',
      'COUNTER_OFFER',
      'ACCEPT_TERMS',
      'ACCEPT_QUOTE',
      'CONSENT_INTRO',
      'CONSENT',
      'CONSENT_INTRODUCTION',
      'SIGN',
      'SIGN_CONTRACT',
      'OPEN_ESCROW',
      'RECHECK_HOLDING',
      'SUBMIT_TRANSFER',
      'SUBMIT_EVIDENCE',
      'REVIEW_TRANSFER',
    ].includes(type)
  ) {
    return;
  }
  const involved = new Set([actor?.orgId, payload.orgId]);
  const deal = find(state?.deals, payload.dealId);
  if (deal) {
    [deal.buyer, deal.seller, deal.buyerOrgId, deal.sellerOrgId].forEach(id => involved.add(id));
  }
  for (const id of [payload.orderId, payload.buyOrderId, payload.sellOrderId]) {
    const order = find(state?.orders, id);
    if (order) {
      involved.add(order.orgId);
    }
  }
  if (shape(extras).reviews.some(r => r.blocked && involved.has(r.orgId))) {
    fail(
      'ORGANISATION_ON_HOLD',
      'An organisation requires renewed verification. Trading is on hold.',
      409
    );
  }
}
function orgReviewOperation({ gov, actor, type, payload, nowISO, domainState }) {
  const id = string(payload.orgId, 'organisation reference');
  orgFor(domainState, actor, id);
  const record = gov.reviews.find(review => review.orgId === id) || {
    orgId: id,
    status: 'pending',
    blocked: false,
  };
  if (!gov.reviews.includes(record)) {
    gov.reviews.push(record);
  }
  if (type === 'SUBMIT_ORG_REVIEW') {
    if (record.status === 'awaiting_approval') {
      fail('DUPLICATE_REVIEW', 'This case is already waiting for a second officer.', 409);
    }
    if (
      ![payload.legalChecked, payload.eligibilityChecked, payload.authorityChecked].every(
        value => value === true
      )
    ) {
      fail('CHECKS_REQUIRED', 'Complete all three independent evidence checks.');
    }
    Object.assign(record, {
      status: 'awaiting_approval',
      reviewerId: actor.id,
      notes: string(payload.notes, 'reviewer notes', 1600),
      reference: string(payload.reference, 'evidence reference'),
    });
  } else if (type === 'REQUEST_ORG_EVIDENCE') {
    const deadline = string(payload.responseDeadline, 'response deadline', 10);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(deadline) ||
      Number.isNaN(Date.parse(deadline)) ||
      new Date(deadline).toISOString().slice(0, 10) !== deadline ||
      deadline < nowISO.slice(0, 10)
    ) {
      fail('INVALID_DEADLINE', 'Choose today or a future response date.');
    }
    Object.assign(record, {
      status: 'evidence_requested',
      requestedEvidence: string(payload.requestedEvidence, 'evidence request', 1200),
      responseDeadline: deadline,
      blocked: true,
    });
  } else {
    Object.assign(record, {
      status: 'on_hold',
      holdReason: string(payload.reason, 'reason', 1200),
      blocked: true,
    });
  }
  record.updatedAt = nowISO;
  return { reference: id, record };
}
function officialSource(value) {
  const sourceUrl = string(value, 'official source URL', 500);
  const message = 'Use an official UK government or legislation HTTPS link.';
  const parsed = URL.canParse(sourceUrl) ? new URL(sourceUrl) : null;
  if (
    !parsed ||
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    !(parsed.hostname === 'gov.uk' || parsed.hostname.endsWith('.gov.uk'))
  ) {
    fail('INVALID_SOURCE', message);
  }
  return parsed.href;
}
function createRule({ gov, actor, payload, nowISO }) {
  const version = string(payload.version, 'version', 64);
  if (gov.rules.some(rule => rule.version.toLowerCase() === version.toLowerCase())) {
    fail('DUPLICATE_VERSION', 'Choose a new version identifier.', 409);
  }
  const schemeYear = string(payload.schemeYear, 'scheme year', 9);
  const [startYear, endYear] = schemeYear.split('/');
  const expectedEndYear = String(Number(startYear) + 1);
  if (
    !/^20\d\d\/(\d\d|\d{4})$/.test(schemeYear) ||
    !(endYear === expectedEndYear || endYear === expectedEndYear.slice(-2))
  ) {
    fail('INVALID_VINTAGE', 'Use a scheme year such as 2026/27.');
  }
  const record = {
    id: randomUUID(),
    version,
    schemeYear,
    summary: string(payload.summary, 'change summary', 1600),
    sourceUrl: officialSource(payload.sourceUrl),
    status: 'draft',
    authorId: actor.id,
    createdAt: nowISO,
    updatedAt: nowISO,
  };
  gov.rules.push(record);
  return { reference: record.id, record };
}
function reviewRule({ gov, actor, type, payload, nowISO }) {
  const record = find(gov.rules, payload.ruleId);
  if (!record) {
    fail('NOT_FOUND', 'Draft not found.', 404);
  }
  if (type === 'SUBMIT_RULE_DRAFT') {
    if (record.status !== 'draft' || record.authorId !== actor.id) {
      fail('INVALID_STATE', 'Only the author can submit a draft for review.', 409);
    }
    record.status = 'awaiting_approval';
    record.submittedAt = nowISO;
  } else {
    if (record.status !== 'awaiting_approval' || typeof payload.approved !== 'boolean') {
      fail('INVALID_STATE', 'This rule is not available for a decision.', 409);
    }
    if (record.authorId === actor.id) {
      fail('SEPARATE_REVIEW_REQUIRED', 'A different officer must review this draft.', 403);
    }
    Object.assign(record, {
      status: payload.approved ? 'reviewed_not_active' : 'rejected',
      reviewerId: actor.id,
      reviewNotes: string(payload.notes, 'review notes', 1600),
      reviewedAt: nowISO,
    });
  }
  record.updatedAt = nowISO;
  return { reference: record.id, record };
}
function createAccess({ gov, actor, payload, nowISO }) {
  const staffId = string(payload.staffId, 'staff account identifier', 90);
  if (!STAFF_SCOPES.includes(payload.scope)) {
    fail('INVALID_SCOPE', 'Choose an operational scope.');
  }
  if (
    gov.accessRequests.some(
      request =>
        request.staffId === staffId &&
        request.scope === payload.scope &&
        request.status === 'awaiting_approval'
    )
  ) {
    fail('DUPLICATE_REQUEST', 'A request is already awaiting review.', 409);
  }
  const record = {
    id: randomUUID(),
    staffId,
    scope: payload.scope,
    reason: string(payload.reason, 'reason', 1000),
    status: 'awaiting_approval',
    authorId: actor.id,
    createdAt: nowISO,
  };
  gov.accessRequests.push(record);
  return { reference: record.id, record };
}
function reviewAccess({ gov, actor, payload, nowISO }) {
  const record = find(gov.accessRequests, payload.accessId);
  if (!record) {
    fail('NOT_FOUND', 'Request not found.', 404);
  }
  if (typeof payload.approved !== 'boolean' || record.status !== 'awaiting_approval') {
    fail('INVALID_STATE', 'No review is pending.', 409);
  }
  if ([record.staffId, record.authorId].includes(actor.id)) {
    fail('SEPARATE_REVIEW_REQUIRED', 'An independent officer must review the request.', 403);
  }
  Object.assign(record, {
    status: payload.approved ? 'reviewed_not_granted' : 'rejected',
    reviewerId: actor.id,
    notes: string(payload.notes, 'review notes', 1000),
    updatedAt: nowISO,
  });
  return { reference: record.id, record };
}
function caseOperation({ gov, extras, actor, type, payload, nowISO }) {
  const supportCase = find(extras.cases, payload.caseId);
  if (!supportCase) {
    fail('NOT_FOUND', 'Case not found.', 404);
  }
  if (supportCase.status === 'closed') {
    fail('INVALID_STATE', 'This case is closed.', 409);
  }
  const record = {
    id: randomUUID(),
    caseId: supportCase.id,
    authorId: actor.id,
    createdAt: nowISO,
    type,
  };
  if (type === 'REFER_CASE') {
    Object.assign(record, {
      reference: string(payload.reference, 'external referral reference'),
      notes: string(payload.notes, 'notes', 1200),
    });
  }
  gov.caseActions.push(record);
  return { reference: supportCase.id, record };
}
function reportExport({ actor, payload }) {
  const required = { commission: 'finance', reconciliation: 'escrow', audit: 'audit' };
  if (!Object.hasOwn(required, payload.report)) {
    fail('INVALID_REPORT', 'Unknown report.');
  }
  requireScope(actor, required[payload.report]);
  return { reference: payload.report };
}
function evidenceView({ domainState, payload }) {
  const deal = find(domainState?.deals, payload.dealId);
  if (!deal || !['seller', 'buyer'].includes(payload.side) || !deal.evidence?.[payload.side]) {
    fail('NOT_FOUND', 'Evidence record not found.', 404);
  }
  return { reference: `${deal.id}:${payload.side}` };
}
function markRead(gov, actor, payload) {
  const id = string(payload.notificationId, 'event reference');
  if (!find(gov.events, id)) {
    fail('NOT_FOUND', 'Event not found.', 404);
  }
  if (!gov.read.some(receipt => receipt.eventId === id && receipt.actorId === actor.id)) {
    gov.read.push({ eventId: id, actorId: actor.id });
  }
  return id;
}
const OPERATIONS = Object.freeze({
  SUBMIT_ORG_REVIEW: orgReviewOperation,
  REQUEST_ORG_EVIDENCE: orgReviewOperation,
  HOLD_ORG: orgReviewOperation,
  CREATE_RULE_DRAFT: createRule,
  SUBMIT_RULE_DRAFT: reviewRule,
  REVIEW_RULE_DRAFT: reviewRule,
  REQUEST_STAFF_ACCESS: createAccess,
  REVIEW_STAFF_ACCESS: reviewAccess,
  ASSIGN_CASE: caseOperation,
  REFER_CASE: caseOperation,
  RECORD_REPORT_EXPORT: reportExport,
  RECORD_EVIDENCE_VIEW: evidenceView,
});
function applyOperations(extras, actor, command, nowISO, domainState) {
  const { type, payload = {} } = command;
  if (!Object.hasOwn(OPS_FIELDS, type)) {
    return null;
  }
  requireAdmin(actor);
  if (type !== 'RECORD_REPORT_EXPORT') {
    requireScope(actor, SCOPES[type]);
  }
  const gov = structuredClone(shape(extras));
  if (type === 'MARK_ADMIN_NOTIFICATION_READ') {
    return { extras: { ...extras, gov }, result: { id: markRead(gov, actor, payload) } };
  }
  const { reference, record } = OPERATIONS[type]({
    gov,
    actor,
    type,
    payload,
    nowISO,
    domainState,
    extras,
  });
  event(gov, actor, type, reference, nowISO);
  return {
    extras: { ...extras, gov },
    result: { id: record?.id || reference, status: record?.status || 'recorded' },
  };
}
function projectOperations(extras, actor) {
  const gov = shape(extras);
  if (actor?.role === 'admin') {
    return {
      governance: {
        reviews: hasScope(actor, 'verify') ? gov.reviews : [],
        rules: hasScope(actor, 'rules') ? gov.rules : [],
        accessRequests: hasScope(actor, 'access') ? gov.accessRequests : [],
        caseActions: hasScope(actor, 'support') ? gov.caseActions : [],
        events: hasScope(actor, 'audit') ? gov.events : [],
        read: hasScope(actor, 'audit')
          ? gov.read.filter(r => r.actorId === actor.id).map(r => r.eventId)
          : [],
      },
    };
  }
  const review = actor?.orgId && gov.reviews.find(row => row.orgId === actor.orgId);
  return review
    ? {
        organisationReview: {
          status: review.status,
          ...(review.status === 'evidence_requested'
            ? {
                requestedEvidence: review.requestedEvidence,
                responseDeadline: review.responseDeadline,
              }
            : {}),
        },
      }
    : {};
}
module.exports = {
  OPS_FIELDS,
  applyOperations,
  projectOperations,
  assertOperational,
  assertOrgApproval,
  recordOrgDecision,
};
