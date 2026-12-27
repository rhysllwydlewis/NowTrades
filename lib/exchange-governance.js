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
const STAFF_SCOPES = ['Verification review', 'Deal review', 'Reconciliation', 'Support', 'Audit'];
function fail(code, message, status = 400) {
  const e = new Error(message);
  e.code = code;
  e.status = status;
  e.statusCode = status;
  throw e;
}
function string(value, name, max = 220) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > max ||
    Array.from(value).some(c => {
      const n = c.charCodeAt(0);
      return n === 127 || (n < 32 && ![9, 10, 13].includes(n));
    })
  ) {
    fail('INVALID_INPUT', `Enter a valid ${name} (up to ${max} characters).`);
  }
  return value.trim();
}
const values = x => (Array.isArray(x) ? x : Object.values(x || {}));
const allOrgs = state => values(state?.organisations || state?.orgs);
const find = (list, id) => values(list).find(x => x.id === id);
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
function assertOperational(extras, actor, cmd, state) {
  const type = cmd.type,
    p = cmd.payload || {};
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
  const involved = new Set([actor?.orgId, p.orgId]);
  const deal = find(state?.deals, p.dealId);
  if (deal) {
    [deal.buyer, deal.seller, deal.buyerOrgId, deal.sellerOrgId].forEach(id => involved.add(id));
  }
  for (const id of [p.orderId, p.buyOrderId, p.sellOrderId]) {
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
function applyOperations(extras, actor, command, nowISO, domainState) {
  const { type, payload: p = {} } = command;
  if (!Object.hasOwn(OPS_FIELDS, type)) {
    return null;
  }
  requireAdmin(actor);
  if (type !== 'RECORD_REPORT_EXPORT') {
    requireScope(actor, SCOPES[type]);
  }
  const gov = structuredClone(shape(extras));
  let reference;
  let record;
  if (['SUBMIT_ORG_REVIEW', 'REQUEST_ORG_EVIDENCE', 'HOLD_ORG'].includes(type)) {
    const id = string(p.orgId, 'organisation reference');
    orgFor(domainState, actor, id);
    reference = id;
    record = gov.reviews.find(r => r.orgId === id);
    if (!record) {
      record = { orgId: id, status: 'pending', blocked: false };
      gov.reviews.push(record);
    }
    if (type === 'SUBMIT_ORG_REVIEW') {
      if (record.status === 'awaiting_approval') {
        fail('DUPLICATE_REVIEW', 'This case is already waiting for a second officer.', 409);
      }
      if (![p.legalChecked, p.eligibilityChecked, p.authorityChecked].every(x => x === true)) {
        fail('CHECKS_REQUIRED', 'Complete all three independent evidence checks.');
      }
      Object.assign(record, {
        status: 'awaiting_approval',
        reviewerId: actor.id,
        notes: string(p.notes, 'reviewer notes', 1600),
        reference: string(p.reference, 'evidence reference'),
      });
    } else if (type === 'REQUEST_ORG_EVIDENCE') {
      const deadline = string(p.responseDeadline, 'response deadline', 10);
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
        requestedEvidence: string(p.requestedEvidence, 'evidence request', 1200),
        responseDeadline: deadline,
        blocked: true,
      });
    } else {
      Object.assign(record, {
        status: 'on_hold',
        holdReason: string(p.reason, 'reason', 1200),
        blocked: true,
      });
    }
    record.updatedAt = nowISO;
  } else if (type === 'CREATE_RULE_DRAFT') {
    const version = string(p.version, 'version', 64);
    if (gov.rules.some(r => r.version.toLowerCase() === version.toLowerCase())) {
      fail('DUPLICATE_VERSION', 'Choose a new version identifier.', 409);
    }
    const schemeYear = string(p.schemeYear, 'scheme year', 9);
    if (
      !/^20\d\d\/(\d\d|20\d\d)$/.test(schemeYear) ||
      Number(schemeYear.split('/')[1].slice(-2)) !== (Number(schemeYear.slice(0, 4)) + 1) % 100
    ) {
      fail('INVALID_VINTAGE', 'Use a scheme year such as 2026/27.');
    }
    const sourceUrl = string(p.sourceUrl, 'official source URL', 500);
    let parsed;
    try {
      parsed = new URL(sourceUrl);
    } catch {
      fail('INVALID_SOURCE', 'Use an official UK government or legislation HTTPS link.');
    }
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      !(parsed.hostname === 'gov.uk' || parsed.hostname.endsWith('.gov.uk'))
    ) {
      fail('INVALID_SOURCE', 'Use an official UK government or legislation HTTPS link.');
    }
    record = {
      id: randomUUID(),
      version,
      schemeYear,
      summary: string(p.summary, 'change summary', 1600),
      sourceUrl: parsed.href,
      status: 'draft',
      authorId: actor.id,
      createdAt: nowISO,
      updatedAt: nowISO,
    };
    gov.rules.push(record);
    reference = record.id;
  } else if (type === 'SUBMIT_RULE_DRAFT' || type === 'REVIEW_RULE_DRAFT') {
    record = find(gov.rules, p.ruleId);
    if (!record) {
      fail('NOT_FOUND', 'Draft not found.', 404);
    }
    reference = record.id;
    if (type === 'SUBMIT_RULE_DRAFT') {
      if (record.status !== 'draft' || record.authorId !== actor.id) {
        fail('INVALID_STATE', 'Only the author can submit a draft for review.', 409);
      }
      record.status = 'awaiting_approval';
    } else {
      if (record.status !== 'awaiting_approval' || typeof p.approved !== 'boolean') {
        fail('INVALID_STATE', 'This rule is not available for a decision.', 409);
      }
      if (record.authorId === actor.id) {
        fail('SEPARATE_REVIEW_REQUIRED', 'A different officer must review this draft.', 403);
      }
      Object.assign(record, {
        status: p.approved ? 'reviewed_not_active' : 'rejected',
        reviewerId: actor.id,
        reviewNotes: string(p.notes, 'review notes', 1600),
      });
    }
    record.updatedAt = nowISO;
  } else if (type === 'REQUEST_STAFF_ACCESS') {
    const staffId = string(p.staffId, 'staff account identifier', 90);
    if (!STAFF_SCOPES.includes(p.scope)) {
      fail('INVALID_SCOPE', 'Choose an operational scope.');
    }
    if (
      gov.accessRequests.some(
        r => r.staffId === staffId && r.scope === p.scope && r.status === 'awaiting_approval'
      )
    ) {
      fail('DUPLICATE_REQUEST', 'A request is already awaiting review.', 409);
    }
    record = {
      id: randomUUID(),
      staffId,
      scope: p.scope,
      reason: string(p.reason, 'reason', 1000),
      status: 'awaiting_approval',
      authorId: actor.id,
      createdAt: nowISO,
    };
    gov.accessRequests.push(record);
    reference = record.id;
  } else if (type === 'REVIEW_STAFF_ACCESS') {
    record = find(gov.accessRequests, p.accessId);
    if (!record) {
      fail('NOT_FOUND', 'Request not found.', 404);
    }
    if (typeof p.approved !== 'boolean' || record.status !== 'awaiting_approval') {
      fail('INVALID_STATE', 'No review is pending.', 409);
    }
    if ([record.staffId, record.authorId].includes(actor.id)) {
      fail('SEPARATE_REVIEW_REQUIRED', 'An independent officer must review the request.', 403);
    }
    Object.assign(record, {
      status: p.approved ? 'reviewed_not_granted' : 'rejected',
      reviewerId: actor.id,
      notes: string(p.notes, 'review notes', 1000),
      updatedAt: nowISO,
    });
    reference = record.id;
  } else if (type === 'RECORD_REPORT_EXPORT') {
    const required = { commission: 'finance', reconciliation: 'escrow', audit: 'audit' };
    if (!Object.hasOwn(required, p.report)) {
      fail('INVALID_REPORT', 'Unknown report.');
    }
    requireScope(actor, required[p.report]);
    reference = p.report;
  } else if (type === 'RECORD_EVIDENCE_VIEW') {
    const d = find(domainState?.deals, p.dealId);
    if (!d || !['seller', 'buyer'].includes(p.side) || !d.evidence?.[p.side]) {
      fail('NOT_FOUND', 'Evidence record not found.', 404);
    }
    reference = `${d.id}:${p.side}`;
  } else if (type === 'MARK_ADMIN_NOTIFICATION_READ') {
    const id = string(p.notificationId, 'event reference');
    if (!find(gov.events, id)) {
      fail('NOT_FOUND', 'Event not found.', 404);
    }
    if (!gov.read.some(r => r.eventId === id && r.actorId === actor.id)) {
      gov.read.push({ eventId: id, actorId: actor.id });
    }
    return { extras: { ...extras, gov }, result: { id } };
  } else {
    const c = find(extras.cases, p.caseId);
    if (!c) {
      fail('NOT_FOUND', 'Case not found.', 404);
    }
    if (c.status === 'closed') {
      fail('INVALID_STATE', 'This case is closed.', 409);
    }
    reference = c.id;
    record = { id: randomUUID(), caseId: c.id, authorId: actor.id, createdAt: nowISO, type };
    if (type === 'REFER_CASE') {
      Object.assign(record, {
        reference: string(p.reference, 'external referral reference'),
        notes: string(p.notes, 'notes', 1200),
      });
    }
    gov.caseActions.push(record);
  }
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
  const r = actor?.orgId && gov.reviews.find(row => row.orgId === actor.orgId);
  return r
    ? {
        organisationReview: {
          status: r.status,
          ...(r.status === 'evidence_requested'
            ? { requestedEvidence: r.requestedEvidence, responseDeadline: r.responseDeadline }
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
