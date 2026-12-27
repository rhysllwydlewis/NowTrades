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
  MARK_NOTIFICATION_READ: ['notificationId', 'notificationVersion'],
  MARK_ALL_NOTIFICATIONS_READ: ['notificationVersion'],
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
  'MARK_NOTIFICATION_READ',
  'MARK_ALL_NOTIFICATIONS_READ',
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
function notificationVersion(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
function dealNotification(deal) {
  const id = `deal-${deal.id}`;
  const title = `Deal ${deal.status.toLowerCase().replaceAll('_', ' ')}`;
  const createdAt = deal.statusHistory?.at(-1)?.at;
  return {
    id,
    resourceId: deal.id,
    title,
    createdAt,
    version: notificationVersion(
      id,
      title,
      createdAt,
      deal.statusHistory?.length,
      deal.termsVersion,
      deal.termsAccepted,
      deal.introConsents,
      deal.contractSigned,
      deal.quoteAccepted
    ),
  };
}
function caseNotification(incident) {
  const id = `case-${incident.id}`;
  const createdAt = incident.messages.at(-1)?.createdAt;
  return {
    id,
    resourceId: incident.id,
    title: incident.subject,
    createdAt,
    version: notificationVersion(
      id,
      incident.subject,
      incident.status,
      createdAt,
      incident.messages.length
    ),
  };
}
function notificationRows(extras, actor, projection) {
  const records = [
    ...projection.deals.map(dealNotification),
    ...extras.cases.filter(incident => visibleCase(incident, actor)).map(caseNotification),
  ];
  const receipts = (extras.notificationReads || []).filter(receipt => receipt.userId === actor.id);
  return records
    .map(record => ({
      ...record,
      read: receipts.some(
        receipt => receipt.notificationId === record.id && receipt.version === record.version
      ),
    }))
    .sort((first, second) => String(second.createdAt).localeCompare(String(first.createdAt)));
}

function notificationSnapshotVersion(rows) {
  const records = rows
    .map(record => [record.id, record.version])
    .sort(([id], [otherId]) => id.localeCompare(otherId));
  return notificationVersion(records);
}

function projected(data, actor, now) {
  const projection = domain.projectState(data.domain, domainActor(actor), { now }),
    extras = data.extras;
  const organisation = (projection.organisations || []).find(o => o.id === actor.orgId) || null;
  const notifications = notificationRows(extras, actor, projection);
  return {
    ...projection,
    ...governance.projectOperations(extras, actor),
    mode: 'sandbox',
    integrationStatus: availability.integrationStatus(),
    actor,
    organisation,
    applicationDraft:
      actor.role === 'member' && !actor.orgId
        ? (extras.applicationDrafts || []).find(v => v.userId === actor.id)?.value || null
        : null,
    organisationProfile: extras.profiles.find(p => p.orgId === actor.orgId) || null,
    profiles: hasScope(actor, 'verify') ? extras.profiles : undefined,
    invitations: extras.invites
      .filter(
        i =>
          hasScope(actor, 'verify') ||
          (actor.orgId && i.orgId === actor.orgId) ||
          i.claimedBy === actor.id
      )
      .map(i => effectiveInvite(i, now)),
    preferences: {
      ...DEFAULT_PREFERENCES,
      ...extras.preferences.find(p => p.userId === actor.id)?.value,
    },
    teamMembers: teamMembers(extras, actor),
    cases: extras.cases.filter(c => visibleCase(c, actor)).map(c => caseView(extras, c, actor)),
    savedOfferIds: extras.saved.filter(s => s.userId === actor.id).map(s => s.dealId),
    supportAudit: hasScope(actor, 'audit') ? extras.audit : undefined,
    notifications,
    notificationsVersion: notificationSnapshotVersion(notifications),
    documents: [...documentsFor(projection, actor), ...uploads.list(data, actor, now)],
  };
}
function amountsKnown(...values) {
  return values.every(value => Number.isSafeInteger(value) && value >= 0);
}
function isConfirmedRefund(deal) {
  const escrow = deal.escrow;
  const quotation = deal.quote;
  const settlement = deal.settlement;
  if (
    deal.status !== 'REFUNDED' ||
    escrow?.status !== 'REFUNDED' ||
    escrow.currency !== 'GBP' ||
    !amountsKnown(
      escrow.refundedPence,
      escrow.providerChargePence,
      quotation?.buyerTotalPence,
      quotation?.escrowFeePence
    ) ||
    settlement?.commissionReceivedPence !== 0 ||
    settlement?.sellerPaidPence !== 0
  ) {
    return false;
  }
  return (
    escrow.providerChargePence <= quotation.escrowFeePence &&
    BigInt(escrow.refundedPence) + BigInt(escrow.providerChargePence) ===
      BigInt(quotation.buyerTotalPence)
  );
}
function isReconciledSettlement(deal) {
  const quotation = deal.quote;
  const settlement = deal.settlement;
  return (
    ['SETTLED', 'ARCHIVED'].includes(deal.status) &&
    deal.escrow?.status === 'SETTLED' &&
    deal.escrow.currency === 'GBP' &&
    amountsKnown(
      quotation?.buyerFeePence,
      quotation?.sellerFeePence,
      quotation?.platformFeePence,
      quotation?.sellerNetPence
    ) &&
    settlement?.commissionReceivedPence === quotation.platformFeePence &&
    settlement.sellerPaidPence === quotation.sellerNetPence &&
    BigInt(quotation.buyerFeePence) + BigInt(quotation.sellerFeePence) ===
      BigInt(quotation.platformFeePence)
  );
}
function transactionDocuments(deal) {
  const docs = [];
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
  if (isConfirmedRefund(deal)) {
    docs.push({
      id: `refund-${deal.id}`,
      kind: 'refund',
      title: 'Sandbox refund record',
      resourceId: deal.id,
    });
  }
  if (isReconciledSettlement(deal)) {
    docs.push({
      id: `fee-statement-${deal.id}`,
      kind: 'feeStatement',
      title: 'Sandbox marketplace success-fee statement',
      resourceId: deal.id,
    });
  }
  return docs;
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
    docs.push(...transactionDocuments(deal));
  }
  return docs;
}
function refundDocument(deal) {
  const escrow = deal.escrow;
  const confirmedAt =
    escrow.refundedAt ?? deal.statusHistory?.find(entry => entry.status === 'REFUNDED')?.at ?? null;
  return {
    dealId: deal.id,
    schemeYear: deal.schemeYear,
    status: 'REFUNDED',
    providerReference: escrow.reference,
    currency: 'GBP',
    refundedPence: escrow.refundedPence,
    providerChargePence: escrow.providerChargePence,
    marketplaceSuccessFeePence: 0,
    confirmedAt,
    scope: 'SYNTHETIC_PROVIDER_RECORD_ONLY',
  };
}
function feeStatementDocument(deal) {
  const quotation = deal.quote;
  const side = deal.side;
  const partyFee = side === 'buyer' ? quotation.buyerFeePence : quotation.sellerFeePence;
  return {
    dealId: deal.id,
    schemeYear: deal.schemeYear,
    currency: 'GBP',
    status: 'SANDBOX_RECONCILED',
    ...(side
      ? { party: side, marketplaceSuccessFeePence: partyFee }
      : {
          buyerMarketplaceSuccessFeePence: quotation.buyerFeePence,
          sellerMarketplaceSuccessFeePence: quotation.sellerFeePence,
          totalCommissionPence: deal.settlement.commissionReceivedPence,
        }),
    confirmedAt: deal.settlement.reconciledAt,
    scope: 'SYNTHETIC_FEE_STATEMENT_ONLY_NOT_A_TAX_INVOICE',
  };
}
function exportDocumentBody(doc, projection) {
  const org = projection.organisations.find(record => record.id === doc.resourceId);
  const deal = projection.deals.find(record => record.id === doc.resourceId);
  if (doc.kind === 'balance') {
    return org.holdings[doc.index];
  }
  if (doc.kind === 'application') {
    return { id: org.id, legalName: org.legalName, registryId: org.registryId, status: org.status };
  }
  if (doc.kind === 'contract') {
    return {
      dealId: deal.id,
      termsVersion: deal.termsVersion,
      contract: deal.contract,
      identities: deal.identities,
      quote: deal.quote,
    };
  }
  if (doc.kind === 'refund') {
    return refundDocument(deal);
  }
  if (doc.kind === 'feeStatement') {
    return feeStatementDocument(deal);
  }
  return {
    dealId: deal.id,
    schemeYear: deal.schemeYear,
    quantityHalfUnits: deal.quantityHalfUnits,
    quote: deal.quote,
    settlement: deal.settlement,
  };
}
function exportDocument(data, actor, id, now) {
  const projection = domain.projectState(data.domain, domainActor(actor), { now });
  const doc = documentsFor(projection, actor).find(x => x.id === id);
  if (!doc) {
    fail(404, 'NOT_FOUND', 'Document not found.');
  }
  const body = exportDocumentBody(doc, projection);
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
function requireOrganisationOwner(actor) {
  extraPermission(actor.role === 'member' && actor.orgId && !actor.readOnly);
  extraPermission(actor.membershipRole === 'owner');
}
function requireStaff(actor, scope) {
  extraPermission(hasScope(actor, scope));
}

function discardApplicationDraft({ extras, actor }) {
  extraPermission(actor.role === 'member' && !actor.orgId);
  extras.applicationDrafts = (extras.applicationDrafts || []).filter(v => v.userId !== actor.id);
  return { status: 'discarded' };
}

function saveApplicationDraft({ extras, actor, payload, now }) {
  extraPermission(actor.role === 'member' && !actor.orgId);
  const prev = (extras.applicationDrafts || []).find(v => v.userId === actor.id)?.value || {};
  const value = { ...prev };
  for (const [key, fieldValue] of Object.entries(payload)) {
    if (fieldValue === null || fieldValue === '') {
      delete value[key];
      continue;
    }
    const cleaned = cleanString(fieldValue, 0, APPLICATION_LENGTHS[key] || 200, key);
    if (key === 'eligibility' && !['participant', 'certificateHolder'].includes(cleaned)) {
      fail(400, 'INVALID_ELIGIBILITY', 'Choose a valid registry role.');
    }
    if (
      key === 'evidenceRef' &&
      /^evidence-/iu.test(cleaned) &&
      !(extras.files || []).some(
        f => f.id === cleaned && f.uploader === actor.id && f.purpose === 'application'
      )
    ) {
      fail(404, 'NOT_FOUND', 'Evidence receipt not found.');
    }
    value[key] = cleaned;
  }
  extras.applicationDrafts = (extras.applicationDrafts || []).filter(v => v.userId !== actor.id);
  extras.applicationDrafts.push({ userId: actor.id, value, updatedAt: now });
  return { status: 'saved' };
}

function withdrawInvite({ extras, actor, payload, now }) {
  requireOrganisationOwner(actor);
  const invitation = extras.invites.find(v => v.id === payload.inviteId && v.orgId === actor.orgId);
  if (!invitation) {
    fail(404, 'NOT_FOUND', 'Invitation not found.');
  }
  requireLiveInvite(invitation, now);
  if (!PENDING_INVITATION.has(invitation.status)) {
    fail(409, 'INVITATION_CLOSED', 'Only a pending invitation can be withdrawn.');
  }
  invitation.status = 'withdrawn';
  invitation.withdrawnAt = now;
  invitation.withdrawnBy = actor.id;
  return { id: invitation.id, status: invitation.status };
}

function acceptInvite({ data, extras, actor, payload, now, identity }) {
  extraPermission(!actor.orgId && actor.role === 'member');
  const invitation = extras.invites.find(
    v =>
      v.id === payload.inviteId &&
      v.status === 'pending-review' &&
      identity.email &&
      v.email === identity.email.toLowerCase()
  );
  if (!invitation) {
    fail(404, 'NOT_FOUND', 'Invitation not found.');
  }
  requireLiveInvite(invitation, now);
  requireVerifiedOrganisation(data, invitation.orgId, now);
  invitation.claimedBy = actor.id;
  invitation.claimedAt = now;
  invitation.status = 'awaiting-approval';
  return { id: invitation.id, status: invitation.status };
}

function approveMembership({ data, extras, actor, payload, now, identity }) {
  requireStaff(actor, 'verify');
  cleanString(payload.reference, 3, 200, 'approval reference');
  const invitation = extras.invites.find(
    v => v.id === payload.inviteId && v.status === 'awaiting-approval'
  );
  if (!invitation) {
    fail(404, 'NOT_FOUND', 'Pending invitation not found.');
  }
  if (
    extras.memberships.some(membership => membership.userId === invitation.claimedBy) ||
    invitation.claimedBy === actor.id
  ) {
    fail(409, 'MEMBERSHIP_CONFLICT', 'Membership conflicts with an existing assignment.');
  }
  requireLiveInvite(invitation, now);
  requireVerifiedOrganisation(data, invitation.orgId, now);
  if (
    identity.invitee?.eligible !== true ||
    identity.invitee.id !== invitation.claimedBy ||
    identity.invitee.email !== invitation.email
  ) {
    fail(
      409,
      'INVITEE_RECHECK_REQUIRED',
      'The nominee account must remain eligible and use the verified invited address. Review again before granting access.'
    );
  }
  extras.memberships.push({
    userId: invitation.claimedBy,
    orgId: invitation.orgId,
    role: invitation.role,
    canSign: invitation.role === 'signatory',
    approvedBy: actor.id,
    authorityRef: payload.reference,
  });
  invitation.status = 'approved';
  invitation.approvedAt = now;
  extras.applicationDrafts = (extras.applicationDrafts || []).filter(
    v => v.userId !== invitation.claimedBy
  );
  return { id: invitation.id, status: invitation.status };
}

function authoriseSignatory({ data, extras, actor, payload, now }) {
  requireStaff(actor, 'verify');
  cleanString(payload.reference, 3, 200, 'authority reference');
  const membership = extras.memberships.find(
    record => record.orgId === payload.orgId && record.userId === payload.userId
  );
  if (!membership) {
    fail(404, 'NOT_FOUND', 'Membership not found.');
  }
  if (membership.role !== 'signatory') {
    fail(
      403,
      'SIGNATORY_NOMINATION_REQUIRED',
      'A separately approved signatory membership is required.'
    );
  }
  requireVerifiedOrganisation(data, membership.orgId, now);
  membership.canSign = true;
  membership.authorisedBy = actor.id;
  membership.authorityRef = payload.reference;
  return { id: membership.userId, status: 'authorised' };
}

function storeNotificationReads(extras, actor, records, now) {
  const ids = new Set(records.map(record => record.id));
  extras.notificationReads = (extras.notificationReads || []).filter(
    receipt => receipt.userId !== actor.id || !ids.has(receipt.notificationId)
  );
  for (const record of records) {
    extras.notificationReads.push({
      userId: actor.id,
      notificationId: record.id,
      version: record.version,
      readAt: now,
    });
  }
}
function markNotificationRead({ data, extras, actor, payload, now }) {
  extraPermission(actor.role === 'member');
  const projection = domain.projectState(data.domain, domainActor(actor), { now });
  const notification = notificationRows(extras, actor, projection).find(
    record => record.id === payload.notificationId
  );
  if (!notification) {
    fail(404, 'NOT_FOUND', 'Notification not found.');
  }
  if (payload.notificationVersion !== notification.version) {
    fail(409, 'STALE_NOTIFICATION', 'The notification changed. Refresh to read the latest update.');
  }
  storeNotificationReads(extras, actor, [notification], now);
  return { id: notification.id, status: 'read' };
}
function markAllNotificationsRead({ data, extras, actor, payload, now }) {
  extraPermission(actor.role === 'member');
  const projection = domain.projectState(data.domain, domainActor(actor), { now });
  const notifications = notificationRows(extras, actor, projection);
  if (payload.notificationVersion !== notificationSnapshotVersion(notifications)) {
    fail(409, 'STALE_NOTIFICATION', 'Notifications changed. Refresh to read the latest updates.');
  }
  storeNotificationReads(extras, actor, notifications, now);
  return { status: 'read', count: notifications.length };
}

function updatePreferences({ extras, actor, payload }) {
  if (
    !Object.keys(payload).length ||
    Object.entries(payload).some(
      ([key, value]) => !PREFERENCE_KEYS.includes(key) || typeof value !== 'boolean'
    )
  ) {
    fail(400, 'INVALID_FIELD', 'Notification preferences must be true or false.');
  }
  const prev = extras.preferences.find(v => v.userId === actor.id)?.value || {};
  const value = { ...DEFAULT_PREFERENCES, ...prev, ...payload };
  extras.preferences = extras.preferences
    .filter(v => v.userId !== actor.id)
    .concat({ userId: actor.id, value });
  return { status: 'saved' };
}

function updateOrganisationProfile({ extras, actor, payload }) {
  requireOrganisationOwner(actor);
  const profile = extras.profiles.find(v => v.orgId === actor.orgId);
  if (!profile) {
    fail(404, 'NOT_FOUND', 'Profile not found.');
  }
  profile.contactEmail = email(payload.contactEmail);
  return { id: actor.orgId, status: 'saved' };
}

function inviteMember({ data, extras, actor, payload, now, identity }) {
  requireOrganisationOwner(actor);
  if (!['auditor', 'originator', 'signatory', 'finance', 'compliance'].includes(payload.role)) {
    fail(400, 'INVALID_ROLE', 'Unknown organisation role.');
  }
  requireVerifiedOrganisation(data, actor.orgId, now);
  const addr = email(payload.email);
  if (addr === String(identity.email || '').toLowerCase()) {
    fail(409, 'MEMBERSHIP_CONFLICT', 'You cannot invite your own account.');
  }
  if (
    extras.invites.some(
      invitation =>
        invitation.email === addr &&
        invitation.orgId === actor.orgId &&
        PENDING_INVITATION.has(effectiveInvite(invitation, now).status)
    )
  ) {
    fail(409, 'INVITATION_EXISTS', 'There is already a pending invitation.');
  }
  const invitation = {
    id: randomUUID(),
    orgId: actor.orgId,
    email: addr,
    role: payload.role,
    status: 'pending-review',
    createdAt: now,
    expiresAt: new Date(Date.parse(now) + INVITATION_LIFE).toISOString(),
  };
  extras.invites.push(invitation);
  return { id: invitation.id, status: invitation.status };
}

function saveOffer({ data, extras, actor, payload, now }) {
  // Personal bookmarks don't change any shared terms; allow auditors too.
  extraPermission(actor.role === 'member' && actor.orgId);
  if (typeof payload.saved !== 'boolean') {
    fail(400, 'INVALID_FIELD', 'Saved must be true or false.');
  }
  const deals = domain.projectState(data.domain, domainActor(actor), { now }).deals || [];
  if (!deals.some(d => d.id === payload.dealId && !d.restricted)) {
    fail(404, 'NOT_FOUND', 'Match not found.');
  }
  extras.saved = extras.saved.filter(s => s.userId !== actor.id || s.dealId !== payload.dealId);
  if (payload.saved) {
    extras.saved.push({ userId: actor.id, dealId: payload.dealId });
  }
  return { id: payload.dealId, status: payload.saved ? 'saved' : 'removed' };
}

function openSupportCase({ data, extras, actor, payload, now }) {
  if (actor.role === 'admin') {
    requireStaff(actor, 'support');
  }
  const subject = cleanString(payload.subject, 1, 160, 'subject'),
    message = cleanString(payload.message, 1, 2500, 'message');
  if (
    payload.dealId &&
    (actor.role === 'admin' && hasScope(actor, 'support')
      ? !Object.hasOwn(data.domain.deals, payload.dealId)
      : !(domain.projectState(data.domain, domainActor(actor), { now }).deals || []).some(
          d => d.id === payload.dealId
        ))
  ) {
    fail(404, 'NOT_FOUND', 'Deal not found.');
  }
  const incident = {
    id: randomUUID(),
    orgId: actor.orgId,
    internal: actor.role === 'admin',
    openedBy: actor.id,
    subject,
    dealId: payload.dealId || null,
    status: 'open',
    createdAt: now,
    messages: [{ actorId: actor.id, message, createdAt: now }],
  };
  extras.cases.push(incident);
  return { id: incident.id, status: incident.status };
}

function modifySupportCase({ extras, actor, type, payload, now }) {
  const incident = extras.cases.find(e => e.id === payload.caseId && visibleCase(e, actor));
  if (!incident) {
    fail(404, 'NOT_FOUND', 'Support case not found.');
  }
  if (incident.status === 'closed') {
    fail(409, 'CASE_CLOSED', 'This support case is closed.');
  }
  if (type === 'REPLY_CASE') {
    incident.messages.push({
      actorId: actor.id,
      message: cleanString(payload.message, 1, 2500, 'message'),
      createdAt: now,
    });
    return { id: incident.id, status: incident.status };
  }
  requireStaff(actor, 'support');
  incident.resolution = cleanString(payload.resolution, 1, 1000, 'resolution');
  incident.status = 'closed';
  return { id: incident.id, status: incident.status };
}

const EXTRA_COMMAND_HANDLERS = Object.freeze({
  DISCARD_APPLICATION_DRAFT: discardApplicationDraft,
  SAVE_APPLICATION_DRAFT: saveApplicationDraft,
  WITHDRAW_INVITE: withdrawInvite,
  ACCEPT_INVITE: acceptInvite,
  APPROVE_MEMBER: approveMembership,
  AUTHORISE_SIGNATORY: authoriseSignatory,
  UPDATE_PREFERENCES: updatePreferences,
  MARK_NOTIFICATION_READ: markNotificationRead,
  MARK_ALL_NOTIFICATIONS_READ: markAllNotificationsRead,
  UPDATE_ORG_PROFILE: updateOrganisationProfile,
  INVITE_MEMBER: inviteMember,
  SAVE_OFFER: saveOffer,
  OPEN_CASE: openSupportCase,
  REPLY_CASE: modifySupportCase,
  CLOSE_CASE: modifySupportCase,
});

function extraCommand(data, actor, type, payload, now, identity) {
  const handler = Object.hasOwn(EXTRA_COMMAND_HANDLERS, type) && EXTRA_COMMAND_HANDLERS[type];
  if (!handler) {
    fail(400, 'UNKNOWN_COMMAND', 'Unsupported action.');
  }
  return handler({ data, extras: data.extras, actor, type, payload, now, identity });
}
function assertCommandAuthority(actor, type, isOps) {
  if (
    actor.role !== 'admin' &&
    (!MEMBER.has(type) ||
      type === 'AUTHORISE_SIGNATORY' ||
      type === 'CLOSE_CASE' ||
      type === 'APPROVE_MEMBER' ||
      isOps)
  ) {
    fail(403, 'FORBIDDEN', 'An Exchange reviewer is required.');
  }
  if (
    actor.readOnly &&
    ![
      'UPDATE_PREFERENCES',
      'MARK_NOTIFICATION_READ',
      'MARK_ALL_NOTIFICATIONS_READ',
      'OPEN_CASE',
      'REPLY_CASE',
      'SAVE_OFFER',
    ].includes(type)
  ) {
    fail(403, 'READ_ONLY', 'Read-only membership.');
  }
  if (
    actor.role === 'member' &&
    actor.orgId &&
    !(actor.membershipRole === 'owner' || actor.membershipRole === 'originator') &&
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
  if ((actor.role === 'admin' || ELEVATED.has(type)) && !actor.mfaVerified) {
    fail(403, 'MFA_REQUIRED', 'Sign in again with two-factor authentication.');
  }
}

function executeGovernanceCommand(data, actor, type, payload, now) {
  const out = governance.applyOperations(data.extras, actor, { type, payload }, now, data.domain);
  if (!out) {
    fail(400, 'UNKNOWN_COMMAND', 'Unsupported action.');
  }
  data.extras = out.extras;
  if (
    ['HOLD_ORG', 'REQUEST_ORG_EVIDENCE'].includes(type) &&
    data.domain.organisations[payload.orgId]?.status === 'VERIFIED'
  ) {
    // A compliance hold revokes private data/document access as well as trading.
    data.domain = domain.applyCommand(
      data.domain,
      actor,
      {
        type: 'VERIFY_ORG',
        orgId: payload.orgId,
        approved: false,
        reference: `sandbox-case-${randomUUID()}`,
      },
      { now }
    ).state;
  }
  return out.result;
}

function prepareDomainPayload(type, payload, actor) {
  let fields = payload;
  let application = null;
  if (type === 'APPLY_ORG') {
    if (actor.role === 'admin' || actor.orgId) {
      fail(409, 'APPLICATION_EXISTS', 'This account already has an organisation or staff role.');
    }
    if (payload.privacyConsent !== true) {
      fail(400, 'CONSENT_REQUIRED', 'Confirm the privacy notice to apply.');
    }
    application = validateApplication(payload);
    fields = {
      legalName: application.legalName,
      registryId: application.registryId,
      eligibility: payload.eligibility,
    };
  }
  // Contract comparison is performed only in the domain, after scoped party
  // and signatory authorisation. Comparing raw foreign records leaks state.
  const evidenceRef =
    application?.evidenceRef ??
    (typeof payload.evidenceRef === 'string' ? payload.evidenceRef.trim() : payload.evidenceRef);
  if (type === 'SUBMIT_EVIDENCE') {
    fields = { ...fields, evidenceRef };
  }
  return { fields, application, evidenceRef };
}
function validateEvidenceAccess(extras, actor, type, payload, evidenceRef) {
  if (typeof evidenceRef !== 'string' || !/^evidence-/iu.test(evidenceRef)) {
    return;
  }
  const document = (extras.files || []).find(
    file => file.id === evidenceRef && file.uploader === actor.id
  );
  if (
    !document ||
    (type === 'SUBMIT_EVIDENCE' &&
      (document.dealId !== payload.dealId || document.purpose !== 'transfer')) ||
    (type === 'APPLY_ORG' && document.purpose !== 'application')
  ) {
    fail(404, 'NOT_FOUND', 'Receipt for this evidence was not found.');
  }
}
function recordApplication(extras, actor, application, evidenceRef, orgId, now) {
  for (const document of extras.files || []) {
    if (
      document.id === evidenceRef &&
      document.uploader === actor.id &&
      document.purpose === 'application' &&
      !document.orgId
    ) {
      document.orgId = orgId;
    }
  }
  extras.memberships.push({ userId: actor.id, orgId, role: 'owner', canSign: false });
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
  extras.profiles.push(profile);
  extras.applicationDrafts = (extras.applicationDrafts || []).filter(
    draft => draft.userId !== actor.id
  );
}
function executeDomainCommand(data, actor, type, payload, now) {
  const extras = data.extras;
  governance.assertOperational(extras, actor, { type, payload }, data.domain);
  if (type === 'VERIFY_ORG' && payload.approved === true) {
    governance.assertOrgApproval(extras, actor, payload.orgId);
  }
  const { fields, application, evidenceRef } = prepareDomainPayload(type, payload, actor);
  validateEvidenceAccess(extras, actor, type, payload, evidenceRef);
  const domainIdentity =
    type === 'APPLY_ORG' ? { ...actor, orgId: `org-${randomUUID()}` } : domainActor(actor);
  const outcome = domain.applyCommand(data.domain, domainIdentity, { type, ...fields }, { now });
  data.domain = outcome.state;
  if (type === 'APPLY_ORG') {
    recordApplication(extras, actor, application, evidenceRef, outcome.result.id, now);
  }
  if (type === 'VERIFY_ORG') {
    data.extras = governance.recordOrgDecision(extras, actor, payload, now);
  }
  return outcome.result;
}
function dispatchCommand(data, actor, type, payload, now, identity, isOps) {
  if (isOps) {
    return executeGovernanceCommand(data, actor, type, payload, now);
  }
  if (EXTRAS.has(type)) {
    return extraCommand(data, actor, type, payload, now, identity);
  }
  return executeDomainCommand(data, actor, type, payload, now);
}
function execute(input, identity, cmd, now = new Date().toISOString()) {
  const { type, payload, requestId } = cmd;
  const actor = actorFor(input.extras, identity);
  const isOps = Object.hasOwn(governance.OPS_FIELDS, type);
  assertCommandAuthority(actor, type, isOps);
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        type,
        Object.entries(payload).sort(([key], [otherKey]) => key.localeCompare(otherKey)),
      ])
    )
    .digest('hex');
  const previous = input.extras.requests.find(
    record => record.actorId === actor.id && record.requestId === requestId
  );
  if (previous) {
    if (previous.digest !== digest) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'This request ID was used for different terms.');
    }
    return { data: input, result: previous.result, unchanged: true };
  }
  availability.assertAvailable(type);
  const data = structuredClone(input);
  const result = dispatchCommand(data, actor, type, payload, now, identity, isOps);
  const extras = data.extras;
  extras.requests.push({ actorId: actor.id, requestId, digest, result });
  extras.audit.push({
    id: randomUUID(),
    actorId: actor.id,
    orgId: actor.orgId,
    type,
    resourceId: result?.id || null,
    createdAt: now,
  });
  return { data, result };
}
module.exports = { actorFor, projected, parseCommand, execute, exportDocument, fail };
