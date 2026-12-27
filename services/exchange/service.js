'use strict';

const { randomUUID, createHash } = require('crypto');
const domain = require('../../lib/exchange-domain');
const governance = require('../../lib/exchange-governance');
const uploads = require('./documents');
const availability = require('./availability');

const APPLICATION_FIELDS = [
  'legalName',
  'registryId',
  'eligibility',
  'companyNumber',
  'country',
  'representative',
  'jobTitle',
  'contactEmail',
  'evidenceRef',
];
const APPLICATION_LENGTHS = {
  legalName: 150,
  registryId: 120,
  companyNumber: 20,
  country: 60,
  representative: 120,
  jobTitle: 80,
  contactEmail: 254,
  evidenceRef: 140,
};
const PREFERENCE_KEYS = ['emailUpdates', 'dealUpdates', 'supportUpdates', 'deadlineUpdates'];
const DEFAULT_PREFERENCES = Object.freeze(Object.fromEntries(PREFERENCE_KEYS.map(k => [k, false])));
const INVITATION_LIFE = 7 * 24 * 60 * 60 * 1000;
const PENDING_INVITATION = new Set(['pending-review', 'awaiting-approval']);
const FIELDS = {
  APPLY_ORG: [...APPLICATION_FIELDS, 'privacyConsent'],
  SAVE_APPLICATION_DRAFT: APPLICATION_FIELDS,
  DISCARD_APPLICATION_DRAFT: [],
  WITHDRAW_INVITE: ['inviteId'],
  VERIFY_ORG: ['orgId', 'approved', 'reference'],
  VERIFY_HOLDING: ['orgId', 'schemeYear', 'quantityHalfUnits', 'reference'],
  CREATE_ORDER: [
    'side',
    'schemeYear',
    'quantityHalfUnits',
    'unitPricePence',
    'minLotHalfUnits',
    'expiresAt',
  ],
  EDIT_ORDER: [
    'orderId',
    'schemeYear',
    'quantityHalfUnits',
    'unitPricePence',
    'minLotHalfUnits',
    'expiresAt',
  ],
  WITHDRAW_ORDER: ['orderId'],
  MATCH: ['buyOrderId', 'sellOrderId', 'quantityHalfUnits', 'unitPricePence', 'escrowFeePence'],
  COUNTER: ['dealId', 'unitPricePence', 'termsVersion'],
  ACCEPT_TERMS: ['dealId', 'termsVersion'],
  CONSENT_INTRO: ['dealId', 'termsVersion'],
  SIGN_CONTRACT: ['dealId', 'termsVersion', 'contractHash'],
  ACCEPT_QUOTE: ['dealId', 'termsVersion'],
  OPEN_ESCROW: ['dealId', 'termsVersion'],
  RECHECK_HOLDING: ['dealId', 'reference', 'quantityHalfUnits'],
  SUBMIT_EVIDENCE: [
    'dealId',
    'registryReference',
    'quantityHalfUnits',
    'schemeYear',
    'sellerRegistryId',
    'buyerRegistryId',
    'evidenceRef',
  ],
  REVIEW_TRANSFER: ['dealId', 'reference'],
  DISPUTE: ['dealId', 'reason'],
  CANCEL: ['dealId', 'reason'],
  EXPIRE: ['dealId'],
  UPDATE_ORG_PROFILE: ['contactEmail'],
  INVITE_MEMBER: ['email', 'role'],
  SAVE_OFFER: ['dealId', 'saved'],
  UPDATE_PREFERENCES: PREFERENCE_KEYS,
  OPEN_CASE: ['subject', 'message', 'dealId'],
  REPLY_CASE: ['caseId', 'message'],
  CLOSE_CASE: ['caseId', 'resolution'],
  AUTHORISE_SIGNATORY: ['orgId', 'userId', 'reference'],
  ACCEPT_INVITE: ['inviteId'],
  APPROVE_MEMBER: ['inviteId', 'reference'],
  REQUEST_REFUND: ['dealId', 'reason'],
  REVIEW_UNFUNDED_CLOSURE: ['dealId', 'reference', 'authority', 'reason'],
  ARCHIVE: ['dealId'],
};
const EXTRAS = new Set([
  'SAVE_APPLICATION_DRAFT',
  'DISCARD_APPLICATION_DRAFT',
  'WITHDRAW_INVITE',
  'UPDATE_ORG_PROFILE',
  'INVITE_MEMBER',
  'SAVE_OFFER',
  'UPDATE_PREFERENCES',
  'OPEN_CASE',
  'REPLY_CASE',
  'CLOSE_CASE',
  'AUTHORISE_SIGNATORY',
  'ACCEPT_INVITE',
  'APPROVE_MEMBER',
]);
const MEMBER = new Set([
  'APPLY_ORG',
  'CREATE_ORDER',
  'EDIT_ORDER',
  'WITHDRAW_ORDER',
  'COUNTER',
  'ACCEPT_TERMS',
  'CONSENT_INTRO',
  'SIGN_CONTRACT',
  'ACCEPT_QUOTE',
  'SUBMIT_EVIDENCE',
  'DISPUTE',
  'CANCEL',
  ...EXTRAS,
]);
const ELEVATED = new Set([
  'SAVE_APPLICATION_DRAFT',
  'DISCARD_APPLICATION_DRAFT',
  'WITHDRAW_INVITE',
  'APPLY_ORG',
  'ACCEPT_TERMS',
  'CONSENT_INTRO',
  'SIGN_CONTRACT',
  'ACCEPT_QUOTE',
  'SUBMIT_EVIDENCE',
  'UPDATE_ORG_PROFILE',
  'INVITE_MEMBER',
  'ACCEPT_INVITE',
]);
const fail = (status, code, message) => {
  throw Object.assign(new Error(message), { status, code });
};
function cleanString(value, min, max, label) {
  if (
    typeof value !== 'string' ||
    value.trim().length < min ||
    value.length > max ||
    Array.from(value).some(c => {
      const n = c.charCodeAt(0);
      return n < 9 || (n > 10 && n < 32) || n === 127;
    })
  ) {
    fail(400, 'INVALID_FIELD', `Invalid ${label}.`);
  }
  return value.trim();
}
function email(s) {
  const value = cleanString(s, 3, 254, 'contact email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)) {
    fail(400, 'INVALID_EMAIL', 'Enter a valid email address.');
  }
  return value;
}
function validateApplication(p) {
  // Browser-required fields are not proof that an applicant supplied them.
  const fields = {};
  for (const [name, max] of Object.entries(APPLICATION_LENGTHS)) {
    fields[name] = name === 'contactEmail' ? email(p[name]) : cleanString(p[name], 1, max, name);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:@/-]*$/u.test(fields.evidenceRef)) {
    fail(400, 'INVALID_EVIDENCE_REFERENCE', 'Use an opaque synthetic evidence reference.');
  }
  return fields;
}
function actorFor(extras, identity) {
  const membership = extras.memberships.find(m => m.userId === identity.id);
  if (identity.isStaff && membership) {
    fail(403, 'SEPARATION_REQUIRED', 'Staff and participant accounts must be separate.');
  }
  return {
    id: identity.id,
    role: identity.isStaff ? 'admin' : 'member',
    orgId: identity.isStaff ? null : membership?.orgId || null,
    readOnly: membership?.role === 'auditor',
    membershipRole: membership?.role || null,
    ...(identity.isStaff ? { scopes: identity.scopes || [] } : {}),
    canSign: !identity.isStaff && membership?.canSign === true,
    mfaVerified: identity.mfa === true,
  };
}
function parseCommand(body) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some(k => !['type', 'payload', 'requestId'].includes(k))
  ) {
    fail(400, 'INVALID_COMMAND', 'Expected a command, payload and request ID.');
  }
  const { type, payload, requestId } = body;
  if (
    typeof type !== 'string' ||
    !(Object.hasOwn(FIELDS, type) || Object.hasOwn(governance.OPS_FIELDS, type))
  ) {
    fail(400, 'UNKNOWN_COMMAND', 'Unsupported Exchange action.');
  }
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_:.-]{8,100}$/u.test(requestId)) {
    fail(400, 'INVALID_REQUEST_ID', 'A stable request ID is required.');
  }
  const fields = FIELDS[type] || governance.OPS_FIELDS[type];
  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    Object.keys(payload).some(k => !fields.includes(k))
  ) {
    fail(400, 'INVALID_FIELDS', 'Unexpected fields for this action.');
  }
  for (const v of Object.values(payload)) {
    if (!(
      v === null ||
      typeof v === 'boolean' ||
      (typeof v === 'number' && Number.isSafeInteger(v)) ||
      (typeof v === 'string' && v.length <= 4000)
    )) {
      fail(400, 'INVALID_FIELD', 'Invalid field type or length.');
    }
  }
  return { type, payload, requestId };
}
const hasScope = (a, scope) => a.role === 'admin' && a.scopes.includes(scope);
function domainActor(a) {
  return a.role === 'member' && !a.orgId
    ? { ...a, orgId: `unassigned-${createHash('sha256').update(a.id).digest('hex')}` }
    : a;
}
function visibleCase(c, a) {
  if (a.role === 'admin') {
    return hasScope(a, 'support');
  }
  return c.internal !== true && Boolean((a.orgId && c.orgId === a.orgId) || c.openedBy === a.id);
}
function inviteExpiry(invitation) {
  const created = Date.parse(invitation.createdAt),
    supplied = Date.parse(invitation.expiresAt);
  // Legacy records always expire relative to their original creation time; no
  // client field or later status change can extend the invitation.
  const limit = Number.isFinite(created) ? created + INVITATION_LIFE : 0;
  return Number.isFinite(supplied) ? Math.min(supplied, limit) : limit;
}
function effectiveInvite(invitation, now) {
  const expires = inviteExpiry(invitation);
  return {
    ...invitation,
    expiresAt: new Date(expires).toISOString(),
    status:
      PENDING_INVITATION.has(invitation.status) &&
      expires <= Date.parse(now || new Date().toISOString())
        ? 'expired'
        : invitation.status,
  };
}
function requireLiveInvite(invitation, now) {
  if (effectiveInvite(invitation, now).status === 'expired') {
    fail(
      409,
      'INVITATION_EXPIRED',
      'This invitation has expired. Ask the organisation owner to create a new invitation.'
    );
  }
}
function requireVerifiedOrganisation(data, orgId, now) {
  const org = data.domain.organisations[orgId];
  if (org?.status !== 'VERIFIED' || !(Date.parse(org.verification?.expiresAt) > Date.parse(now))) {
    fail(409, 'UNVERIFIED', 'Active organisation verification required.');
  }
}
function teamMembers(extras, actor) {
  if (!actor.orgId || actor.role !== 'member') {
    return [];
  }
  return extras.memberships
    .filter(m => m.orgId === actor.orgId)
    .map(m => ({
      displayRef: `Member-${createHash('sha256')
        .update(JSON.stringify([m.orgId, m.userId]))
        .digest('hex')
        .slice(0, 8)
        .toUpperCase()}`,
      role: m.role,
      canSign: m.canSign === true,
      self: m.userId === actor.id,
    }));
}
function caseView(extras, incident, actor) {
  const { openedBy, messages, ...safe } = incident;
  const entries = messages.map(m => {
    const label =
      m.actorId === actor.id
        ? 'You'
        : incident.internal === true
          ? 'Exchange support'
          : m.actorId === openedBy
            ? incident.orgId
              ? 'Organisation member'
              : 'Applicant'
            : extras.memberships.some(v => v.userId === m.actorId && v.orgId === incident.orgId)
              ? 'Organisation member'
              : 'Exchange support';
    return actor.role === 'admin'
      ? { ...m, authorLabel: label }
      : { message: m.message, createdAt: m.createdAt, authorLabel: label };
  });
  return actor.role === 'admin'
    ? { ...incident, internal: incident.internal === true, messages: entries }
    : { ...safe, internal: false, messages: entries };
}
function projected(data, actor, now) {
  const d = domain.projectState(data.domain, domainActor(actor), { now }),
    x = data.extras;
  const organisation = (d.organisations || []).find(o => o.id === actor.orgId) || null;
  return {
    ...d,
    ...governance.projectOperations(x, actor),
    mode: 'sandbox',
    integrationStatus: availability.integrationStatus(),
    actor,
    organisation,
    applicationDraft:
      actor.role === 'member' && !actor.orgId
        ? (x.applicationDrafts || []).find(v => v.userId === actor.id)?.value || null
        : null,
    organisationProfile: x.profiles.find(p => p.orgId === actor.orgId) || null,
    profiles: hasScope(actor, 'verify') ? x.profiles : undefined,
    invitations: x.invites
      .filter(
        i =>
          hasScope(actor, 'verify') ||
          (actor.orgId && i.orgId === actor.orgId) ||
          i.claimedBy === actor.id
      )
      .map(i => effectiveInvite(i, now)),
    preferences: {
      ...DEFAULT_PREFERENCES,
      ...x.preferences.find(p => p.userId === actor.id)?.value,
    },
    teamMembers: teamMembers(x, actor),
    cases: x.cases.filter(c => visibleCase(c, actor)).map(c => caseView(x, c, actor)),
    savedOfferIds: x.saved.filter(s => s.userId === actor.id).map(s => s.dealId),
    supportAudit: hasScope(actor, 'audit') ? x.audit : undefined,
    notifications: [
      ...d.deals.map(v => ({
        id: `deal-${v.id}`,
        resourceId: v.id,
        title: `Deal ${v.status.toLowerCase().replaceAll('_', ' ')}`,
        createdAt: v.statusHistory?.at(-1)?.at,
      })),
      ...x.cases
        .filter(c => visibleCase(c, actor))
        .map(c => ({
          id: `case-${c.id}`,
          resourceId: c.id,
          title: c.subject,
          createdAt: c.messages.at(-1)?.createdAt,
        })),
    ].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
    documents: [...documentsFor(d, actor), ...uploads.list(data, actor, now)],
  };
}
function documentsFor(projection, _actor) {
  const docs = [];
  for (const org of projection.organisations) {
    docs.push({
      id: `application-${org.id}`,
      kind: 'application',
      title: 'Organisation application',
      resourceId: org.id,
    });
    for (const [index, holding] of org.holdings.entries()) {
      docs.push({
        id: `balance-${org.id}-${index}`,
        kind: 'balance',
        title: `Balance review: ${holding.schemeYear}`,
        resourceId: org.id,
        index,
      });
    }
  }
  for (const deal of projection.deals) {
    if (deal.contract) {
      docs.push({
        id: `contract-${deal.id}`,
        kind: 'contract',
        title: 'Sandbox contract record',
        resourceId: deal.id,
      });
    }
    if (deal.settlement && ['SETTLED', 'ARCHIVED'].includes(deal.status)) {
      docs.push({
        id: `receipt-${deal.id}`,
        kind: 'receipt',
        title: 'Sandbox settlement receipt',
        resourceId: deal.id,
      });
    }
  }
  return docs;
}
function exportDocument(data, a, id, now) {
  const d = domain.projectState(data.domain, domainActor(a), { now });
  const doc = documentsFor(d, a).find(x => x.id === id);
  if (!doc) {
    fail(404, 'NOT_FOUND', 'Document not found.');
  }
  const org = d.organisations.find(o => o.id === doc.resourceId),
    deal = d.deals.find(o => o.id === doc.resourceId);
  const body =
    doc.kind === 'balance'
      ? org.holdings[doc.index]
      : doc.kind === 'application'
        ? { id: org.id, legalName: org.legalName, registryId: org.registryId, status: org.status }
        : doc.kind === 'contract'
          ? {
              dealId: deal.id,
              termsVersion: deal.termsVersion,
              contract: deal.contract,
              identities: deal.identities,
              quote: deal.quote,
            }
          : {
              dealId: deal.id,
              schemeYear: deal.schemeYear,
              quantityHalfUnits: deal.quantityHalfUnits,
              quote: deal.quote,
              settlement: deal.settlement,
            };
  return `NOWTRADES EXCHANGE / SANDBOX\n${
    doc.title
  }\nSynthetic record. Not a registered transfer, legal instrument or tax invoice.\n\n${JSON.stringify(
    body,
    null,
    2
  )}\n`;
}
const extraPermission = ok => {
  if (!ok) {
    fail(403, 'FORBIDDEN', 'Not permitted for this account.');
  }
};
function extraCommand(data, a, type, p, now, identity) {
  const x = data.extras,
    member = () => extraPermission(a.role === 'member' && a.orgId && !a.readOnly),
    staff = scope => extraPermission(hasScope(a, scope));
  if (type === 'DISCARD_APPLICATION_DRAFT') {
    extraPermission(a.role === 'member' && !a.orgId);
    x.applicationDrafts = (x.applicationDrafts || []).filter(v => v.userId !== a.id);
    return { status: 'discarded' };
  }
  if (type === 'SAVE_APPLICATION_DRAFT') {
    extraPermission(a.role === 'member' && !a.orgId);
    const prev = (x.applicationDrafts || []).find(v => v.userId === a.id)?.value || {};
    const value = { ...prev };
    for (const [k, v] of Object.entries(p)) {
      if (v === null || v === '') {
        delete value[k];
        continue;
      }
      const cleaned = cleanString(v, 0, APPLICATION_LENGTHS[k] || 200, k);
      if (k === 'eligibility' && !['participant', 'certificateHolder'].includes(cleaned)) {
        fail(400, 'INVALID_ELIGIBILITY', 'Choose a valid registry role.');
      }
      if (
        k === 'evidenceRef' &&
        /^evidence-/iu.test(cleaned) &&
        !(x.files || []).some(
          f => f.id === cleaned && f.uploader === a.id && f.purpose === 'application'
        )
      ) {
        fail(404, 'NOT_FOUND', 'Evidence receipt not found.');
      }
      value[k] = cleaned;
    }
    x.applicationDrafts = (x.applicationDrafts || []).filter(v => v.userId !== a.id);
    x.applicationDrafts.push({ userId: a.id, value, updatedAt: now });
    return { status: 'saved' };
  }
  if (type === 'WITHDRAW_INVITE') {
    member();
    extraPermission(a.membershipRole === 'owner');
    const i = x.invites.find(v => v.id === p.inviteId && v.orgId === a.orgId);
    if (!i) {
      fail(404, 'NOT_FOUND', 'Invitation not found.');
    }
    requireLiveInvite(i, now);
    if (!PENDING_INVITATION.has(i.status)) {
      fail(409, 'INVITATION_CLOSED', 'Only a pending invitation can be withdrawn.');
    }
    i.status = 'withdrawn';
    i.withdrawnAt = now;
    i.withdrawnBy = a.id;
    return { id: i.id, status: i.status };
  }
  if (type === 'ACCEPT_INVITE') {
    extraPermission(!a.orgId && a.role === 'member');
    const i = x.invites.find(
      v =>
        v.id === p.inviteId &&
        v.status === 'pending-review' &&
        identity.email &&
        v.email === identity.email.toLowerCase()
    );
    if (!i) {
      fail(404, 'NOT_FOUND', 'Invitation not found.');
    }
    requireLiveInvite(i, now);
    requireVerifiedOrganisation(data, i.orgId, now);
    i.claimedBy = a.id;
    i.claimedAt = now;
    i.status = 'awaiting-approval';
    return { id: i.id, status: i.status };
  }
  if (type === 'APPROVE_MEMBER') {
    staff('verify');
    cleanString(p.reference, 3, 200, 'approval reference');
    const i = x.invites.find(v => v.id === p.inviteId && v.status === 'awaiting-approval');
    if (!i) {
      fail(404, 'NOT_FOUND', 'Pending invitation not found.');
    }
    if (x.memberships.some(m => m.userId === i.claimedBy) || i.claimedBy === a.id) {
      fail(409, 'MEMBERSHIP_CONFLICT', 'Membership conflicts with an existing assignment.');
    }
    requireLiveInvite(i, now);
    requireVerifiedOrganisation(data, i.orgId, now);
    if (
      identity.invitee?.eligible !== true ||
      identity.invitee.id !== i.claimedBy ||
      identity.invitee.email !== i.email
    ) {
      fail(
        409,
        'INVITEE_RECHECK_REQUIRED',
        'The nominee account must remain eligible and use the verified invited address. Review again before granting access.'
      );
    }
    x.memberships.push({
      userId: i.claimedBy,
      orgId: i.orgId,
      role: i.role,
      canSign: i.role === 'signatory',
      approvedBy: a.id,
      authorityRef: p.reference,
    });
    i.status = 'approved';
    i.approvedAt = now;
    x.applicationDrafts = (x.applicationDrafts || []).filter(v => v.userId !== i.claimedBy);
    return { id: i.id, status: i.status };
  }
  if (type === 'AUTHORISE_SIGNATORY') {
    staff('verify');
    cleanString(p.reference, 3, 200, 'authority reference');
    const m = x.memberships.find(m => m.orgId === p.orgId && m.userId === p.userId);
    if (!m) {
      fail(404, 'NOT_FOUND', 'Membership not found.');
    }
    if (m.role !== 'signatory') {
      fail(
        403,
        'SIGNATORY_NOMINATION_REQUIRED',
        'A separately approved signatory membership is required.'
      );
    }
    requireVerifiedOrganisation(data, m.orgId, now);
    m.canSign = true;
    m.authorisedBy = a.id;
    m.authorityRef = p.reference;
    return { id: m.userId, status: 'authorised' };
  }
  if (type === 'UPDATE_PREFERENCES') {
    if (
      !Object.keys(p).length ||
      Object.entries(p).some(
        ([key, value]) => !PREFERENCE_KEYS.includes(key) || typeof value !== 'boolean'
      )
    ) {
      fail(400, 'INVALID_FIELD', 'Notification preferences must be true or false.');
    }
    const prev = x.preferences.find(v => v.userId === a.id)?.value || {};
    const value = { ...DEFAULT_PREFERENCES, ...prev, ...p };
    x.preferences = x.preferences.filter(v => v.userId !== a.id).concat({ userId: a.id, value });
    return { status: 'saved' };
  }
  if (type === 'UPDATE_ORG_PROFILE') {
    member();
    extraPermission(a.membershipRole === 'owner');
    const profile = x.profiles.find(v => v.orgId === a.orgId);
    if (!profile) {
      fail(404, 'NOT_FOUND', 'Profile not found.');
    }
    profile.contactEmail = email(p.contactEmail);
    return { id: a.orgId, status: 'saved' };
  }
  if (type === 'INVITE_MEMBER') {
    member();
    extraPermission(a.membershipRole === 'owner');
    if (!['auditor', 'originator', 'signatory', 'finance', 'compliance'].includes(p.role)) {
      fail(400, 'INVALID_ROLE', 'Unknown organisation role.');
    }
    requireVerifiedOrganisation(data, a.orgId, now);
    const addr = email(p.email);
    if (addr === String(identity.email || '').toLowerCase()) {
      fail(409, 'MEMBERSHIP_CONFLICT', 'You cannot invite your own account.');
    }
    if (
      x.invites.some(
        i =>
          i.email === addr &&
          i.orgId === a.orgId &&
          PENDING_INVITATION.has(effectiveInvite(i, now).status)
      )
    ) {
      fail(409, 'INVITATION_EXISTS', 'There is already a pending invitation.');
    }
    const i = {
      id: randomUUID(),
      orgId: a.orgId,
      email: addr,
      role: p.role,
      status: 'pending-review',
      createdAt: now,
      expiresAt: new Date(Date.parse(now) + INVITATION_LIFE).toISOString(),
    };
    x.invites.push(i);
    return { id: i.id, status: i.status };
  }
  if (type === 'SAVE_OFFER') {
    // Personal bookmarks don't change any shared terms; allow auditors too.
    extraPermission(a.role === 'member' && a.orgId);
    if (typeof p.saved !== 'boolean') {
      fail(400, 'INVALID_FIELD', 'Saved must be true or false.');
    }
    const deals = domain.projectState(data.domain, domainActor(a), { now }).deals || [];
    if (!deals.some(d => d.id === p.dealId && !d.restricted)) {
      fail(404, 'NOT_FOUND', 'Match not found.');
    }
    x.saved = x.saved.filter(s => s.userId !== a.id || s.dealId !== p.dealId);
    if (p.saved) {
      x.saved.push({ userId: a.id, dealId: p.dealId });
    }
    return { id: p.dealId, status: p.saved ? 'saved' : 'removed' };
  }
  if (type === 'OPEN_CASE') {
    if (a.role === 'admin') {
      staff('support');
    }
    const subject = cleanString(p.subject, 1, 160, 'subject'),
      message = cleanString(p.message, 1, 2500, 'message');
    if (
      p.dealId &&
      (a.role === 'admin' && hasScope(a, 'support')
        ? !Object.hasOwn(data.domain.deals, p.dealId)
        : !(domain.projectState(data.domain, domainActor(a), { now }).deals || []).some(
            d => d.id === p.dealId
          ))
    ) {
      fail(404, 'NOT_FOUND', 'Deal not found.');
    }
    const c = {
      id: randomUUID(),
      orgId: a.orgId,
      internal: a.role === 'admin',
      openedBy: a.id,
      subject,
      dealId: p.dealId || null,
      status: 'open',
      createdAt: now,
      messages: [{ actorId: a.id, message, createdAt: now }],
    };
    x.cases.push(c);
    return { id: c.id, status: c.status };
  }
  const c = x.cases.find(e => e.id === p.caseId && visibleCase(e, a));
  if (!c) {
    fail(404, 'NOT_FOUND', 'Support case not found.');
  }
  if (c.status === 'closed') {
    fail(409, 'CASE_CLOSED', 'This support case is closed.');
  }
  if (type === 'REPLY_CASE') {
    c.messages.push({
      actorId: a.id,
      message: cleanString(p.message, 1, 2500, 'message'),
      createdAt: now,
    });
    return { id: c.id, status: c.status };
  }
  staff('support');
  c.resolution = cleanString(p.resolution, 1, 1000, 'resolution');
  c.status = 'closed';
  return { id: c.id, status: c.status };
}
function execute(input, identity, cmd, now = new Date().toISOString()) {
  const { type, payload: p, requestId } = cmd;
  const a = actorFor(input.extras, identity);
  const isOps = Object.hasOwn(governance.OPS_FIELDS, type);
  if (
    a.role !== 'admin' &&
    (!MEMBER.has(type) ||
      type === 'AUTHORISE_SIGNATORY' ||
      type === 'CLOSE_CASE' ||
      type === 'APPROVE_MEMBER' ||
      isOps)
  ) {
    fail(403, 'FORBIDDEN', 'An Exchange reviewer is required.');
  }
  if (
    a.readOnly &&
    !['UPDATE_PREFERENCES', 'OPEN_CASE', 'REPLY_CASE', 'SAVE_OFFER'].includes(type)
  ) {
    fail(403, 'READ_ONLY', 'Read-only membership.');
  }
  if (
    a.role === 'member' &&
    a.orgId &&
    !(a.membershipRole === 'owner' || a.membershipRole === 'originator') &&
    [
      'CREATE_ORDER',
      'EDIT_ORDER',
      'WITHDRAW_ORDER',
      'COUNTER',
      'ACCEPT_TERMS',
      'CONSENT_INTRO',
    ].includes(type)
  ) {
    fail(403, 'FORBIDDEN', 'Order authority required.');
  }
  if ((a.role === 'admin' || ELEVATED.has(type)) && !a.mfaVerified) {
    fail(403, 'MFA_REQUIRED', 'Sign in again with two-factor authentication.');
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([type, Object.entries(p).sort(([k], [l]) => k.localeCompare(l))]))
    .digest('hex');
  const previous = input.extras.requests.find(r => r.actorId === a.id && r.requestId === requestId);
  if (previous) {
    if (previous.digest !== digest) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'This request ID was used for different terms.');
    }
    return { data: input, result: previous.result, unchanged: true };
  }
  availability.assertAvailable(type);
  const data = structuredClone(input);
  let x = data.extras,
    result;
  if (isOps) {
    const out = governance.applyOperations(x, a, { type, payload: p }, now, data.domain);
    if (!out) {
      fail(400, 'UNKNOWN_COMMAND', 'Unsupported action.');
    }
    data.extras = out.extras;
    x = data.extras;
    result = out.result;
    if (
      ['HOLD_ORG', 'REQUEST_ORG_EVIDENCE'].includes(type) &&
      data.domain.organisations[p.orgId]?.status === 'VERIFIED'
    ) {
      // A compliance hold revokes private data/document access as well as trading.
      data.domain = domain.applyCommand(
        data.domain,
        a,
        {
          type: 'VERIFY_ORG',
          orgId: p.orgId,
          approved: false,
          reference: `sandbox-case-${randomUUID()}`,
        },
        { now }
      ).state;
    }
  } else if (EXTRAS.has(type)) {
    result = extraCommand(data, a, type, p, now, identity);
  } else {
    governance.assertOperational(x, a, { type, payload: p }, data.domain);
    if (type === 'VERIFY_ORG' && p.approved === true) {
      governance.assertOrgApproval(x, a, p.orgId);
    }
    let fields = p;
    let application = null;
    if (type === 'APPLY_ORG') {
      if (a.role === 'admin' || a.orgId) {
        fail(409, 'APPLICATION_EXISTS', 'This account already has an organisation or staff role.');
      }
      if (p.privacyConsent !== true) {
        fail(400, 'CONSENT_REQUIRED', 'Confirm the privacy notice to apply.');
      }
      application = validateApplication(p);
      fields = {
        legalName: application.legalName,
        registryId: application.registryId,
        eligibility: p.eligibility,
      };
    }
    // Contract comparison is performed only in the domain, after scoped party
    // and signatory authorisation. Comparing raw foreign records leaks state.
    const evidenceRef =
      application?.evidenceRef ??
      (typeof p.evidenceRef === 'string' ? p.evidenceRef.trim() : p.evidenceRef);
    if (type === 'SUBMIT_EVIDENCE') {
      fields = { ...fields, evidenceRef };
    }
    if (typeof evidenceRef === 'string' && /^evidence-/iu.test(evidenceRef)) {
      const doc = (x.files || []).find(f => f.id === evidenceRef && f.uploader === a.id);
      if (
        !doc ||
        (type === 'SUBMIT_EVIDENCE' && (doc.dealId !== p.dealId || doc.purpose !== 'transfer')) ||
        (type === 'APPLY_ORG' && doc.purpose !== 'application')
      ) {
        fail(404, 'NOT_FOUND', 'Receipt for this evidence was not found.');
      }
    }
    const domainIdentity =
      type === 'APPLY_ORG' ? { ...a, orgId: `org-${randomUUID()}` } : domainActor(a);
    const out = domain.applyCommand(data.domain, domainIdentity, { type, ...fields }, { now });
    data.domain = out.state;
    result = out.result;
    if (type === 'APPLY_ORG') {
      const orgId = result.id;
      for (const doc of x.files || []) {
        if (
          doc.id === evidenceRef &&
          doc.uploader === a.id &&
          doc.purpose === 'application' &&
          !doc.orgId
        ) {
          doc.orgId = orgId;
        }
      }
      x.memberships.push({ userId: a.id, orgId, role: 'owner', canSign: false });
      const profile = {
        orgId,
        privacyConsentAt: now,
        companyNumber: application.companyNumber,
        country: application.country,
        representative: application.representative,
        jobTitle: application.jobTitle,
        contactEmail: application.contactEmail,
        evidenceRef: application.evidenceRef,
      };
      x.profiles.push(profile);
      x.applicationDrafts = (x.applicationDrafts || []).filter(v => v.userId !== a.id);
    }
    if (type === 'VERIFY_ORG') {
      data.extras = governance.recordOrgDecision(x, a, p, now);
      x = data.extras;
    }
  }
  x.requests.push({ actorId: a.id, requestId, digest, result });
  x.audit.push({
    id: randomUUID(),
    actorId: a.id,
    orgId: a.orgId,
    type,
    resourceId: result?.id || null,
    createdAt: now,
  });
  return { data, result };
}
module.exports = { actorFor, projected, parseCommand, execute, exportDocument, fail };
