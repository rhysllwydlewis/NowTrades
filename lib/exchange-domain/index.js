'use strict';

const { randomUUID, createHash } = require('node:crypto');
const { DomainError, requireThat: check, integer, safe, quote } = require('./money');
const DAY = 86400000,
  HOUR = 3600000;
const RULE = Object.freeze({
  schemeYear: '2026/27',
  version: 'CHMM-Y2-sandbox-v1',
  // Dated plan snapshot, not a suggested trade price or a live rules feed.
  snapshotDate: '2026-12-27',
  targetBasisPoints: 800,
  paymentInLieuPence: 50000,
  targetSource:
    'https://www.gov.uk/guidance/clean-heat-market-mechanism-fossil-fuel-boiler-sales-targets-and-credits',
  opensAt: '2026-09-30T23:00:00.000Z',
  closesAt: '2027-09-30T23:00:00.000Z',
  stopNewAt: '2027-09-16T23:00:00.000Z',
  timeZone: 'Europe/London',
  officialSource:
    'https://www.gov.uk/guidance/clean-heat-market-mechanism-who-it-applies-to-annual-tasks',
});
const TERMINAL = new Set([
  'CANCELLED',
  'EXPIRED',
  'PROVIDER_DECLINED',
  'REFUNDED',
  'SETTLED',
  'ARCHIVED',
]);
const HOLDS = new Set(['DISPUTED', 'COMPLIANCE_HOLD', 'RECONCILIATION_REQUIRED', 'REFUND_PENDING']);
const SIDES = ['buyer', 'seller'];
const own = (obj, k) => Object.hasOwn(obj, k);
const clone = v => structuredClone(v);
const time = s => Date.parse(s);
const iso = n => new Date(n).toISOString();
const rid = p => `${p}-${randomUUID()}`;
const digest = o => createHash('sha256').update(JSON.stringify(o)).digest('hex');
function createState() {
  return {
    schemaVersion: 1,
    sandbox: true,
    revision: 0,
    organisations: {},
    holdings: {},
    orders: {},
    deals: {},
    receipts: {},
    audit: [],
  };
}
const denied = () => {
  throw new DomainError('FORBIDDEN', 'Not authorised for this exchange action', 403);
};
function str(v, label, max = 150) {
  check(
    typeof v === 'string' &&
      v.trim().length > 0 &&
      v.length <= max &&
      Array.from(v).every(ch => ch.codePointAt(0) >= 32 && ch.codePointAt(0) !== 127),
    'INVALID_FIELD',
    `Invalid ${label}`
  );
  return v.trim();
}
function token(v, label) {
  const s = str(v, label, 160);
  check(
    /^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]*$/.test(s) &&
      !['constructor', 'prototype', '__proto__', 'toString', 'valueOf'].includes(s),
    'INVALID_FIELD',
    `Invalid ${label}`
  );
  return s;
}
function actorOk(a, allowUnassigned = false) {
  if (!a || !['member', 'admin', 'provider'].includes(a.role)) {
    denied();
  }
  token(a.id, 'actor');
  if (a.role === 'member' && (!allowUnassigned || (a.orgId !== null && a.orgId !== undefined))) {
    token(a.orgId, 'organisation');
  }
  return a;
}
function role(a, r) {
  if (a.role !== r) {
    denied();
  }
}
function member(a) {
  role(a, 'member');
  if (a.readOnly) {
    denied();
  }
}
function sign(a) {
  member(a);
  if (a.canSign !== true) {
    denied();
  }
}
function admin(a, scope) {
  role(a, 'admin');
  if (!Array.isArray(a.scopes) || !a.scopes.includes(scope)) {
    denied();
  }
}
function get(table, id) {
  token(id, 'reference');
  check(own(table, id), 'NOT_FOUND', 'Exchange record not found', 404);
  return table[id];
}
function party(d, a) {
  role(a, 'member');
  if (d.buyer === a.orgId) {
    return 'buyer';
  }
  if (d.seller === a.orgId) {
    return 'seller';
  }
  throw new DomainError('NOT_FOUND', 'Exchange record not found', 404);
}
function eligible(s, id, side, t) {
  const o = get(s.organisations, id);
  check(
    o.status === 'VERIFIED' &&
      t < time(o.verification.expiresAt) &&
      (side !== 'buy' || o.eligibility === 'participant'),
    'INELIGIBLE',
    'Current verification and an eligible scheme role are required',
    403
  );
  return o;
}
function windowOpen(year, t, newDeal = false) {
  check(year === RULE.schemeYear, 'INVALID_SCHEME_YEAR', 'This scheme year is not enabled');
  check(
    t >= time(RULE.opensAt) && t < time(RULE.closesAt),
    'WINDOW_CLOSED',
    'Official transfer window is closed',
    409
  );
  if (newDeal) {
    check(
      t < time(RULE.stopNewAt),
      'DEADLINE_BUFFER',
      'New business is paused near the transfer deadline',
      409
    );
  }
}
function safeDate(v, label) {
  const n = Date.parse(v);
  check(
    typeof v === 'string' && Number.isFinite(n) && /(?:Z|[+-]\d{2}:\d{2})$/.test(v),
    'INVALID_FIELD',
    `ISO time with timezone required: ${label}`
  );
  return n;
}
function holdingKey(id, year) {
  return `${id}:${year}`;
}
function holding(s, id, year, t) {
  const key = holdingKey(id, year);
  check(
    own(s.holdings, key) && t < time(s.holdings[key].expiresAt),
    'HOLDING_UNVERIFIED',
    'Current official holding evidence required',
    409
  );
  return s.holdings[key];
}
function activeAllocated(s, id, year, t, except) {
  return Object.values(s.orders)
    .filter(o => o.id !== except && o.orgId === id && o.schemeYear === year && o.side === 'sell')
    .reduce(
      (n, o) =>
        n +
        BigInt(
          o.status === 'OPEN' && t < time(o.expiresAt) ? o.remainingHalfUnits : o.reservedHalfUnits
        ),
      0n
    );
}
function setHold(s, id, year, qty, ref, a, t) {
  windowOpen(year, t);
  integer(qty, 'quantityHalfUnits');
  s.holdings[holdingKey(id, year)] = {
    orgId: id,
    schemeYear: year,
    quantityHalfUnits: qty,
    reference: token(ref, 'evidence reference'),
    reviewerId: a.id,
    checkedAt: iso(t),
    expiresAt: iso(t + DAY),
  };
}
function stateIs(d, ...states) {
  check(
    states.includes(d.status),
    'INVALID_STATE',
    'Action not available in the current state',
    409
  );
}
function next(d, status, t) {
  d.status = status;
  d.statusHistory.push({ status, at: iso(t) });
}
function version(d, c) {
  check(c.termsVersion === d.termsVersion, 'STALE_TERMS', 'Review the current terms version', 409);
}
function sameApprovals(d, field) {
  return SIDES.every(k => Boolean(d[field][k]));
}
function approve(d, field, side, a, t, snapshot) {
  check(!d[field][side], 'ALREADY_APPROVED', 'This organisation has already approved', 409);
  d[field][side] = { actorId: a.id, at: iso(t), termsVersion: d.termsVersion, hash: snapshot };
}
function validTerms(d, t) {
  check(
    t < time(d.quote.expiresAt) && t < time(d.reservation.expiresAt),
    'OFFER_EXPIRED',
    'Offer/quote has expired',
    409
  );
}
function setTerms(d, price, providerFee, t, until) {
  d.termsVersion++;
  const q = quote({
    quantityHalfUnits: d.quantityHalfUnits,
    unitPricePence: price,
    escrowFeePence: providerFee,
  });
  const v = {
    ...q,
    termsVersion: d.termsVersion,
    schemeYear: d.schemeYear,
    ruleVersion: RULE.version,
    expiresAt: iso(until),
    providerQuoteRef: rid('sandbox-fee'),
    introVersion: 'sandbox-introduction-v1',
    contractVersion: 'sandbox-bilateral-v1',
  };
  d.quote = { ...v, termsHash: digest([d.id, v]) };
  d.quoteHistory.push(clone(d.quote));
  d.termsAccepted = {};
  d.introConsents = {};
  d.contractSigned = {};
  d.quoteAccepted = {};
}
function checkDealParties(s, d, t) {
  eligible(s, d.buyer, 'buy', t);
  eligible(s, d.seller, 'sell', t);
}
function release(s, d, consume = false) {
  if (d.reservation.status !== 'ACTIVE') {
    return;
  }
  for (const id of [d.buyOrderId, d.sellOrderId]) {
    const o = s.orders[id];
    check(
      o.reservedHalfUnits >= d.quantityHalfUnits,
      'INCONSISTENT_RESERVATION',
      'Reservation requires review',
      409
    );
    o.reservedHalfUnits -= d.quantityHalfUnits;
    if (consume) {
      o.remainingHalfUnits -= d.quantityHalfUnits;
      if (o.remainingHalfUnits === 0) {
        o.status = 'FILLED';
      }
    }
  }
  d.reservation.status = consume ? 'CONSUMED' : 'RELEASED';
}
function canStop(d) {
  return ['OFFERED', 'PROVISIONALLY_ACCEPTED', 'IDENTITY_REVEALED'].includes(d.status);
}
function constrainAdmin(s, d, a, scope) {
  admin(a, scope);
  const participants = [
    s.orders[d.buyOrderId].createdBy,
    s.orders[d.sellOrderId].createdBy,
    s.organisations[d.buyer].submittedBy,
    s.organisations[d.seller].submittedBy,
    ...(d.negotiatorIds || []),
    ...['termsAccepted', 'introConsents', 'contractSigned', 'quoteAccepted', 'evidence'].flatMap(
      field => Object.values(d[field]).map(v => v.actorId || v.submittedBy)
    ),
  ];
  if ([d.buyer, d.seller].includes(a.orgId) || participants.includes(a.id)) {
    denied();
  }
}
function freeze(d, status, reason, t) {
  if (!HOLDS.has(d.status)) {
    d.preHoldStatus = d.status;
  }
  d.hold = { reason, at: iso(t) };
  next(d, status, t);
}
function redactApproval(field) {
  return { buyer: !!field.buyer, seller: !!field.seller };
}
function snapshot(d, at) {
  return { id: d.id, status: d.status, at: iso(at) };
}
function stable(v) {
  if (Array.isArray(v)) {
    return v.map(stable);
  }
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map(k => [k, stable(v[k])])
    );
  }
  return v;
}
function applyCommand(original, actor, c, options = {}) {
  actorOk(actor);
  check(
    original && original.schemaVersion === 1 && original.sandbox === true,
    'INVALID_STATE',
    'Only a sandbox exchange is supported'
  );
  check(
    c && typeof c === 'object' && !Array.isArray(c),
    'INVALID_COMMAND',
    'Invalid exchange command'
  );
  if (c.mode !== undefined) {
    check(c.mode === 'sandbox', 'SANDBOX_ONLY', 'Live operations are disabled', 403);
  }
  const type = token(c.type, 'command');
  const t =
    options.now === undefined
      ? Date.now()
      : typeof options.now === 'number'
        ? options.now
        : Date.parse(options.now);
  check(Number.isFinite(t), 'INVALID_TIME', 'Invalid server clock');
  const at = iso(t),
    a = actor,
    s = clone(original);
  const key = c.idempotencyKey === undefined ? null : token(c.idempotencyKey, 'idempotency key');
  const cacheKey = key ? digest([a.role, a.id, a.orgId ?? null, key]) : null;
  const fingerprint = digest(stable(c));
  if (cacheKey && s.receipts[cacheKey]) {
    const r = s.receipts[cacheKey];
    check(
      r.fingerprint === fingerprint,
      'IDEMPOTENCY_CONFLICT',
      'Key reused with different data',
      409
    );
    return { state: original, result: clone(r.result) };
  }
  if (c.expectedRevision !== undefined) {
    check(c.expectedRevision === s.revision, 'STALE_REVISION', 'Workspace changed', 409);
  }
  if (type.startsWith('PROVIDER_')) {
    role(a, 'provider');
    check(
      c.mode === 'sandbox' && key,
      'SANDBOX_ONLY',
      'Sandbox events require a unique event key',
      403
    );
  }
  let result;
  if (type === 'APPLY_ORG') {
    member(a);
    check(!own(s.organisations, a.orgId), 'ALREADY_APPLIED', 'Organisation already exists', 409);
    const registryId = token(c.registryId, 'registered identifier'),
      legalName = str(c.legalName, 'legal name');
    check(
      ['participant', 'certificateHolder'].includes(c.eligibility),
      'INVALID_ELIGIBILITY',
      'Unknown registry role'
    );
    check(
      !Object.values(s.organisations).some(
        o => o.registryId.toUpperCase() === registryId.toUpperCase()
      ),
      'REGISTRATION_REVIEW',
      'Registration requires review',
      409
    );
    s.organisations[a.orgId] = {
      id: a.orgId,
      legalName,
      registryId,
      eligibility: c.eligibility,
      status: 'PENDING',
      submittedBy: a.id,
      submittedAt: at,
      verification: null,
    };
    result = { id: a.orgId, status: 'PENDING' };
  } else if (type === 'VERIFY_ORG') {
    admin(a, 'verify');
    const o = get(s.organisations, c.orgId);
    if (a.orgId === o.id || a.id === o.submittedBy) {
      denied();
    }
    check(typeof c.approved === 'boolean', 'INVALID_FIELD', 'Approval must be true or false');
    const ref = token(c.reference, 'verification reference');
    o.status = c.approved ? 'VERIFIED' : 'SUSPENDED';
    o.verification = {
      reference: ref,
      reviewerId: a.id,
      checkedAt: at,
      expiresAt: iso(t + 90 * DAY),
    };
    if (!c.approved) {
      for (const d of Object.values(s.deals)) {
        if ([d.buyer, d.seller].includes(o.id) && !TERMINAL.has(d.status)) {
          freeze(d, 'COMPLIANCE_HOLD', 'Participant suspended', t);
        }
      }
    }
    result = { id: o.id, status: o.status };
  } else if (type === 'VERIFY_HOLDING') {
    admin(a, 'verify');
    const o = eligible(s, c.orgId, 'sell', t);
    if (o.id === a.orgId || o.submittedBy === a.id) {
      denied();
    }
    setHold(s, o.id, c.schemeYear, c.quantityHalfUnits, c.reference, a, t);
    if (activeAllocated(s, o.id, c.schemeYear, t) > BigInt(c.quantityHalfUnits)) {
      for (const d of Object.values(s.deals)) {
        if (d.seller === o.id && d.schemeYear === c.schemeYear && !TERMINAL.has(d.status)) {
          freeze(d, 'COMPLIANCE_HOLD', 'Registered holding below commitments', t);
        }
      }
    }
    result = { id: o.id, status: 'CHECKED' };
  } else if (type === 'CREATE_ORDER') {
    member(a);
    check(['buy', 'sell'].includes(c.side), 'INVALID_SIDE', 'Choose buy or sell');
    eligible(s, a.orgId, c.side, t);
    windowOpen(c.schemeYear, t, true);
    const q = integer(c.quantityHalfUnits, 'quantityHalfUnits', 1);
    const min = integer(c.minLotHalfUnits ?? c.minimumLotHalfUnits ?? 1, 'minLotHalfUnits', 1);
    check(min <= q, 'INVALID_AMOUNT', 'Minimum lot exceeds quantity');
    const p =
      c.side === 'buy' && (c.unitPricePence === null || c.unitPricePence === undefined)
        ? null
        : integer(c.unitPricePence, 'unitPricePence', 1);
    if (p !== null) {
      quote({ quantityHalfUnits: q, unitPricePence: p, escrowFeePence: 0 });
    }
    if (c.side === 'sell') {
      const h = holding(s, a.orgId, c.schemeYear, t);
      check(
        BigInt(q) + activeAllocated(s, a.orgId, c.schemeYear, t) <= BigInt(h.quantityHalfUnits),
        'INSUFFICIENT_HOLDING',
        'Quantity exceeds verified uncommitted inventory',
        409
      );
    }
    const exp = c.expiresAt
      ? safeDate(c.expiresAt, 'expiry')
      : Math.min(t + 7 * DAY, time(RULE.stopNewAt));
    check(
      exp > t && exp <= time(RULE.closesAt),
      'INVALID_EXPIRY',
      'Expiry outside transfer window'
    );
    const id = rid('request');
    s.orders[id] = {
      id,
      orgId: a.orgId,
      createdBy: a.id,
      side: c.side,
      schemeYear: c.schemeYear,
      ruleVersion: RULE.version,
      quantityHalfUnits: q,
      remainingHalfUnits: q,
      reservedHalfUnits: 0,
      minLotHalfUnits: min,
      unitPricePence: p,
      status: 'OPEN',
      createdAt: at,
      expiresAt: iso(exp),
    };
    result = { id, status: 'OPEN' };
  } else if (type === 'EDIT_ORDER') {
    member(a);
    const o = get(s.orders, c.orderId);
    if (o.orgId !== a.orgId) {
      throw new DomainError('NOT_FOUND', 'Exchange record not found', 404);
    }
    check(
      o.status === 'OPEN' && !o.reservedHalfUnits && o.remainingHalfUnits === o.quantityHalfUnits,
      'REQUEST_UNAVAILABLE',
      'Only an unfilled, unreserved open request may change',
      409
    );
    check(
      c.schemeYear === o.schemeYear,
      'INVALID_SCHEME_YEAR',
      'Use a new request for a different vintage'
    );
    windowOpen(o.schemeYear, t, true);
    eligible(s, a.orgId, o.side, t);
    check(t < time(o.expiresAt), 'OFFER_EXPIRED', 'Submit a new request after expiry', 409);
    const q = integer(c.quantityHalfUnits, 'quantityHalfUnits', 1);
    const min = integer(
      c.minLotHalfUnits ?? c.minimumLotHalfUnits ?? o.minLotHalfUnits,
      'minLotHalfUnits',
      1
    );
    check(min <= q, 'INVALID_AMOUNT', 'Minimum lot exceeds quantity');
    const price =
      o.side === 'buy' && c.unitPricePence === null
        ? null
        : integer(c.unitPricePence, 'unitPricePence', 1);
    if (price !== null) {
      quote({ quantityHalfUnits: q, unitPricePence: price, escrowFeePence: 0 });
    }
    if (o.side === 'sell') {
      check(
        activeAllocated(s, a.orgId, o.schemeYear, t, o.id) + BigInt(q) <=
          BigInt(holding(s, a.orgId, o.schemeYear, t).quantityHalfUnits),
        'INSUFFICIENT_HOLDING',
        'Quantity exceeds available verified inventory',
        409
      );
    }
    const exp = c.expiresAt ? safeDate(c.expiresAt, 'expiry') : time(o.expiresAt);
    check(
      exp > t && exp <= time(RULE.closesAt),
      'INVALID_EXPIRY',
      'Expiry outside transfer window'
    );
    Object.assign(o, {
      unitPricePence: price,
      quantityHalfUnits: q,
      remainingHalfUnits: q,
      minLotHalfUnits: min,
      expiresAt: iso(exp),
    });
    result = { id: o.id, status: o.status };
  } else if (type === 'WITHDRAW_ORDER') {
    member(a);
    const o = get(s.orders, c.orderId);
    if (o.orgId !== a.orgId) {
      throw new DomainError('NOT_FOUND', 'Exchange record not found', 404);
    }
    check(
      o.status === 'OPEN' && o.reservedHalfUnits === 0,
      'RESERVED',
      'Cannot withdraw an inactive or reserved request',
      409
    );
    o.status = 'WITHDRAWN';
    result = { id: o.id, status: o.status };
  } else if (type === 'MATCH') {
    admin(a, 'match');
    const b = get(s.orders, c.buyOrderId),
      v = get(s.orders, c.sellOrderId);
    check(
      b.side === 'buy' && v.side === 'sell' && b.orgId !== v.orgId && b.schemeYear === v.schemeYear,
      'INVALID_MATCH',
      'Requests are not compatible'
    );
    if ([b.orgId, v.orgId].includes(a.orgId) || [b.createdBy, v.createdBy].includes(a.id)) {
      denied();
    }
    const q = integer(c.quantityHalfUnits, 'quantityHalfUnits', 1),
      p = integer(c.unitPricePence, 'unitPricePence', 1);
    check(
      v.unitPricePence <= p && (b.unitPricePence === null || p <= b.unitPricePence),
      'PRICE_OUTSIDE_REQUEST',
      'Match price outside compatible limits',
      409
    );
    for (const o of [b, v]) {
      check(
        o.status === 'OPEN' &&
          t < time(o.expiresAt) &&
          q >= o.minLotHalfUnits &&
          q <= o.remainingHalfUnits - o.reservedHalfUnits,
        'REQUEST_UNAVAILABLE',
        'Request cannot fulfil that lot',
        409
      );
    }
    windowOpen(b.schemeYear, t, true);
    eligible(s, b.orgId, 'buy', t);
    eligible(s, v.orgId, 'sell', t);
    const h = holding(s, v.orgId, v.schemeYear, t);
    check(
      activeAllocated(s, v.orgId, v.schemeYear, t) <= BigInt(h.quantityHalfUnits),
      'INSUFFICIENT_HOLDING',
      'Holding no longer covers commitments',
      409
    );
    const exp = Math.min(t + 24 * HOUR, time(b.expiresAt), time(v.expiresAt), time(RULE.closesAt));
    const id = rid('deal');
    const d = {
      id,
      buyer: b.orgId,
      seller: v.orgId,
      buyOrderId: b.id,
      sellOrderId: v.id,
      schemeYear: b.schemeYear,
      quantityHalfUnits: q,
      termsVersion: 0,
      statusHistory: [],
      reservation: { quantityHalfUnits: q, status: 'ACTIVE', expiresAt: iso(exp) },
      quoteHistory: [],
      negotiatorIds: [],
      identities: null,
      contract: null,
      escrow: null,
      evidence: {},
      reviews: [],
      settlement: { sellerPaidPence: 0, commissionReceivedPence: 0 },
      hold: null,
    };
    setTerms(d, p, c.escrowFeePence, t, exp);
    next(d, 'OFFERED', t);
    b.reservedHalfUnits += q;
    v.reservedHalfUnits += q;
    s.deals[id] = d;
    result = snapshot(d, t);
  } else {
    const d = get(s.deals, c.dealId);
    if (a.role === 'member') {
      party(d, a);
      eligible(s, a.orgId, 'sell', t);
    }
    const action = field => {
      member(a);
      const side = party(d, a);
      checkDealParties(s, d, t);
      version(d, c);
      validTerms(d, t);
      approve(d, field, side, a, t, d.quote.termsHash);
      if (field === 'termsAccepted') {
        d.negotiatorIds = Array.from(new Set([...(d.negotiatorIds || []), a.id]));
      }
    };
    if (type === 'COUNTER') {
      member(a);
      party(d, a);
      stateIs(d, 'OFFERED');
      version(d, c);
      validTerms(d, t);
      checkDealParties(s, d, t);
      d.negotiatorIds = Array.from(new Set([...(d.negotiatorIds || []), a.id]));
      setTerms(
        d,
        integer(c.unitPricePence, 'unitPricePence', 1),
        d.quote.escrowFeePence,
        t,
        time(d.reservation.expiresAt)
      );
    } else if (type === 'ACCEPT_TERMS') {
      stateIs(d, 'OFFERED');
      action('termsAccepted');
      if (sameApprovals(d, 'termsAccepted')) {
        next(d, 'PROVISIONALLY_ACCEPTED', t);
      }
    } else if (type === 'CONSENT_INTRO') {
      stateIs(d, 'PROVISIONALLY_ACCEPTED');
      action('introConsents');
      if (sameApprovals(d, 'introConsents')) {
        d.identities = {};
        for (const side of SIDES) {
          const o = get(s.organisations, d[side]);
          d.identities[side] = { legalName: o.legalName, registryId: o.registryId };
        }
        const document = {
          template: d.quote.contractVersion,
          termsHash: d.quote.termsHash,
          identities: clone(d.identities),
          scope: 'NON_BINDING_SANDBOX',
        };
        d.contract = { ...document, documentHash: digest(document) };
        next(d, 'IDENTITY_REVEALED', t);
      }
    } else if (type === 'SIGN_CONTRACT') {
      stateIs(d, 'IDENTITY_REVEALED');
      sign(a);
      version(d, c);
      validTerms(d, t);
      checkDealParties(s, d, t);
      const side = party(d, a);
      check(
        c.contractHash === d.contract.documentHash,
        'CONTRACT_CHANGED',
        'Review and approve the current contract document',
        409
      );
      if (
        s.orders[side === 'buyer' ? d.buyOrderId : d.sellOrderId].createdBy === a.id ||
        (d.negotiatorIds || []).includes(a.id)
      ) {
        denied();
      }
      approve(d, 'contractSigned', side, a, t, d.contract.documentHash);
      if (sameApprovals(d, 'contractSigned')) {
        next(d, 'CONTRACT_SIGNED', t);
      }
    } else if (type === 'ACCEPT_QUOTE') {
      stateIs(d, 'CONTRACT_SIGNED');
      sign(a);
      action('quoteAccepted');
      if (sameApprovals(d, 'quoteAccepted')) {
        next(d, 'ESCROW_READY', t);
      }
    } else if (type === 'OPEN_ESCROW') {
      constrainAdmin(s, d, a, 'escrow');
      stateIs(d, 'ESCROW_READY');
      version(d, c);
      validTerms(d, t);
      checkDealParties(s, d, t);
      d.escrow = {
        mode: 'sandbox',
        reference: rid('sandbox-escrow'),
        currency: 'GBP',
        expectedPence: d.quote.buyerTotalPence,
        status: 'PROPOSED',
      };
      next(d, 'ESCROW_PROPOSED', t);
    } else if (type.startsWith('PROVIDER_')) {
      providerEvent(s, d, a, c, t);
    } else if (type === 'RECHECK_HOLDING') {
      constrainAdmin(s, d, a, 'verify');
      stateIs(d, 'FUNDED_PROTECTED');
      checkDealParties(s, d, t);
      windowOpen(d.schemeYear, t);
      const q = integer(c.quantityHalfUnits, 'quantityHalfUnits');
      setHold(s, d.seller, d.schemeYear, q, c.reference, a, t);
      if (activeAllocated(s, d.seller, d.schemeYear, t) > BigInt(q)) {
        for (const other of Object.values(s.deals)) {
          if (
            other.seller === d.seller &&
            other.schemeYear === d.schemeYear &&
            !TERMINAL.has(other.status)
          ) {
            freeze(other, 'COMPLIANCE_HOLD', 'Insufficient verified available units', t);
          }
        }
      } else {
        d.recheck = {
          reviewerId: a.id,
          checkedAt: at,
          expiresAt: iso(Math.min(t + HOUR, time(RULE.closesAt))),
          reference: token(c.reference, 'official evidence'),
        };
        next(d, 'CREDITS_REVERIFIED', t);
      }
    } else if (type === 'SUBMIT_EVIDENCE') {
      member(a);
      const side = party(d, a);
      stateIs(d, 'CREDITS_REVERIFIED', 'TRANSFER_PENDING');
      windowOpen(d.schemeYear, t);
      checkDealParties(s, d, t);
      check(!d.evidence[side], 'ALREADY_SUBMITTED', 'Evidence already submitted', 409);
      const ev = {
        registryReference: token(c.registryReference, 'official transfer reference'),
        quantityHalfUnits: integer(c.quantityHalfUnits, 'quantityHalfUnits', 1),
        schemeYear: str(c.schemeYear, 'year'),
        sellerRegistryId: token(c.sellerRegistryId, 'seller registry ID'),
        buyerRegistryId: token(c.buyerRegistryId, 'buyer registry ID'),
        evidenceRef: token(c.evidenceRef, 'restricted evidence reference'),
        at,
        submittedBy: a.id,
      };
      d.evidence[side] = ev;
      const other = d.evidence[side === 'seller' ? 'buyer' : 'seller'];
      if (
        t >= time(d.recheck.expiresAt) ||
        ev.quantityHalfUnits !== d.quantityHalfUnits ||
        ev.schemeYear !== d.schemeYear ||
        ev.sellerRegistryId !== d.identities.seller.registryId ||
        ev.buyerRegistryId !== d.identities.buyer.registryId ||
        (other &&
          (other.registryReference !== ev.registryReference ||
            other.evidenceRef === ev.evidenceRef ||
            other.submittedBy === a.id)) ||
        Object.values(s.deals).some(
          x =>
            x.id !== d.id &&
            Object.values(x.evidence).some(
              e => e.registryReference.toUpperCase() === ev.registryReference.toUpperCase()
            )
        )
      ) {
        freeze(
          d,
          'RECONCILIATION_REQUIRED',
          'Official evidence requires independent reconciliation',
          t
        );
      } else if (d.status !== 'TRANSFER_PENDING') {
        next(d, 'TRANSFER_PENDING', t);
      }
    } else if (type === 'REVIEW_TRANSFER') {
      constrainAdmin(s, d, a, 'review');
      stateIs(d, 'TRANSFER_PENDING');
      checkDealParties(s, d, t);
      check(
        d.evidence.buyer && d.evidence.seller,
        'EVIDENCE_INCOMPLETE',
        'Independent evidence from both counterparties required',
        409
      );
      if (
        [
          d.evidence.buyer.submittedBy,
          d.evidence.seller.submittedBy,
          ...d.reviews.map(r => r.reviewerId),
        ].includes(a.id)
      ) {
        denied();
      }
      const ref = token(c.reference, 'independent verification reference');
      check(
        ![
          d.evidence.buyer.evidenceRef,
          d.evidence.seller.evidenceRef,
          ...d.reviews.map(r => r.reference),
        ].includes(ref),
        'INDEPENDENT_REVIEW_REQUIRED',
        'A distinct official verification record is required'
      );
      d.reviews.push({ reviewerId: a.id, at, reference: ref });
      if (d.reviews.length === 2) {
        const h = s.holdings[holdingKey(d.seller, d.schemeYear)];
        if (!h || h.quantityHalfUnits < d.quantityHalfUnits) {
          freeze(d, 'RECONCILIATION_REQUIRED', 'Recorded inventory requires reconciliation', t);
        } else {
          h.quantityHalfUnits -= d.quantityHalfUnits;
          release(s, d, true);
          next(d, 'OFFICIAL_TRANSFER_CONFIRMED', t);
        }
      }
    } else if (type === 'DISPUTE') {
      if (a.role === 'admin') {
        constrainAdmin(s, d, a, 'review');
      } else {
        member(a);
      }
      check(
        !TERMINAL.has(d.status) && d.status !== 'DISPUTED',
        'INVALID_STATE',
        'Deal is not open to a new dispute',
        409
      );
      const reason = str(c.reason, 'reason', 600);
      if (HOLDS.has(d.status)) {
        // A dispute is recorded without weakening an existing payment or
        // compliance hold; these require separate source reconciliation.
        d.dispute = { reason, at };
      } else {
        freeze(d, 'DISPUTED', reason, t);
      }
    } else if (type === 'CANCEL' || type === 'EXPIRE') {
      if (type === 'EXPIRE') {
        constrainAdmin(s, d, a, 'match');
        check(
          t >= time(d.reservation.expiresAt),
          'NOT_EXPIRED',
          'Reservation has not expired',
          409
        );
      } else if (a.role === 'admin') {
        constrainAdmin(s, d, a, 'review');
      } else {
        member(a);
      }
      if (type === 'CANCEL') {
        str(c.reason, 'reason', 600);
      }
      check(
        canStop(d) ||
          (HOLDS.has(d.status) &&
            !d.escrow &&
            !sameApprovals(d, 'contractSigned') &&
            a.role === 'admin'),
        'MANUAL_REVIEW_REQUIRED',
        'Binding, funded or delivery-stage deals require independent resolution',
        409
      );
      release(s, d);
      next(d, type === 'CANCEL' ? 'CANCELLED' : 'EXPIRED', t);
    } else if (type === 'REQUEST_REFUND') {
      constrainAdmin(s, d, a, 'review');
      stateIs(d, 'FUNDED_PROTECTED', 'DISPUTED', 'COMPLIANCE_HOLD');
      check(
        d.escrow?.status === 'PROTECTED' && !d.recheck && !Object.keys(d.evidence).length,
        'MANUAL_REVIEW_REQUIRED',
        'Delivery may have started: no automatic refund',
        409
      );
      d.hold = { reason: str(c.reason, 'reason'), at };
      next(d, 'REFUND_PENDING', t);
    } else if (type === 'ARCHIVE') {
      constrainAdmin(s, d, a, 'review');
      stateIs(d, 'SETTLED');
      next(d, 'ARCHIVED', t);
    } else {
      throw new DomainError('INVALID_COMMAND', 'Unsupported exchange action');
    }
    result = snapshot(d, t);
  }
  s.revision = safe(BigInt(s.revision) + 1n);
  s.audit.push({
    seq: s.revision,
    type,
    ref: result.id,
    actorId: a.id,
    at,
    status: result.status,
    ...(typeof c.reason === 'string' ? { reason: c.reason.slice(0, 600) } : {}),
    ...(own(s.deals, result.id) ? { termsVersion: s.deals[result.id].termsVersion } : {}),
  });
  if (cacheKey) {
    s.receipts[cacheKey] = { fingerprint, result: clone(result) };
  }
  return { state: s, result };
}

function providerEvent(s, d, a, c, t) {
  role(a, 'provider');
  check(
    d.escrow && c.providerRef === d.escrow.reference,
    'PROVIDER_REFERENCE_MISMATCH',
    'Unknown proposal reference',
    409
  );
  const at = iso(t),
    e = d.escrow,
    q = d.quote;
  function mismatch() {
    freeze(
      d,
      'RECONCILIATION_REQUIRED',
      'Sandbox provider record differs from the agreed payment waterfall',
      t
    );
  }
  // The adapter is a trusted sandbox-only event source, never an HTTP customer or a UI button.
  if (c.type === 'PROVIDER_ACCEPTED') {
    stateIs(d, 'ESCROW_PROPOSED');
    validTerms(d, t);
    e.status = 'ACCEPTED';
    next(d, 'FUNDING_PENDING', t);
  } else if (c.type === 'PROVIDER_DECLINED') {
    stateIs(d, 'ESCROW_PROPOSED', 'FUNDING_PENDING');
    e.status = 'DECLINED';
    release(s, d);
    next(d, 'PROVIDER_DECLINED', t);
  } else if (c.type === 'PROVIDER_FUNDED') {
    stateIs(d, 'FUNDING_PENDING');
    integer(c.amountPence, 'amountPence');
    if (
      c.currency !== 'GBP' ||
      c.amountPence !== q.buyerTotalPence ||
      c.cleared !== true ||
      c.protected !== true ||
      c.payerRegistryId !== d.identities.buyer.registryId ||
      t >= time(q.expiresAt)
    ) {
      return mismatch();
    }
    checkDealParties(s, d, t);
    e.status = 'PROTECTED';
    e.protectedAt = at;
    next(d, 'FUNDED_PROTECTED', t);
  } else if (c.type === 'PROVIDER_RELEASE_PENDING') {
    // A genuine referee determination may overcome a post-delivery dispute,
    // but never incomplete delivery, compliance suspension or amount mismatch.
    const referee =
      d.status === 'DISPUTED' &&
      d.preHoldStatus === 'OFFICIAL_TRANSFER_CONFIRMED' &&
      d.reviews.length === 2 &&
      d.reservation.status === 'CONSUMED' &&
      c.releaseAuthority === 'INDEPENDENT_REFEREE';
    if (!referee) {
      stateIs(d, 'OFFICIAL_TRANSFER_CONFIRMED');
    }
    checkDealParties(s, d, t);
    if (referee) {
      d.resolvedHold = clone(d.hold);
      d.hold = null;
    }
    if (c.releaseAuthority !== 'BOTH_PARTIES' && c.releaseAuthority !== 'INDEPENDENT_REFEREE') {
      return mismatch();
    }
    e.releaseAuthority = c.releaseAuthority;
    e.status = 'RELEASE_PENDING';
    next(d, 'RELEASE_PENDING', t);
  } else if (c.type === 'PROVIDER_SELLER_PAID') {
    stateIs(d, 'RELEASE_PENDING');
    integer(c.sellerPaidPence, 'sellerPaidPence');
    if (
      c.currency !== 'GBP' ||
      c.sellerPaidPence !== q.sellerNetPence ||
      c.sellerRegistryId !== d.identities.seller.registryId
    ) {
      return mismatch();
    }
    e.sellerPaidAt = at;
    d.settlement.sellerPaidPence = c.sellerPaidPence;
    next(d, 'SELLER_PAID', t);
  } else if (c.type === 'PROVIDER_SETTLED') {
    stateIs(d, 'SELLER_PAID');
    integer(c.commissionReceivedPence, 'commissionReceivedPence');
    integer(c.escrowFeePence, 'escrowFeePence');
    if (
      c.currency !== 'GBP' ||
      d.settlement.sellerPaidPence !== q.sellerNetPence ||
      c.commissionReceivedPence !== q.platformFeePence ||
      c.escrowFeePence !== q.escrowFeePence ||
      Object.values(s.deals).some(
        other =>
          other.id !== d.id &&
          other.settlement.remittanceRef &&
          other.settlement.remittanceRef.toUpperCase() === String(c.remittanceRef).toUpperCase()
      )
    ) {
      return mismatch();
    }
    d.settlement.commissionReceivedPence = c.commissionReceivedPence;
    d.settlement.remittanceRef = token(c.remittanceRef, 'remittance reference');
    d.settlement.reconciledAt = at;
    e.status = 'SETTLED';
    next(d, 'SETTLED', t);
  } else if (c.type === 'PROVIDER_REFUNDED') {
    stateIs(d, 'REFUND_PENDING');
    const refund = integer(c.refundedPence, 'refundedPence'),
      charge = integer(c.providerChargePence, 'providerChargePence');
    // Model only full refund or a fee explicitly disclosed in the agreed sandbox quote.
    if (
      c.currency !== 'GBP' ||
      charge > q.escrowFeePence ||
      BigInt(refund) + BigInt(charge) !== BigInt(q.buyerTotalPence) ||
      c.payerRegistryId !== d.identities.buyer.registryId
    ) {
      return mismatch();
    }
    e.status = 'REFUNDED';
    e.refundedPence = refund;
    e.providerChargePence = charge;
    release(s, d);
    next(d, 'REFUNDED', t);
  } else {
    throw new DomainError('INVALID_COMMAND', 'Unsupported sandbox provider event');
  }
}
function available(d, s, a, t) {
  if (a.role !== 'member' || a.readOnly) {
    return [];
  }
  const side = party(d, a),
    v = d.status,
    out = [];
  if (!TERMINAL.has(v) && v !== 'DISPUTED') {
    out.push('DISPUTE');
  }
  if (canStop(d)) {
    out.push('CANCEL');
  }
  if (HOLDS.has(v)) {
    return out;
  }
  const valid = SIDES.every(
    k =>
      s.organisations[d[k]].status === 'VERIFIED' &&
      t < time(s.organisations[d[k]].verification.expiresAt)
  );
  if (!valid) {
    return out;
  }
  if (t < time(d.quote.expiresAt)) {
    if (v === 'OFFERED') {
      out.push('COUNTER');
      if (!d.termsAccepted[side]) {
        out.push('ACCEPT_TERMS');
      }
    }
    if (v === 'PROVISIONALLY_ACCEPTED' && !d.introConsents[side]) {
      out.push('CONSENT_INTRO');
    }
    if (
      v === 'IDENTITY_REVEALED' &&
      a.canSign === true &&
      !d.contractSigned[side] &&
      s.orders[side === 'buyer' ? d.buyOrderId : d.sellOrderId].createdBy !== a.id &&
      !(d.negotiatorIds || []).includes(a.id)
    ) {
      out.push('SIGN_CONTRACT');
    }
    if (v === 'CONTRACT_SIGNED' && a.canSign === true && !d.quoteAccepted[side]) {
      out.push('ACCEPT_QUOTE');
    }
  }
  if (
    ['CREDITS_REVERIFIED', 'TRANSFER_PENDING'].includes(v) &&
    t < time(RULE.closesAt) &&
    !d.evidence[side]
  ) {
    out.push('SUBMIT_EVIDENCE');
  }
  return out;
}
function projectState(s, a, options = {}) {
  actorOk(a, true);
  if (a.role === 'provider') {
    denied();
  }
  const t =
    options.now === undefined
      ? Date.now()
      : typeof options.now === 'number'
        ? options.now
        : time(options.now);
  const staff = a.role === 'admin',
    scope = name => staff && Array.isArray(a.scopes) && a.scopes.includes(name);
  const org = a.orgId && Object.hasOwn(s.organisations, a.orgId) ? s.organisations[a.orgId] : null;
  const active = !staff && org?.status === 'VERIFIED' && t < time(org.verification.expiresAt);
  const orgs = Object.values(s.organisations).filter(
    o => scope('verify') || (!staff && o.id === a.orgId)
  );
  const orders = Object.values(s.orders).filter(
    o => scope('match') || (active && o.orgId === a.orgId)
  );
  const deals = Object.values(s.deals).filter(
    d =>
      scope('review') ||
      scope('escrow') ||
      scope('match') ||
      (!staff &&
        org &&
        (active || (org.verification && !TERMINAL.has(d.status))) &&
        [d.buyer, d.seller].includes(a.orgId))
  );
  // Global activity counts can leak the trading activity of unrelated firms.
  const refs = new Set([...orgs, ...orders, ...deals].map(x => x.id));
  const result = {
    revision: scope('audit') ? s.revision : s.audit.filter(e => refs.has(e.ref)).length,
    sandbox: true,
    schemeRule: RULE,
    organisations: orgs.map(o => ({
      id: o.id,
      status: o.status,
      legalName: o.legalName,
      registryId: o.registryId,
      eligibility: o.eligibility,
      submittedAt: o.submittedAt,
      verification: o.verification
        ? scope('verify')
          ? clone(o.verification)
          : { checkedAt: o.verification.checkedAt, expiresAt: o.verification.expiresAt }
        : null,
      holdings: Object.values(s.holdings)
        .filter(h => (scope('verify') || active) && h.orgId === o.id)
        .map(h => ({
          schemeYear: h.schemeYear,
          quantityHalfUnits: h.quantityHalfUnits,
          checkedAt: h.checkedAt,
          expiresAt: h.expiresAt,
          ...(scope('verify') ? { reference: h.reference } : {}),
        })),
    })),
    orders: orders.map(({ createdBy: _createdBy, orgId, ...o }) => ({
      ...clone(o),
      ...(scope('match') ? { orgId } : {}),
      availableHalfUnits:
        o.status === 'OPEN' && t < time(o.expiresAt)
          ? o.remainingHalfUnits - o.reservedHalfUnits
          : 0,
    })),
    deals: deals.map(d => {
      const side = a.role === 'member' ? party(d, a) : null;
      const publicReference = `EX-${d.id.slice(5, 13).toUpperCase()}`;
      if (side && !active) {
        return {
          id: d.id,
          side,
          publicReference,
          status: d.status,
          schemeYear: d.schemeYear,
          restricted: true,
          statusHistory: clone(d.statusHistory),
          quote: null,
          contract: null,
          escrow: null,
          settlement: null,
          actions: [],
        };
      }
      const canFinance = Boolean(side || scope('escrow') || scope('review'));
      const evidence = canFinance
        ? Object.fromEntries(
            Object.entries(d.evidence).map(([k, v]) => [
              k,
              scope('review') || k === side
                ? {
                    ...(scope('review')
                      ? { sellerRegistryId: v.sellerRegistryId, buyerRegistryId: v.buyerRegistryId }
                      : {}),
                    registryReference: v.registryReference,
                    evidenceRef: v.evidenceRef,
                    quantityHalfUnits: v.quantityHalfUnits,
                    schemeYear: v.schemeYear,
                    at: v.at,
                  }
                : { received: true, at: v.at },
            ])
          )
        : {};
      return {
        id: d.id,
        side,
        publicReference,
        minLotHalfUnits: Math.max(
          s.orders[d.buyOrderId].minLotHalfUnits,
          s.orders[d.sellOrderId].minLotHalfUnits
        ),
        status: d.status,
        schemeYear: d.schemeYear,
        quantityHalfUnits: d.quantityHalfUnits,
        termsVersion: d.termsVersion,
        quote: clone(d.quote),
        quoteHistory: clone(d.quoteHistory),
        reservation: clone(d.reservation),
        identities: side || scope('review') || scope('escrow') ? clone(d.identities) : null,
        contract:
          d.contract && (side || scope('review'))
            ? {
                documentHash: d.contract.documentHash,
                template: d.contract.template,
                scope: d.contract.scope,
              }
            : null,
        termsAccepted: redactApproval(d.termsAccepted),
        introConsents: redactApproval(d.introConsents),
        contractSigned: redactApproval(d.contractSigned),
        quoteAccepted: redactApproval(d.quoteAccepted),
        ownOrderId: side === 'seller' ? d.sellOrderId : side === 'buyer' ? d.buyOrderId : undefined,
        escrow: canFinance ? clone(d.escrow) : null,
        evidence,
        reviewCount: d.reviews.length,
        ...(scope('review') ? { reviews: clone(d.reviews) } : {}),
        settlement: canFinance ? clone(d.settlement) : null,
        hold: d.hold
          ? { at: d.hold.at, ...(scope('review') ? { reason: d.hold.reason } : {}) }
          : null,
        statusHistory: clone(d.statusHistory),
        actions: available(d, s, a, t),
      };
    }),
  };
  if (scope('finance')) {
    result.financeTransactions = Object.values(s.deals).map(d => ({
      id: d.id,
      status: d.status,
      schemeYear: d.schemeYear,
      quantityHalfUnits: d.quantityHalfUnits,
      quote: clone(d.quote),
      settlement: clone(d.settlement),
      escrow: d.escrow ? { reference: d.escrow.reference, status: d.escrow.status } : null,
    }));
  }
  if (scope('audit')) {
    result.audit = clone(s.audit);
  }
  return result;
}
module.exports = { createState, quote, applyCommand, projectState, DomainError, SCHEME_RULE: RULE };
