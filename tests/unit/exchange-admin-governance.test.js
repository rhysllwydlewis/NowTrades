'use strict';
const {
  applyOperations: apply,
  projectOperations: project,
  assertOrgApproval,
  assertOperational,
  recordOrgDecision,
} = require('../../lib/exchange-governance');
const a = {
    id: 'admin-1',
    role: 'admin',
    scopes: ['verify', 'rules', 'access', 'review', 'audit', 'support', 'finance', 'escrow'],
  },
  b = { ...a, id: 'admin-2' },
  day = '2026-12-27T15:30:00.000Z';
const state = {
  organisations: { o: { id: 'o', submittedBy: 'applicant' } },
  orders: { buy: { id: 'buy', orgId: 'o' } },
  deals: { d: { id: 'd', seller: 'o', buyer: 'buyer' } },
};
const go = (x, actor, type, payload) => apply(x, actor, { type, payload }, day, state).extras;
const checks = {
  orgId: 'o',
  reference: 'registry-a',
  notes: 'Verified application.',
  legalChecked: true,
  eligibilityChecked: true,
  authorityChecked: true,
};
test('application review is private and requires two unrelated officers', () => {
  const x = go({}, a, 'SUBMIT_ORG_REVIEW', checks);
  expect(() => assertOrgApproval(x, a, 'o')).toThrow(/different/);
  expect(() => assertOrgApproval(x, b, 'o')).not.toThrow();
  expect(() => go({}, a, 'SUBMIT_ORG_REVIEW', { ...checks, legalChecked: false })).toThrow(/three/);
  expect(() => go({}, { ...a, id: 'applicant' }, 'SUBMIT_ORG_REVIEW', checks)).toThrow(/own/);
  expect(() => go({}, { ...a, scopes: ['audit'] }, 'SUBMIT_ORG_REVIEW', checks)).toThrow(/scope/);
  expect(project(x, { role: 'member', orgId: 'o' })).toEqual({
    organisationReview: { status: 'awaiting_approval' },
  });
  expect(project(x, { role: 'member', orgId: 'other' })).toEqual({});
});
test('review holds freeze dependent operations until separate successful decision', () => {
  const x = go({}, a, 'HOLD_ORG', { orgId: 'o', reason: 'Unreconciled evidence.' });
  for (const [type, payload] of [
    ['MATCH', { buyOrderId: 'buy' }],
    ['COUNTER', { dealId: 'd' }],
    ['REVIEW_TRANSFER', { dealId: 'd' }],
    ['ACCEPT_QUOTE', { dealId: 'd' }],
    ['SUBMIT_EVIDENCE', { dealId: 'd' }],
    ['EDIT_ORDER', { orderId: 'buy' }],
  ]) {
    expect(() => assertOperational(x, b, { type, payload }, state)).toThrow(/hold/);
  }
  expect(() =>
    assertOperational(x, b, { type: 'CANCEL', payload: { dealId: 'd' } }, state)
  ).not.toThrow();
  const review = go(x, a, 'SUBMIT_ORG_REVIEW', checks);
  expect(() =>
    assertOperational(review, b, { type: 'MATCH', payload: { buyOrderId: 'buy' } }, state)
  ).toThrow(/hold/);
  const decided = recordOrgDecision(review, b, { orgId: 'o', approved: true }, day);
  expect(() =>
    assertOperational(decided, b, { type: 'MATCH', payload: { buyOrderId: 'buy' } }, state)
  ).not.toThrow();
});
test('evidence request validates deadline and exposes only its intended message to recipient', () => {
  const payload = {
    orgId: 'o',
    requestedEvidence: 'Please send the appointment record.',
    responseDeadline: '2027-01-04',
  };
  for (const v of ['2020-01-01', '2026-12-55', 'tomorrow']) {
    expect(() => go({}, a, 'REQUEST_ORG_EVIDENCE', { ...payload, responseDeadline: v })).toThrow(
      /date/
    );
  }
  const x = go({}, a, 'REQUEST_ORG_EVIDENCE', payload);
  expect(project(x, { role: 'member', orgId: 'o' }).organisationReview).toEqual({
    status: 'evidence_requested',
    responseDeadline: payload.responseDeadline,
    requestedEvidence: payload.requestedEvidence,
  });
});
test('rule draft source, version and independent inactive review are enforced', () => {
  const p = {
    version: 'CHMM-2027-D1',
    schemeYear: '2027/28',
    sourceUrl: 'https://www.legislation.gov.uk/uksi/2024/1234',
    summary: 'Proposed amendment.',
  };
  const x = go({}, a, 'CREATE_RULE_DRAFT', p);
  expect(() => go(x, a, 'CREATE_RULE_DRAFT', p)).toThrow(/new version/);
  expect(() =>
    go({}, a, 'CREATE_RULE_DRAFT', { ...p, sourceUrl: 'https://unauthorised.example/' })
  ).toThrow(/official/);
  const id = x.gov.rules[0].id;
  expect(() => go({}, a, 'CREATE_RULE_DRAFT', { ...p, schemeYear: '2099/2000' })).toThrow(
    /scheme year/
  );
  const submitted = go(x, a, 'SUBMIT_RULE_DRAFT', { ruleId: id });
  expect(() =>
    go(submitted, a, 'REVIEW_RULE_DRAFT', { ruleId: id, approved: true, notes: 'Read.' })
  ).toThrow(/different/);
  const signed = go(submitted, b, 'REVIEW_RULE_DRAFT', {
    ruleId: id,
    approved: true,
    notes: 'Reviewed; no activation.',
  });
  expect(signed.gov.rules[0].status).toBe('reviewed_not_active');
  expect(signed.gov.rules[0]).toMatchObject({
    createdAt: day,
    submittedAt: day,
    reviewedAt: day,
    reviewerId: b.id,
  });
  expect(state.schemeRule).toBeUndefined();
  expect(project(signed, { ...b, scopes: ['support'] }).governance.rules).toEqual([]);
});
test('access review never grants a privilege or allows self-approval', () => {
  const x = go({}, a, 'REQUEST_STAFF_ACCESS', {
    staffId: 'proposed-user',
    scope: 'Verification review',
    reason: 'Cover reviews.',
  });
  const id = x.gov.accessRequests[0].id;
  for (const actor of [a, { ...b, id: 'proposed-user' }]) {
    expect(() =>
      go(x, actor, 'REVIEW_STAFF_ACCESS', { accessId: id, approved: true, notes: 'checked' })
    ).toThrow(/independent/);
  }
  const decided = go(x, b, 'REVIEW_STAFF_ACCESS', {
    accessId: id,
    approved: true,
    notes: 'checked',
  });
  expect(decided.gov.accessRequests[0].status).toBe('reviewed_not_granted');
  expect(decided.memberships).toBeUndefined();
});
test('support referrals are internal only and restricted to existing open cases', () => {
  const x = { cases: [{ id: 'case-1', status: 'open' }] };
  const owner = go(x, b, 'ASSIGN_CASE', { caseId: 'case-1' });
  const resolved = go(owner, b, 'REFER_CASE', {
    caseId: 'case-1',
    reference: 'REF-1',
    notes: 'Already referred.',
  });
  expect(resolved.gov.caseActions).toHaveLength(2);
  expect(resolved.cases).toEqual(x.cases);
  expect(() => go(x, b, 'ASSIGN_CASE', { caseId: 'missing' })).toThrow(/not found/);
  expect(() =>
    go({ cases: [{ id: 'case-1', status: 'closed' }] }, b, 'ASSIGN_CASE', { caseId: 'case-1' })
  ).toThrow(/closed/);
});
test('access logging is scoped to report or existing evidence', () => {
  expect(() =>
    go({}, { ...a, scopes: ['audit'] }, 'RECORD_REPORT_EXPORT', { report: 'commission' })
  ).toThrow(/scope/);
  expect(go({}, a, 'RECORD_REPORT_EXPORT', { report: 'reconciliation' }).gov.events[0].type).toBe(
    'RECORD_REPORT_EXPORT'
  );
  expect(() => go({}, a, 'RECORD_EVIDENCE_VIEW', { dealId: 'd', side: 'buyer' })).toThrow(
    /not found/
  );
});
test('notification read receipts are personal, scoped and do not duplicate on retry', () => {
  const created = go({}, a, 'RECORD_REPORT_EXPORT', { report: 'audit' });
  const notificationId = created.gov.events[0].id;
  const once = go(created, a, 'MARK_ADMIN_NOTIFICATION_READ', { notificationId });
  const retry = go(once, a, 'MARK_ADMIN_NOTIFICATION_READ', { notificationId });
  expect(retry.gov.read).toHaveLength(1);
  expect(project(retry, a).governance.read).toEqual([notificationId]);
  expect(project(retry, b).governance.read).toEqual([]);
  expect(() =>
    go(retry, { ...b, scopes: ['verify'] }, 'MARK_ADMIN_NOTIFICATION_READ', { notificationId })
  ).toThrow(/scope/);
  expect(created.gov.read).toEqual([]);
});
