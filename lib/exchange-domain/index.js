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
// Do not let a later routine compliance hold erase the fact that external
// amounts or delivery evidence disagree, or that a refund is in progress.
const HOLD_PRIORITY = Object.freeze({
  DISPUTED: 1,
  COMPLIANCE_HOLD: 2,
  REFUND_PENDING: 3,
  RECONCILIATION_REQUIRED: 4,
});
const SIDES = ['buyer', 'seller'];
const own = (obj, fieldKey) => Object.hasOwn(obj, fieldKey);
const clone = value => structuredClone(value);
const time = state => Date.parse(state);
const iso = number => new Date(number).toISOString();
const rid = pricePence => `${pricePence}-${randomUUID()}`;
const digest = record => createHash('sha256').update(JSON.stringify(record)).digest('hex');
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
function str(value, label, max = 150) {
  check(
    typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= max &&
      Array.from(value).every(
        character => character.codePointAt(0) >= 32 && character.codePointAt(0) !== 127
      ),
    'INVALID_FIELD',
    `Invalid ${label}`
  );
  return value.trim();
}
function token(value, label) {
  const state = str(value, label, 160);
  check(
    /^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]*$/.test(state) &&
      !['constructor', 'prototype', '__proto__', 'toString', 'valueOf'].includes(state),
    'INVALID_FIELD',
    `Invalid ${label}`
  );
  return state;
}
function actorOk(actor, allowUnassigned = false) {
  if (!actor || !['member', 'admin', 'provider'].includes(actor.role)) {
    denied();
  }
  token(actor.id, 'actor');
  if (
    actor.role === 'member' &&
    (!allowUnassigned || (actor.orgId !== null && actor.orgId !== undefined))
  ) {
    token(actor.orgId, 'organisation');
  }
  return actor;
}
function role(actor, expectedRole) {
  if (actor.role !== expectedRole) {
    denied();
  }
}
function member(actor) {
  role(actor, 'member');
  if (actor.readOnly) {
    denied();
  }
}
function sign(actor) {
  member(actor);
  if (actor.canSign !== true) {
    denied();
  }
}
function admin(actor, scope) {
  role(actor, 'admin');
  if (!Array.isArray(actor.scopes) || !actor.scopes.includes(scope)) {
    denied();
  }
}
function get(table, id) {
  token(id, 'reference');
  check(own(table, id), 'NOT_FOUND', 'Exchange record not found', 404);
  return table[id];
}
function party(deal, actor) {
  role(actor, 'member');
  if (deal.buyer === actor.orgId) {
    return 'buyer';
  }
  if (deal.seller === actor.orgId) {
    return 'seller';
  }
  throw new DomainError('NOT_FOUND', 'Exchange record not found', 404);
}
function eligible(state, id, side, timestamp) {
  const organisation = get(state.organisations, id);
  check(
    organisation.status === 'VERIFIED' &&
      timestamp < time(organisation.verification.expiresAt) &&
      (side !== 'buy' || organisation.eligibility === 'participant'),
    'INELIGIBLE',
    'Current verification and an eligible scheme role are required',
    403
  );
  return organisation;
}
function windowOpen(year, timestamp, newDeal = false) {
  check(year === RULE.schemeYear, 'INVALID_SCHEME_YEAR', 'This scheme year is not enabled');
  check(
    timestamp >= time(RULE.opensAt) && timestamp < time(RULE.closesAt),
    'WINDOW_CLOSED',
    'Official transfer window is closed',
    409
  );
  if (newDeal) {
    check(
      timestamp < time(RULE.stopNewAt),
      'DEADLINE_BUFFER',
      'New business is paused near the transfer deadline',
      409
    );
  }
}
function safeDate(value, label) {
  const parsedTime = Date.parse(value);
  check(
    typeof value === 'string' &&
      Number.isFinite(parsedTime) &&
      /(?:Z|[+-]\d{2}:\d{2})$/.test(value),
    'INVALID_FIELD',
    `ISO time with timezone required: ${label}`
  );
  return parsedTime;
}
function holdingKey(id, year) {
  return `${id}:${year}`;
}
function holding(state, id, year, timestamp) {
  const key = holdingKey(id, year);
  check(
    own(state.holdings, key) && timestamp < time(state.holdings[key].expiresAt),
    'HOLDING_UNVERIFIED',
    'Current official holding evidence required',
    409
  );
  return state.holdings[key];
}
function activeAllocated(state, id, year, timestamp, except) {
  return Object.values(state.orders)
    .filter(
      order =>
        order.id !== except &&
        order.orgId === id &&
        order.schemeYear === year &&
        order.side === 'sell'
    )
    .reduce(
      (number, order) =>
        number +
        BigInt(
          order.status === 'OPEN' && timestamp < time(order.expiresAt)
            ? order.remainingHalfUnits
            : order.reservedHalfUnits
        ),
      0n
    );
}
function setHold(state, id, year, qty, ref, actor, timestamp) {
  windowOpen(year, timestamp);
  integer(qty, 'quantityHalfUnits');
  state.holdings[holdingKey(id, year)] = {
    orgId: id,
    schemeYear: year,
    quantityHalfUnits: qty,
    reference: token(ref, 'evidence reference'),
    reviewerId: actor.id,
    checkedAt: iso(timestamp),
    expiresAt: iso(timestamp + DAY),
  };
}
function stateIs(deal, ...states) {
  check(
    states.includes(deal.status),
    'INVALID_STATE',
    'Action not available in the current state',
    409
  );
}
function next(deal, status, timestamp) {
  deal.status = status;
  deal.updatedAt = iso(timestamp);
  deal.statusHistory.push({
    status,
    at: iso(timestamp),
  });
}
function version(deal, command) {
  check(
    command.termsVersion === deal.termsVersion,
    'STALE_TERMS',
    'Review the current terms version',
    409
  );
}
function sameApprovals(deal, field) {
  return SIDES.every(fieldKey => Boolean(deal[field][fieldKey]));
}
function approve(deal, field, side, actor, timestamp, approvalHash) {
  check(!deal[field][side], 'ALREADY_APPROVED', 'This organisation has already approved', 409);
  deal[field][side] = {
    actorId: actor.id,
    at: iso(timestamp),
    termsVersion: deal.termsVersion,
    hash: approvalHash,
  };
}
function validTerms(deal, timestamp) {
  check(
    timestamp < time(deal.quote.expiresAt) && timestamp < time(deal.reservation.expiresAt),
    'OFFER_EXPIRED',
    'Offer/quote has expired',
    409
  );
}
function setTerms(deal, price, providerFee, timestamp, until) {
  deal.termsVersion++;
  const quotation = quote({
    quantityHalfUnits: deal.quantityHalfUnits,
    unitPricePence: price,
    escrowFeePence: providerFee,
  });
  const terms = {
    ...quotation,
    termsVersion: deal.termsVersion,
    schemeYear: deal.schemeYear,
    ruleVersion: RULE.version,
    expiresAt: iso(until),
    providerQuoteRef: rid('sandbox-fee'),
    introVersion: 'sandbox-introduction-v1',
    contractVersion: 'sandbox-bilateral-v1',
  };
  deal.quote = {
    ...terms,
    termsHash: digest([deal.id, terms]),
  };
  deal.quoteHistory.push(clone(deal.quote));
  deal.termsAccepted = {};
  deal.introConsents = {};
  deal.contractSigned = {};
  deal.quoteAccepted = {};
}
function checkDealParties(state, deal, timestamp) {
  eligible(state, deal.buyer, 'buy', timestamp);
  eligible(state, deal.seller, 'sell', timestamp);
}
function release(state, deal, consume = false) {
  if (deal.reservation.status !== 'ACTIVE') {
    return;
  }
  for (const id of [deal.buyOrderId, deal.sellOrderId]) {
    const order = state.orders[id];
    check(
      order.reservedHalfUnits >= deal.quantityHalfUnits,
      'INCONSISTENT_RESERVATION',
      'Reservation requires review',
      409
    );
    order.reservedHalfUnits -= deal.quantityHalfUnits;
    if (consume) {
      order.remainingHalfUnits -= deal.quantityHalfUnits;
      if (order.remainingHalfUnits === 0) {
        order.status = 'FILLED';
      }
    }
  }
  deal.reservation.status = consume ? 'CONSUMED' : 'RELEASED';
}
function canStop(deal) {
  return ['OFFERED', 'PROVISIONALLY_ACCEPTED', 'IDENTITY_REVEALED'].includes(deal.status);
}
function independentAdmin(state, deal, actor, scope) {
  if (actor.role !== 'admin' || !Array.isArray(actor.scopes) || !actor.scopes.includes(scope)) {
    return false;
  }
  const participants = [
    state.orders[deal.buyOrderId].createdBy,
    state.orders[deal.sellOrderId].createdBy,
    state.organisations[deal.buyer].submittedBy,
    state.organisations[deal.seller].submittedBy,
    ...(deal.negotiatorIds || []),
    ...['termsAccepted', 'introConsents', 'contractSigned', 'quoteAccepted', 'evidence'].flatMap(
      field => Object.values(deal[field]).map(value => value.actorId || value.submittedBy)
    ),
  ];
  return ![deal.buyer, deal.seller].includes(actor.orgId) && !participants.includes(actor.id);
}
function constrainAdmin(state, deal, actor, scope) {
  if (!independentAdmin(state, deal, actor, scope)) {
    denied();
  }
}
function canReviewUnfundedClosure(deal) {
  // Signed contracts must not be silently expired. A separate recorded
  // independent decision is only possible if escrow has never been opened
  // and delivery has not started.
  return (
    !TERMINAL.has(deal.status) &&
    sameApprovals(deal, 'contractSigned') &&
    !deal.escrow &&
    !deal.recheck &&
    !Object.keys(deal.evidence).length &&
    deal.reservation.status === 'ACTIVE' &&
    (['CONTRACT_SIGNED', 'ESCROW_READY'].includes(deal.status) || HOLDS.has(deal.status))
  );
}
function freeze(deal, status, reason, timestamp) {
  if ((HOLD_PRIORITY[deal.status] || 0) > HOLD_PRIORITY[status]) {
    deal.additionalHolds ||= [];
    deal.additionalHolds.push({ status, reason, at: iso(timestamp) });
    return;
  }
  if (!HOLDS.has(deal.status)) {
    deal.preHoldStatus = deal.status;
  }
  deal.hold = {
    reason,
    at: iso(timestamp),
  };
  next(deal, status, timestamp);
}
function redactApproval(field) {
  return {
    buyer: Boolean(field.buyer),
    seller: Boolean(field.seller),
  };
}
function snapshot(deal, at) {
  return {
    id: deal.id,
    status: deal.status,
    at: iso(at),
  };
}
// Lazily close only genuinely uncontracted, unheld and never-escrowed lots
// when the next relevant inventory request is committed. A read does not
// modify the ledger. The independent expiry queue remains available.
function expireUnusedReservations(state, actor, command, timestamp) {
  const requestTypes = ['CREATE_ORDER', 'EDIT_ORDER', 'WITHDRAW_ORDER', 'MATCH'];
  if (!requestTypes.includes(command.type)) {
    return;
  }
  const targetOrderIds = new Set(
    [command.orderId, command.buyOrderId, command.sellOrderId].filter(Boolean)
  );
  for (const deal of Object.values(state.deals)) {
    const relevant =
      command.type === 'MATCH'
        ? targetOrderIds.has(deal.buyOrderId) || targetOrderIds.has(deal.sellOrderId)
        : actor.role === 'member' && [deal.buyer, deal.seller].includes(actor.orgId);
    if (
      !relevant ||
      !canStop(deal) ||
      deal.escrow ||
      HOLDS.has(deal.status) ||
      sameApprovals(deal, 'contractSigned') ||
      deal.reservation.status !== 'ACTIVE' ||
      timestamp < time(deal.reservation.expiresAt)
    ) {
      continue;
    }
    release(state, deal);
    next(deal, 'EXPIRED', timestamp);
    state.revision = safe(BigInt(state.revision) + 1n);
    state.audit.push({
      seq: state.revision,
      type: 'AUTO_EXPIRE_UNUSED',
      ref: deal.id,
      actorId: 'exchange-sandbox-clock',
      at: iso(timestamp),
      status: deal.status,
      termsVersion: deal.termsVersion,
    });
  }
}
function stable(value) {
  if (Array.isArray(value)) {
    return value.map(stable);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(fieldKey => [fieldKey, stable(value[fieldKey])])
    );
  }
  return value;
}
function applyOrganisation(state, actor, command, timestamp, at) {
  member(actor);
  check(
    !own(state.organisations, actor.orgId),
    'ALREADY_APPLIED',
    'Organisation already exists',
    409
  );
  const registryId = token(command.registryId, 'registered identifier'),
    legalName = str(command.legalName, 'legal name');
  check(
    ['participant', 'certificateHolder'].includes(command.eligibility),
    'INVALID_ELIGIBILITY',
    'Unknown registry role'
  );
  check(
    !Object.values(state.organisations).some(
      record => record.registryId.toUpperCase() === registryId.toUpperCase()
    ),
    'REGISTRATION_REVIEW',
    'Registration requires review',
    409
  );
  state.organisations[actor.orgId] = {
    id: actor.orgId,
    legalName,
    registryId,
    eligibility: command.eligibility,
    status: 'PENDING',
    submittedBy: actor.id,
    submittedAt: at,
    verification: null,
  };
  return {
    id: actor.orgId,
    status: 'PENDING',
  };
}
function verifyOrganisation(state, actor, command, timestamp, at) {
  admin(actor, 'verify');
  const organisation = get(state.organisations, command.orgId);
  if (actor.orgId === organisation.id || actor.id === organisation.submittedBy) {
    denied();
  }
  check(typeof command.approved === 'boolean', 'INVALID_FIELD', 'Approval must be true or false');
  const ref = token(command.reference, 'verification reference');
  organisation.status = command.approved ? 'VERIFIED' : 'SUSPENDED';
  organisation.verification = {
    reference: ref,
    reviewerId: actor.id,
    checkedAt: at,
    expiresAt: iso(timestamp + 90 * DAY),
  };
  if (!command.approved) {
    for (const deal of Object.values(state.deals)) {
      if ([deal.buyer, deal.seller].includes(organisation.id) && !TERMINAL.has(deal.status)) {
        freeze(deal, 'COMPLIANCE_HOLD', 'Participant suspended', timestamp);
      }
    }
  }
  return {
    id: organisation.id,
    status: organisation.status,
  };
}
function verifyHolding(state, actor, command, timestamp) {
  admin(actor, 'verify');
  const organisation = eligible(state, command.orgId, 'sell', timestamp);
  if (organisation.id === actor.orgId || organisation.submittedBy === actor.id) {
    denied();
  }
  setHold(
    state,
    organisation.id,
    command.schemeYear,
    command.quantityHalfUnits,
    command.reference,
    actor,
    timestamp
  );
  if (
    activeAllocated(state, organisation.id, command.schemeYear, timestamp) >
    BigInt(command.quantityHalfUnits)
  ) {
    for (const deal of Object.values(state.deals)) {
      if (
        deal.seller === organisation.id &&
        deal.schemeYear === command.schemeYear &&
        !TERMINAL.has(deal.status)
      ) {
        freeze(deal, 'COMPLIANCE_HOLD', 'Registered holding below commitments', timestamp);
      }
    }
  }
  return {
    id: organisation.id,
    status: 'CHECKED',
  };
}
function createOrder(state, actor, command, timestamp, at) {
  member(actor);
  check(['buy', 'sell'].includes(command.side), 'INVALID_SIDE', 'Choose buy or sell');
  eligible(state, actor.orgId, command.side, timestamp);
  windowOpen(command.schemeYear, timestamp, true);
  const quantity = integer(command.quantityHalfUnits, 'quantityHalfUnits', 1);
  const min = integer(
    command.minLotHalfUnits ?? command.minimumLotHalfUnits ?? 1,
    'minLotHalfUnits',
    1
  );
  check(min <= quantity, 'INVALID_AMOUNT', 'Minimum lot exceeds quantity');
  const pricePence =
    command.side === 'buy' &&
    (command.unitPricePence === null || command.unitPricePence === undefined)
      ? null
      : integer(command.unitPricePence, 'unitPricePence', 1);
  if (pricePence !== null) {
    quote({
      quantityHalfUnits: quantity,
      unitPricePence: pricePence,
      escrowFeePence: 0,
    });
  }
  if (command.side === 'sell') {
    const holdingRecord = holding(state, actor.orgId, command.schemeYear, timestamp);
    check(
      BigInt(quantity) + activeAllocated(state, actor.orgId, command.schemeYear, timestamp) <=
        BigInt(holdingRecord.quantityHalfUnits),
      'INSUFFICIENT_HOLDING',
      'Quantity exceeds verified uncommitted inventory',
      409
    );
  }
  const exp = command.expiresAt
    ? safeDate(command.expiresAt, 'expiry')
    : Math.min(timestamp + 7 * DAY, time(RULE.stopNewAt));
  check(
    exp > timestamp && exp <= time(RULE.closesAt),
    'INVALID_EXPIRY',
    'Expiry outside transfer window'
  );
  const id = rid('request');
  state.orders[id] = {
    id,
    orgId: actor.orgId,
    createdBy: actor.id,
    side: command.side,
    schemeYear: command.schemeYear,
    ruleVersion: RULE.version,
    quantityHalfUnits: quantity,
    remainingHalfUnits: quantity,
    reservedHalfUnits: 0,
    minLotHalfUnits: min,
    unitPricePence: pricePence,
    status: 'OPEN',
    createdAt: at,
    expiresAt: iso(exp),
  };
  return {
    id,
    status: 'OPEN',
  };
}
function editOrder(state, actor, command, timestamp) {
  member(actor);
  const order = get(state.orders, command.orderId);
  if (order.orgId !== actor.orgId) {
    throw new DomainError('NOT_FOUND', 'Exchange record not found', 404);
  }
  check(
    order.status === 'OPEN' &&
      !order.reservedHalfUnits &&
      order.remainingHalfUnits === order.quantityHalfUnits,
    'REQUEST_UNAVAILABLE',
    'Only an unfilled, unreserved open request may change',
    409
  );
  check(
    command.schemeYear === order.schemeYear,
    'INVALID_SCHEME_YEAR',
    'Use a new request for a different vintage'
  );
  windowOpen(order.schemeYear, timestamp, true);
  eligible(state, actor.orgId, order.side, timestamp);
  check(
    timestamp < time(order.expiresAt),
    'OFFER_EXPIRED',
    'Submit a new request after expiry',
    409
  );
  const quantity = integer(command.quantityHalfUnits, 'quantityHalfUnits', 1);
  const min = integer(
    command.minLotHalfUnits ?? command.minimumLotHalfUnits ?? order.minLotHalfUnits,
    'minLotHalfUnits',
    1
  );
  check(min <= quantity, 'INVALID_AMOUNT', 'Minimum lot exceeds quantity');
  const price =
    order.side === 'buy' && command.unitPricePence === null
      ? null
      : integer(command.unitPricePence, 'unitPricePence', 1);
  if (price !== null) {
    quote({
      quantityHalfUnits: quantity,
      unitPricePence: price,
      escrowFeePence: 0,
    });
  }
  if (order.side === 'sell') {
    check(
      activeAllocated(state, actor.orgId, order.schemeYear, timestamp, order.id) +
        BigInt(quantity) <=
        BigInt(holding(state, actor.orgId, order.schemeYear, timestamp).quantityHalfUnits),
      'INSUFFICIENT_HOLDING',
      'Quantity exceeds available verified inventory',
      409
    );
  }
  const exp = command.expiresAt ? safeDate(command.expiresAt, 'expiry') : time(order.expiresAt);
  check(
    exp > timestamp && exp <= time(RULE.closesAt),
    'INVALID_EXPIRY',
    'Expiry outside transfer window'
  );
  Object.assign(order, {
    unitPricePence: price,
    quantityHalfUnits: quantity,
    remainingHalfUnits: quantity,
    minLotHalfUnits: min,
    expiresAt: iso(exp),
  });
  return {
    id: order.id,
    status: order.status,
  };
}
function withdrawOrder(state, actor, command) {
  member(actor);
  const order = get(state.orders, command.orderId);
  if (order.orgId !== actor.orgId) {
    throw new DomainError('NOT_FOUND', 'Exchange record not found', 404);
  }
  check(
    order.status === 'OPEN' && order.reservedHalfUnits === 0,
    'RESERVED',
    'Cannot withdraw an inactive or reserved request',
    409
  );
  order.status = 'WITHDRAWN';
  return {
    id: order.id,
    status: order.status,
  };
}
function matchOrders(state, actor, command, timestamp) {
  admin(actor, 'match');
  const buyOrder = get(state.orders, command.buyOrderId),
    sellOrder = get(state.orders, command.sellOrderId);
  check(
    buyOrder.side === 'buy' &&
      sellOrder.side === 'sell' &&
      buyOrder.orgId !== sellOrder.orgId &&
      buyOrder.schemeYear === sellOrder.schemeYear,
    'INVALID_MATCH',
    'Requests are not compatible'
  );
  if (
    [buyOrder.orgId, sellOrder.orgId].includes(actor.orgId) ||
    [
      buyOrder.createdBy,
      sellOrder.createdBy,
      state.organisations[buyOrder.orgId].submittedBy,
      state.organisations[sellOrder.orgId].submittedBy,
    ].includes(actor.id)
  ) {
    denied();
  }
  const quantity = integer(command.quantityHalfUnits, 'quantityHalfUnits', 1),
    pricePence = integer(command.unitPricePence, 'unitPricePence', 1);
  check(
    sellOrder.unitPricePence <= pricePence &&
      (buyOrder.unitPricePence === null || pricePence <= buyOrder.unitPricePence),
    'PRICE_OUTSIDE_REQUEST',
    'Match price outside compatible limits',
    409
  );
  for (const order of [buyOrder, sellOrder]) {
    check(
      order.status === 'OPEN' &&
        timestamp < time(order.expiresAt) &&
        quantity >= order.minLotHalfUnits &&
        quantity <= order.remainingHalfUnits - order.reservedHalfUnits,
      'REQUEST_UNAVAILABLE',
      'Request cannot fulfil that lot',
      409
    );
  }
  windowOpen(buyOrder.schemeYear, timestamp, true);
  eligible(state, buyOrder.orgId, 'buy', timestamp);
  eligible(state, sellOrder.orgId, 'sell', timestamp);
  const holdingRecord = holding(state, sellOrder.orgId, sellOrder.schemeYear, timestamp);
  check(
    activeAllocated(state, sellOrder.orgId, sellOrder.schemeYear, timestamp) <=
      BigInt(holdingRecord.quantityHalfUnits),
    'INSUFFICIENT_HOLDING',
    'Holding no longer covers commitments',
    409
  );
  const exp = Math.min(
    timestamp + 24 * HOUR,
    time(buyOrder.expiresAt),
    time(sellOrder.expiresAt),
    time(RULE.closesAt)
  );
  const id = rid('deal');
  const deal = {
    id,
    buyer: buyOrder.orgId,
    seller: sellOrder.orgId,
    buyOrderId: buyOrder.id,
    sellOrderId: sellOrder.id,
    schemeYear: buyOrder.schemeYear,
    quantityHalfUnits: quantity,
    termsVersion: 0,
    statusHistory: [],
    reservation: {
      quantityHalfUnits: quantity,
      status: 'ACTIVE',
      expiresAt: iso(exp),
    },
    quoteHistory: [],
    negotiatorIds: [],
    identities: null,
    contract: null,
    escrow: null,
    evidence: {},
    reviews: [],
    settlement: {
      sellerPaidPence: 0,
      commissionReceivedPence: 0,
    },
    hold: null,
  };
  setTerms(deal, pricePence, command.escrowFeePence, timestamp, exp);
  next(deal, 'OFFERED', timestamp);
  buyOrder.reservedHalfUnits += quantity;
  sellOrder.reservedHalfUnits += quantity;
  state.deals[id] = deal;
  return snapshot(deal, timestamp);
}
function counterOffer({ s: state, d: deal, a: actor, c: command, t: timestamp }) {
  member(actor);
  party(deal, actor);
  stateIs(deal, 'OFFERED');
  version(deal, command);
  validTerms(deal, timestamp);
  checkDealParties(state, deal, timestamp);
  deal.negotiatorIds = Array.from(new Set([...(deal.negotiatorIds || []), actor.id]));
  setTerms(
    deal,
    integer(command.unitPricePence, 'unitPricePence', 1),
    deal.quote.escrowFeePence,
    timestamp,
    time(deal.reservation.expiresAt)
  );
}
function acceptTerms({ d: deal, t: timestamp, action }) {
  stateIs(deal, 'OFFERED');
  action('termsAccepted');
  if (sameApprovals(deal, 'termsAccepted')) {
    next(deal, 'PROVISIONALLY_ACCEPTED', timestamp);
  }
}
function consentIntroduction({ s: state, d: deal, t: timestamp, action }) {
  stateIs(deal, 'PROVISIONALLY_ACCEPTED');
  action('introConsents');
  if (sameApprovals(deal, 'introConsents')) {
    deal.identities = {};
    for (const side of SIDES) {
      const organisation = get(state.organisations, deal[side]);
      deal.identities[side] = {
        legalName: organisation.legalName,
        registryId: organisation.registryId,
      };
    }
    const document = {
      template: deal.quote.contractVersion,
      termsHash: deal.quote.termsHash,
      identities: clone(deal.identities),
      scope: 'NON_BINDING_SANDBOX',
    };
    deal.contract = {
      ...document,
      documentHash: digest(document),
    };
    next(deal, 'IDENTITY_REVEALED', timestamp);
  }
}
function signContract({ s: state, d: deal, a: actor, c: command, t: timestamp }) {
  stateIs(deal, 'IDENTITY_REVEALED');
  sign(actor);
  version(deal, command);
  validTerms(deal, timestamp);
  checkDealParties(state, deal, timestamp);
  const side = party(deal, actor);
  check(
    command.contractHash === deal.contract.documentHash,
    'CONTRACT_CHANGED',
    'Review and approve the current contract document',
    409
  );
  if (
    state.orders[side === 'buyer' ? deal.buyOrderId : deal.sellOrderId].createdBy === actor.id ||
    (deal.negotiatorIds || []).includes(actor.id)
  ) {
    denied();
  }
  approve(deal, 'contractSigned', side, actor, timestamp, deal.contract.documentHash);
  if (sameApprovals(deal, 'contractSigned')) {
    next(deal, 'CONTRACT_SIGNED', timestamp);
  }
}
function acceptQuote({ d: deal, a: actor, t: timestamp, action }) {
  stateIs(deal, 'CONTRACT_SIGNED');
  sign(actor);
  action('quoteAccepted');
  if (sameApprovals(deal, 'quoteAccepted')) {
    next(deal, 'ESCROW_READY', timestamp);
  }
}
function openEscrow({ s: state, d: deal, a: actor, c: command, t: timestamp }) {
  constrainAdmin(state, deal, actor, 'escrow');
  stateIs(deal, 'ESCROW_READY');
  version(deal, command);
  validTerms(deal, timestamp);
  checkDealParties(state, deal, timestamp);
  deal.escrow = {
    mode: 'sandbox',
    reference: rid('sandbox-escrow'),
    currency: 'GBP',
    expectedPence: deal.quote.buyerTotalPence,
    status: 'PROPOSED',
  };
  next(deal, 'ESCROW_PROPOSED', timestamp);
}
function recheckHolding({ s: state, d: deal, a: actor, c: command, t: timestamp, at }) {
  constrainAdmin(state, deal, actor, 'verify');
  stateIs(deal, 'FUNDED_PROTECTED');
  checkDealParties(state, deal, timestamp);
  windowOpen(deal.schemeYear, timestamp);
  const quantity = integer(command.quantityHalfUnits, 'quantityHalfUnits');
  setHold(state, deal.seller, deal.schemeYear, quantity, command.reference, actor, timestamp);
  if (activeAllocated(state, deal.seller, deal.schemeYear, timestamp) > BigInt(quantity)) {
    for (const other of Object.values(state.deals)) {
      if (
        other.seller === deal.seller &&
        other.schemeYear === deal.schemeYear &&
        !TERMINAL.has(other.status)
      ) {
        freeze(other, 'COMPLIANCE_HOLD', 'Insufficient verified available units', timestamp);
      }
    }
  } else {
    deal.recheck = {
      reviewerId: actor.id,
      checkedAt: at,
      expiresAt: iso(Math.min(timestamp + HOUR, time(RULE.closesAt))),
      reference: token(command.reference, 'official evidence'),
    };
    next(deal, 'CREDITS_REVERIFIED', timestamp);
  }
}
function submitTransferEvidence({ s: state, d: deal, a: actor, c: command, t: timestamp, at }) {
  member(actor);
  const side = party(deal, actor);
  stateIs(deal, 'CREDITS_REVERIFIED', 'TRANSFER_PENDING');
  windowOpen(deal.schemeYear, timestamp);
  checkDealParties(state, deal, timestamp);
  check(!deal.evidence[side], 'ALREADY_SUBMITTED', 'Evidence already submitted', 409);
  const evidence = {
    registryReference: token(command.registryReference, 'official transfer reference'),
    quantityHalfUnits: integer(command.quantityHalfUnits, 'quantityHalfUnits', 1),
    schemeYear: str(command.schemeYear, 'year'),
    sellerRegistryId: token(command.sellerRegistryId, 'seller registry ID'),
    buyerRegistryId: token(command.buyerRegistryId, 'buyer registry ID'),
    evidenceRef: token(command.evidenceRef, 'restricted evidence reference'),
    at,
    submittedBy: actor.id,
  };
  deal.evidence[side] = evidence;
  const other = deal.evidence[side === 'seller' ? 'buyer' : 'seller'];
  if (
    timestamp >= time(deal.recheck.expiresAt) ||
    evidence.quantityHalfUnits !== deal.quantityHalfUnits ||
    evidence.schemeYear !== deal.schemeYear ||
    evidence.sellerRegistryId !== deal.identities.seller.registryId ||
    evidence.buyerRegistryId !== deal.identities.buyer.registryId ||
    (other &&
      (other.registryReference.toUpperCase() !== evidence.registryReference.toUpperCase() ||
        other.evidenceRef.toUpperCase() === evidence.evidenceRef.toUpperCase() ||
        other.submittedBy === actor.id)) ||
    Object.values(state.deals).some(
      otherDeal =>
        otherDeal.id !== deal.id &&
        Object.values(otherDeal.evidence).some(
          event =>
            event.registryReference.toUpperCase() === evidence.registryReference.toUpperCase()
        )
    )
  ) {
    freeze(
      deal,
      'RECONCILIATION_REQUIRED',
      'Official evidence requires independent reconciliation',
      timestamp
    );
  } else if (deal.status !== 'TRANSFER_PENDING') {
    next(deal, 'TRANSFER_PENDING', timestamp);
  }
}
function reviewTransfer({ s: state, d: deal, a: actor, c: command, t: timestamp, at }) {
  constrainAdmin(state, deal, actor, 'review');
  stateIs(deal, 'TRANSFER_PENDING');
  checkDealParties(state, deal, timestamp);
  check(
    deal.evidence.buyer && deal.evidence.seller,
    'EVIDENCE_INCOMPLETE',
    'Independent evidence from both counterparties required',
    409
  );
  if (
    [
      deal.evidence.buyer.submittedBy,
      deal.evidence.seller.submittedBy,
      ...deal.reviews.map(review => review.reviewerId),
    ].includes(actor.id)
  ) {
    denied();
  }
  const ref = token(command.reference, 'independent verification reference');
  check(
    ![
      deal.evidence.buyer.evidenceRef,
      deal.evidence.seller.evidenceRef,
      ...deal.reviews.map(review => review.reference),
    ].some(value => value.toUpperCase() === ref.toUpperCase()),
    'INDEPENDENT_REVIEW_REQUIRED',
    'A distinct official verification record is required'
  );
  deal.reviews.push({
    reviewerId: actor.id,
    at,
    reference: ref,
  });
  if (deal.reviews.length === 2) {
    const holdingRecord = state.holdings[holdingKey(deal.seller, deal.schemeYear)];
    if (!holdingRecord || holdingRecord.quantityHalfUnits < deal.quantityHalfUnits) {
      freeze(
        deal,
        'RECONCILIATION_REQUIRED',
        'Recorded inventory requires reconciliation',
        timestamp
      );
    } else {
      holdingRecord.quantityHalfUnits -= deal.quantityHalfUnits;
      release(state, deal, true);
      next(deal, 'OFFICIAL_TRANSFER_CONFIRMED', timestamp);
    }
  }
}
function recordDispute({ s: state, d: deal, a: actor, c: command, t: timestamp, at }) {
  if (actor.role === 'admin') {
    constrainAdmin(state, deal, actor, 'review');
  } else {
    member(actor);
  }
  check(
    !TERMINAL.has(deal.status) && deal.status !== 'DISPUTED',
    'INVALID_STATE',
    'Deal is not open to a new dispute',
    409
  );
  const reason = str(command.reason, 'reason', 600);
  if (HOLDS.has(deal.status)) {
    // A dispute is recorded without weakening an existing payment or
    // compliance hold; these require separate source reconciliation.
    deal.dispute = {
      reason,
      at,
    };
  } else {
    freeze(deal, 'DISPUTED', reason, timestamp);
  }
}
function cancelOrExpire({ s: state, d: deal, a: actor, c: command, t: timestamp, type }) {
  if (type === 'EXPIRE') {
    constrainAdmin(state, deal, actor, 'match');
    check(
      timestamp >= time(deal.reservation.expiresAt),
      'NOT_EXPIRED',
      'Reservation has not expired',
      409
    );
  } else if (actor.role === 'admin') {
    constrainAdmin(state, deal, actor, 'review');
  } else {
    member(actor);
  }
  if (type === 'CANCEL') {
    str(command.reason, 'reason', 600);
  }
  check(
    canStop(deal) ||
      (HOLDS.has(deal.status) &&
        !deal.escrow &&
        !sameApprovals(deal, 'contractSigned') &&
        actor.role === 'admin'),
    'MANUAL_REVIEW_REQUIRED',
    'Binding, funded or delivery-stage deals require independent resolution',
    409
  );
  release(state, deal);
  next(deal, type === 'CANCEL' ? 'CANCELLED' : 'EXPIRED', timestamp);
}
function reviewUnfundedClosure({ s: state, d: deal, a: actor, c: command, t: timestamp, at }) {
  constrainAdmin(state, deal, actor, 'review');
  check(
    canReviewUnfundedClosure(deal),
    'MANUAL_REVIEW_REQUIRED',
    'No-escrow closure requires a signed contract with no payment proposal or transfer activity',
    409
  );
  check(
    ['BOTH_PARTIES', 'INDEPENDENT_REFEREE'].includes(command.authority),
    'RESOLUTION_AUTHORITY_REQUIRED',
    'Record mutual cancellation or independent referee evidence',
    409
  );
  const ref = token(command.reference, 'independent closure reference'),
    reason = str(command.reason, 'closure reason', 600);
  deal.closureReviews ||= [];
  check(
    !deal.closureReviews.some(review => review.reviewerId === actor.id),
    'INDEPENDENT_REVIEW_REQUIRED',
    'A different reviewer must confirm closure',
    403
  );
  check(
    !deal.closureReviews.some(
      review =>
        review.reference.toUpperCase() === ref.toUpperCase() ||
        review.authority !== command.authority
    ),
    'INDEPENDENT_REVIEW_REQUIRED',
    'Separate evidence references and consistent closure authority are required',
    409
  );
  deal.closureReviews.push({
    reviewerId: actor.id,
    reference: ref,
    authority: command.authority,
    reason,
    at,
  });
  if (deal.closureReviews.length === 2) {
    deal.closure = {
      mode: 'sandbox',
      authority: command.authority,
      at,
    };
    release(state, deal);
    next(deal, 'CANCELLED', timestamp);
  } else if (!HOLDS.has(deal.status)) {
    freeze(deal, 'DISPUTED', 'Independent no-escrow contract closure review pending', timestamp);
  }
}
function requestRefund({ s: state, d: deal, a: actor, c: command, t: timestamp, at }) {
  constrainAdmin(state, deal, actor, 'review');
  stateIs(deal, 'FUNDED_PROTECTED', 'DISPUTED', 'COMPLIANCE_HOLD');
  check(
    deal.escrow?.status === 'PROTECTED' && !deal.recheck && !Object.keys(deal.evidence).length,
    'MANUAL_REVIEW_REQUIRED',
    'Delivery may have started: no automatic refund',
    409
  );
  const reason = str(command.reason, 'reason');
  deal.refundReview = { reviewerId: actor.id, reason, at };
  deal.hold = { reason, at };
  next(deal, 'REFUND_PENDING', timestamp);
}
function archiveDeal({ s: state, d: deal, a: actor, t: timestamp }) {
  constrainAdmin(state, deal, actor, 'review');
  stateIs(deal, 'SETTLED');
  next(deal, 'ARCHIVED', timestamp);
}

const WORKSPACE_TRANSITIONS = Object.freeze({
  APPLY_ORG: applyOrganisation,
  VERIFY_ORG: verifyOrganisation,
  VERIFY_HOLDING: verifyHolding,
  CREATE_ORDER: createOrder,
  EDIT_ORDER: editOrder,
  WITHDRAW_ORDER: withdrawOrder,
  MATCH: matchOrders,
});
const DEAL_TRANSITIONS = Object.freeze({
  COUNTER: counterOffer,
  ACCEPT_TERMS: acceptTerms,
  CONSENT_INTRO: consentIntroduction,
  SIGN_CONTRACT: signContract,
  ACCEPT_QUOTE: acceptQuote,
  OPEN_ESCROW: openEscrow,
  RECHECK_HOLDING: recheckHolding,
  SUBMIT_EVIDENCE: submitTransferEvidence,
  REVIEW_TRANSFER: reviewTransfer,
  DISPUTE: recordDispute,
  CANCEL: cancelOrExpire,
  EXPIRE: cancelOrExpire,
  REVIEW_UNFUNDED_CLOSURE: reviewUnfundedClosure,
  REQUEST_REFUND: requestRefund,
  ARCHIVE: archiveDeal,
});
function dispatchDealCommand(state, actor, command, timestamp, at, type) {
  const deal = get(state.deals, command.dealId);
  if (actor.role === 'member') {
    party(deal, actor);
    eligible(state, actor.orgId, 'sell', timestamp);
  }
  const action = field => {
    member(actor);
    const side = party(deal, actor);
    checkDealParties(state, deal, timestamp);
    version(deal, command);
    validTerms(deal, timestamp);
    approve(deal, field, side, actor, timestamp, deal.quote.termsHash);
    if (field === 'termsAccepted') {
      deal.negotiatorIds = Array.from(new Set([...(deal.negotiatorIds || []), actor.id]));
    }
  };
  if (type.startsWith('PROVIDER_')) {
    providerEvent(state, deal, actor, command, timestamp);
  } else {
    const handler = Object.hasOwn(DEAL_TRANSITIONS, type) ? DEAL_TRANSITIONS[type] : null;
    if (!handler) {
      throw new DomainError('INVALID_COMMAND', 'Unsupported exchange action');
    }
    handler({
      s: state,
      d: deal,
      a: actor,
      c: command,
      t: timestamp,
      at,
      type,
      action,
    });
  }
  return snapshot(deal, timestamp);
}
function providerAccepted({ d: deal, t: timestamp, e: escrow }) {
  stateIs(deal, 'ESCROW_PROPOSED');
  validTerms(deal, timestamp);
  escrow.status = 'ACCEPTED';
  next(deal, 'FUNDING_PENDING', timestamp);
  return;
}
function providerDeclined({ s: state, d: deal, c: command, t: timestamp, e: escrow }) {
  const closingHeldProposal =
    ['DISPUTED', 'COMPLIANCE_HOLD'].includes(deal.status) &&
    ['ESCROW_PROPOSED', 'FUNDING_PENDING'].includes(deal.preHoldStatus);
  if (!closingHeldProposal) {
    stateIs(deal, 'ESCROW_PROPOSED', 'FUNDING_PENDING');
  }
  // A provider's decline alone is not positive evidence that a buyer never
  // sent funds. All opened proposals (held or ordinary) remain reserved until
  // the source confirms closure and no protected/attempted transfer activity.
  check(
    ['PROPOSED', 'ACCEPTED'].includes(escrow.status) &&
      !escrow.protectedAt &&
      !deal.recheck &&
      !Object.keys(deal.evidence).length &&
      deal.reservation.status === 'ACTIVE' &&
      command.confirmedUnfunded === true &&
      command.providerClosed === true &&
      ['BOTH_PARTIES', 'INDEPENDENT_REFEREE'].includes(command.releaseAuthority),
    'MANUAL_REVIEW_REQUIRED',
    'Escrow proposals require independent confirmation of zero funds and closed escrow',
    409
  );
  const reference = token(command.closureReference, 'provider closure reference');
  check(
    !Object.values(state.deals).some(
      other => other.escrow?.closureReference?.toUpperCase() === reference.toUpperCase()
    ),
    'DUPLICATE_RESOLUTION',
    'Provider closure evidence cannot be reused',
    409
  );
  escrow.closureReference = reference;
  escrow.closedAt = iso(timestamp);
  escrow.closureAuthority = command.releaseAuthority;
  if (closingHeldProposal) {
    deal.resolvedHold = clone(deal.hold);
    deal.hold = null;
  }
  escrow.status = 'DECLINED';
  release(state, deal);
  next(deal, 'PROVIDER_DECLINED', timestamp);
  return;
}
// Preserve only comparable synthetic provider observations. A wrong payer or
// currency never becomes a disclosed amount or evidence of protected funding.
function fundingMismatchReason(deal, command, quotation, timestamp) {
  if (command.payerRegistryId !== deal.identities.buyer.registryId) {
    return 'PAYER_MISMATCH';
  }
  if (command.currency !== 'GBP') {
    return 'CURRENCY_MISMATCH';
  }
  if (command.amountPence !== quotation.buyerTotalPence) {
    return 'AMOUNT_MISMATCH';
  }
  if (command.cleared !== true || command.protected !== true) {
    return 'NOT_PROTECTED';
  }
  if (timestamp >= time(quotation.expiresAt)) {
    return 'QUOTE_EXPIRED';
  }
  return null;
}

function providerFunded({
  s: state,
  d: deal,
  c: command,
  t: timestamp,
  at,
  e: escrow,
  q: quotation,
  mismatch,
}) {
  stateIs(deal, 'FUNDING_PENDING');
  integer(command.amountPence, 'amountPence');
  const reason = fundingMismatchReason(deal, command, quotation, timestamp);
  if (reason) {
    const comparable = !['PAYER_MISMATCH', 'CURRENCY_MISMATCH'].includes(reason);
    deal.fundingObservation = {
      expectedPence: quotation.buyerTotalPence,
      recordedPence: comparable ? command.amountPence : null,
      differencePence: comparable ? quotation.buyerTotalPence - command.amountPence : null,
      currency: 'GBP',
      reason,
      at,
    };
    mismatch();
    return;
  }
  checkDealParties(state, deal, timestamp);
  escrow.status = 'PROTECTED';
  escrow.protectedAt = at;
  next(deal, 'FUNDED_PROTECTED', timestamp);
  return;
}
function providerDisputeResolved({
  s: state,
  d: deal,
  c: command,
  t: timestamp,
  at,
  e: escrow,
  q: quotation,
}) {
  stateIs(deal, 'DISPUTED');
  const previous = deal.preHoldStatus;
  check(
    ['OFFICIAL_TRANSFER_CONFIRMED', 'RELEASE_PENDING', 'SELLER_PAID'].includes(previous) &&
      deal.reviews.length === 2 &&
      deal.reservation.status === 'CONSUMED' &&
      (previous === 'OFFICIAL_TRANSFER_CONFIRMED'
        ? escrow.status === 'PROTECTED'
        : escrow.status === 'RELEASE_PENDING') &&
      (previous !== 'SELLER_PAID' ||
        deal.settlement.sellerPaidPence === quotation.sellerNetPence) &&
      command.releaseAuthority === 'INDEPENDENT_REFEREE',
    'MANUAL_REVIEW_REQUIRED',
    'Only a separately determined post-delivery dispute can resume provider reconciliation',
    409
  );
  checkDealParties(state, deal, timestamp);
  const determinationReference = token(
    command.determinationReference,
    'independent referee determination'
  );
  check(
    !Object.values(state.deals).some(other =>
      (other.disputeResolutions || []).some(
        record =>
          record.determinationReference.toUpperCase() === determinationReference.toUpperCase()
      )
    ),
    'DUPLICATE_RESOLUTION',
    'A referee determination cannot be reused',
    409
  );
  deal.disputeResolutions ||= [];
  deal.disputeResolutions.push({
    determinationReference,
    at,
    previous,
    hold: clone(deal.hold),
  });
  deal.resolvedHold = clone(deal.hold);
  deal.hold = null;
  next(deal, previous, timestamp);
  return;
}
function providerReleasePending({
  s: state,
  d: deal,
  c: command,
  t: timestamp,
  at,
  e: escrow,
  q: quotation,
  mismatch,
}) {
  // A single trusted event may record both referee determination and release
  // initiation, but it must preserve the same distinct determination record as
  // an explicit PROVIDER_DISPUTE_RESOLVED event; an authority label alone is
  // not enough. The shared resolver also checks consumption and escrow stage.
  if (
    deal.status === 'DISPUTED' &&
    deal.preHoldStatus === 'OFFICIAL_TRANSFER_CONFIRMED' &&
    command.releaseAuthority === 'INDEPENDENT_REFEREE'
  ) {
    providerDisputeResolved({
      s: state,
      d: deal,
      c: command,
      t: timestamp,
      at,
      e: escrow,
      q: quotation,
    });
  }
  stateIs(deal, 'OFFICIAL_TRANSFER_CONFIRMED');
  checkDealParties(state, deal, timestamp);
  if (
    command.releaseAuthority !== 'BOTH_PARTIES' &&
    command.releaseAuthority !== 'INDEPENDENT_REFEREE'
  ) {
    mismatch();
    return;
  }
  escrow.releaseAuthority = command.releaseAuthority;
  escrow.status = 'RELEASE_PENDING';
  next(deal, 'RELEASE_PENDING', timestamp);
  return;
}
function providerSellerPaid({
  d: deal,
  c: command,
  t: timestamp,
  at,
  e: escrow,
  q: quotation,
  mismatch,
}) {
  stateIs(deal, 'RELEASE_PENDING');
  integer(command.sellerPaidPence, 'sellerPaidPence');
  if (
    command.currency !== 'GBP' ||
    command.sellerPaidPence !== quotation.sellerNetPence ||
    command.sellerRegistryId !== deal.identities.seller.registryId
  ) {
    mismatch();
    return;
  }
  escrow.sellerPaidAt = at;
  deal.settlement.sellerPaidPence = command.sellerPaidPence;
  next(deal, 'SELLER_PAID', timestamp);
  return;
}
function providerSettled({
  s: state,
  d: deal,
  c: command,
  t: timestamp,
  at,
  e: escrow,
  q: quotation,
  mismatch,
}) {
  stateIs(deal, 'SELLER_PAID');
  integer(command.commissionReceivedPence, 'commissionReceivedPence');
  integer(command.escrowFeePence, 'escrowFeePence');
  if (
    command.currency !== 'GBP' ||
    deal.settlement.sellerPaidPence !== quotation.sellerNetPence ||
    command.commissionReceivedPence !== quotation.platformFeePence ||
    command.escrowFeePence !== quotation.escrowFeePence
  ) {
    mismatch();
    return;
  }
  // Compare the same canonical value that is persisted, including surrounding spaces.
  const remittanceRef = token(command.remittanceRef, 'remittance reference');
  if (
    Object.values(state.deals).some(
      other =>
        other.id !== deal.id &&
        other.settlement.remittanceRef &&
        other.settlement.remittanceRef.toUpperCase() === remittanceRef.toUpperCase()
    )
  ) {
    mismatch();
    return;
  }
  deal.settlement.commissionReceivedPence = command.commissionReceivedPence;
  deal.settlement.remittanceRef = remittanceRef;
  deal.settlement.reconciledAt = at;
  escrow.status = 'SETTLED';
  next(deal, 'SETTLED', timestamp);
  return;
}
function providerRefunded({
  s: state,
  d: deal,
  c: command,
  t: timestamp,
  e: escrow,
  q: quotation,
  mismatch,
}) {
  const recordedRefundInReview =
    deal.status === 'COMPLIANCE_HOLD' &&
    deal.refundReview &&
    escrow.status === 'PROTECTED' &&
    !deal.recheck &&
    !Object.keys(deal.evidence).length;
  if (!recordedRefundInReview) {
    stateIs(deal, 'REFUND_PENDING');
  }
  const refund = integer(command.refundedPence, 'refundedPence'),
    charge = integer(command.providerChargePence, 'providerChargePence');
  // Model only full refund or a fee explicitly disclosed in the agreed sandbox quote.
  if (
    command.currency !== 'GBP' ||
    charge > quotation.escrowFeePence ||
    BigInt(refund) + BigInt(charge) !== BigInt(quotation.buyerTotalPence) ||
    command.payerRegistryId !== deal.identities.buyer.registryId
  ) {
    mismatch();
    return;
  }
  escrow.status = 'REFUNDED';
  escrow.refundedPence = refund;
  escrow.providerChargePence = charge;
  escrow.refundedAt = iso(timestamp);
  deal.resolvedHold = clone(deal.hold);
  deal.hold = null;
  release(state, deal);
  next(deal, 'REFUNDED', timestamp);
  return;
}
const PROVIDER_TRANSITIONS = Object.freeze({
  PROVIDER_ACCEPTED: providerAccepted,
  PROVIDER_DECLINED: providerDeclined,
  PROVIDER_FUNDED: providerFunded,
  PROVIDER_DISPUTE_RESOLVED: providerDisputeResolved,
  PROVIDER_RELEASE_PENDING: providerReleasePending,
  PROVIDER_SELLER_PAID: providerSellerPaid,
  PROVIDER_SETTLED: providerSettled,
  PROVIDER_REFUNDED: providerRefunded,
});
function providerEvent(state, deal, actor, command, timestamp) {
  role(actor, 'provider');
  check(
    deal.escrow && command.providerRef === deal.escrow.reference,
    'PROVIDER_REFERENCE_MISMATCH',
    'Unknown proposal reference',
    409
  );
  const at = iso(timestamp),
    escrow = deal.escrow,
    quotation = deal.quote;
  function mismatch() {
    freeze(
      deal,
      'RECONCILIATION_REQUIRED',
      'Sandbox provider record differs from the agreed payment waterfall',
      timestamp
    );
  }
  // The adapter is a trusted sandbox-only event source, never an HTTP customer or a UI button.
  const handler = Object.hasOwn(PROVIDER_TRANSITIONS, command.type)
    ? PROVIDER_TRANSITIONS[command.type]
    : null;
  if (!handler) {
    throw new DomainError('INVALID_COMMAND', 'Unsupported sandbox provider event');
  }
  handler({
    s: state,
    d: deal,
    c: command,
    t: timestamp,
    at,
    e: escrow,
    q: quotation,
    mismatch,
  });
}
function currentDealParticipants(state, deal, timestamp) {
  return SIDES.every(side => {
    const organisation = state.organisations[deal[side]];
    return (
      organisation.status === 'VERIFIED' && timestamp < time(organisation.verification?.expiresAt)
    );
  });
}
function stoppableByReview(deal) {
  return (
    canStop(deal) ||
    (HOLDS.has(deal.status) && !deal.escrow && !sameApprovals(deal, 'contractSigned'))
  );
}
function reviewActions(deal, state, actor, eligibleNow) {
  const actions = [];
  if (!independentAdmin(state, deal, actor, 'review')) {
    return actions;
  }
  if (stoppableByReview(deal)) {
    actions.push('CANCEL');
  }
  if (!TERMINAL.has(deal.status) && deal.status !== 'DISPUTED') {
    actions.push('DISPUTE');
  }
  const refundable =
    ['FUNDED_PROTECTED', 'DISPUTED', 'COMPLIANCE_HOLD'].includes(deal.status) &&
    deal.escrow?.status === 'PROTECTED' &&
    !deal.recheck &&
    !Object.keys(deal.evidence).length;
  if (refundable) {
    actions.push('REQUEST_REFUND');
  }
  if (deal.status === 'SETTLED') {
    actions.push('ARCHIVE');
  }
  if (
    canReviewUnfundedClosure(deal) &&
    !(deal.closureReviews || []).some(review => review.reviewerId === actor.id)
  ) {
    actions.push('REVIEW_UNFUNDED_CLOSURE');
  }
  const hasBothEvidence = deal.evidence.buyer && deal.evidence.seller;
  if (
    eligibleNow &&
    deal.status === 'TRANSFER_PENDING' &&
    hasBothEvidence &&
    !deal.reviews.some(review => review.reviewerId === actor.id)
  ) {
    actions.push('REVIEW_TRANSFER');
  }
  return actions;
}
function staffActions(deal, state, actor, timestamp) {
  const eligibleNow = currentDealParticipants(state, deal, timestamp);
  const actions = reviewActions(deal, state, actor, eligibleNow);
  if (
    independentAdmin(state, deal, actor, 'match') &&
    stoppableByReview(deal) &&
    timestamp >= time(deal.reservation.expiresAt)
  ) {
    actions.push('EXPIRE');
  }
  if (
    eligibleNow &&
    independentAdmin(state, deal, actor, 'escrow') &&
    deal.status === 'ESCROW_READY' &&
    timestamp < time(deal.quote.expiresAt)
  ) {
    actions.push('OPEN_ESCROW');
  }
  if (
    eligibleNow &&
    independentAdmin(state, deal, actor, 'verify') &&
    deal.status === 'FUNDED_PROTECTED' &&
    timestamp >= time(RULE.opensAt) &&
    timestamp < time(RULE.closesAt)
  ) {
    actions.push('RECHECK_HOLDING');
  }
  return actions;
}
function memberApprovalActions(deal, state, actor, side, timestamp) {
  if (timestamp >= time(deal.quote.expiresAt)) {
    return [];
  }
  switch (deal.status) {
    case 'OFFERED':
      return deal.termsAccepted[side] ? ['COUNTER'] : ['COUNTER', 'ACCEPT_TERMS'];
    case 'PROVISIONALLY_ACCEPTED':
      return deal.introConsents[side] ? [] : ['CONSENT_INTRO'];
    case 'IDENTITY_REVEALED':
      return actor.canSign === true &&
        !deal.contractSigned[side] &&
        state.orders[side === 'buyer' ? deal.buyOrderId : deal.sellOrderId].createdBy !==
          actor.id &&
        !(deal.negotiatorIds || []).includes(actor.id)
        ? ['SIGN_CONTRACT']
        : [];
    case 'CONTRACT_SIGNED':
      return actor.canSign === true && !deal.quoteAccepted[side] ? ['ACCEPT_QUOTE'] : [];
    default:
      return [];
  }
}
function available(deal, state, actor, timestamp) {
  if (actor.role === 'admin') {
    return staffActions(deal, state, actor, timestamp);
  }
  if (actor.role !== 'member' || actor.readOnly) {
    return [];
  }
  const side = party(deal, actor),
    status = deal.status,
    actions = [];
  if (!TERMINAL.has(status) && status !== 'DISPUTED') {
    actions.push('DISPUTE');
  }
  if (canStop(deal)) {
    actions.push('CANCEL');
  }
  if (HOLDS.has(status) || !currentDealParticipants(state, deal, timestamp)) {
    return actions;
  }
  actions.push(...memberApprovalActions(deal, state, actor, side, timestamp));
  if (
    ['CREDITS_REVERIFIED', 'TRANSFER_PENDING'].includes(status) &&
    timestamp < time(RULE.closesAt) &&
    !deal.evidence[side]
  ) {
    actions.push('SUBMIT_EVIDENCE');
  }
  return actions;
}
function projectRestrictedStaffDeal(deal, state, actor, publicReference, verify, timestamp) {
  const seller = state.organisations[deal.seller];
  const holdingReview = verify
    ? {
        quantityHalfUnits: deal.quantityHalfUnits,
        escrow: { status: deal.escrow?.status },
        holdingAccount: { registryId: seller.registryId, legalName: seller.legalName },
      }
    : { escrow: null };
  return {
    id: deal.id,
    publicReference,
    status: deal.status,
    schemeYear: deal.schemeYear,
    restricted: true,
    ...holdingReview,
    quote: null,
    statusHistory: clone(deal.statusHistory),
    contract: null,
    settlement: null,
    identity: null,
    evidence: {},
    actions: available(deal, state, actor, timestamp),
  };
}

function projectRestrictedMemberDeal(deal, side, publicReference) {
  return {
    id: deal.id,
    side,
    publicReference,
    status: deal.status,
    schemeYear: deal.schemeYear,
    restricted: true,
    statusHistory: clone(deal.statusHistory),
    quote: null,
    contract: null,
    escrow: null,
    settlement: null,
    actions: [],
  };
}

function projectEvidence(deal, side, reviewAccess, financeAccess) {
  if (!financeAccess) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(deal.evidence).map(([fieldKey, value]) => {
      if (!reviewAccess && fieldKey !== side) {
        return [fieldKey, { received: true, at: value.at }];
      }
      const identifiers = reviewAccess
        ? { sellerRegistryId: value.sellerRegistryId, buyerRegistryId: value.buyerRegistryId }
        : {};
      return [
        fieldKey,
        {
          ...identifiers,
          registryReference: value.registryReference,
          evidenceRef: value.evidenceRef,
          quantityHalfUnits: value.quantityHalfUnits,
          schemeYear: value.schemeYear,
          at: value.at,
        },
      ];
    })
  );
}

function projectDealContract(deal, contractAccess) {
  if (!deal.contract || !contractAccess) {
    return null;
  }
  return {
    documentHash: deal.contract.documentHash,
    template: deal.contract.template,
    scope: deal.contract.scope,
  };
}

function projectDealReviews(deal, reviewAccess) {
  const result = {
    reviewCount: deal.reviews.length,
    closureReviewCount: (deal.closureReviews || []).length,
  };
  if (reviewAccess) {
    result.closureReviews = clone(deal.closureReviews || []);
    result.reviews = clone(deal.reviews);
  }
  return result;
}

function projectDealHold(deal, reviewAccess) {
  if (!deal.hold) {
    return null;
  }
  return { at: deal.hold.at, ...(reviewAccess ? { reason: deal.hold.reason } : {}) };
}

function projectCommercialDeal(deal, state, actor, access) {
  const { side, publicReference, timestamp, reviewAccess, financeAccess, contractAccess } = access;
  const ownOrderId =
    side === 'seller' ? deal.sellOrderId : side === 'buyer' ? deal.buyOrderId : undefined;
  return {
    id: deal.id,
    side,
    publicReference,
    minLotHalfUnits: Math.max(
      state.orders[deal.buyOrderId].minLotHalfUnits,
      state.orders[deal.sellOrderId].minLotHalfUnits
    ),
    status: deal.status,
    schemeYear: deal.schemeYear,
    createdAt: deal.statusHistory[0]?.at,
    updatedAt: deal.updatedAt || deal.statusHistory.at(-1)?.at,
    quantityHalfUnits: deal.quantityHalfUnits,
    termsVersion: deal.termsVersion,
    quoteCurrent:
      timestamp < time(deal.quote.expiresAt) && timestamp < time(deal.reservation.expiresAt),
    quote: clone(deal.quote),
    quoteHistory: clone(deal.quoteHistory),
    reservation: clone(deal.reservation),
    identities: financeAccess ? clone(deal.identities) : null,
    contract: projectDealContract(deal, contractAccess),
    termsAccepted: redactApproval(deal.termsAccepted),
    introConsents: redactApproval(deal.introConsents),
    contractSigned: redactApproval(deal.contractSigned),
    quoteAccepted: redactApproval(deal.quoteAccepted),
    ownOrderId,
    escrow: financeAccess ? clone(deal.escrow) : null,
    ...(financeAccess && deal.fundingObservation
      ? { fundingObservation: clone(deal.fundingObservation) }
      : {}),
    evidence: projectEvidence(deal, side, reviewAccess, financeAccess),
    ...projectDealReviews(deal, reviewAccess),
    settlement: financeAccess ? clone(deal.settlement) : null,
    hold: projectDealHold(deal, reviewAccess),
    statusHistory: clone(deal.statusHistory),
    actions: available(deal, state, actor, timestamp),
  };
}

function projectDeal(deal, state, actor, { staff, scope, active, timestamp }) {
  const side = actor.role === 'member' ? party(deal, actor) : null;
  const publicReference = `EX-${deal.id.slice(5, 13).toUpperCase()}`;
  const reviewAccess = scope('review');
  const escrowAccess = scope('escrow');
  if (staff && !scope('match') && !reviewAccess && !escrowAccess) {
    const verify = scope('verify') && deal.status === 'FUNDED_PROTECTED';
    return projectRestrictedStaffDeal(deal, state, actor, publicReference, verify, timestamp);
  }
  if (side && !active) {
    return projectRestrictedMemberDeal(deal, side, publicReference);
  }
  return projectCommercialDeal(deal, state, actor, {
    side,
    publicReference,
    timestamp,
    reviewAccess,
    financeAccess: Boolean(side || escrowAccess || reviewAccess),
    contractAccess: Boolean(side || reviewAccess),
  });
}

function projectState(state, actor, options = {}) {
  actorOk(actor, true);
  if (actor.role === 'provider') {
    denied();
  }
  const timestamp =
    options.now === undefined
      ? Date.now()
      : typeof options.now === 'number'
        ? options.now
        : time(options.now);
  const staff = actor.role === 'admin',
    scope = name => staff && Array.isArray(actor.scopes) && actor.scopes.includes(name);
  const org =
    actor.orgId && Object.hasOwn(state.organisations, actor.orgId)
      ? state.organisations[actor.orgId]
      : null;
  const active =
    !staff && org?.status === 'VERIFIED' && timestamp < time(org.verification.expiresAt);
  const orgs = Object.values(state.organisations).filter(
    record => scope('verify') || (!staff && record.id === actor.orgId)
  );
  const orders = Object.values(state.orders).filter(
    record => scope('match') || (active && record.orgId === actor.orgId)
  );
  const deals = Object.values(state.deals).filter(
    deal =>
      scope('review') ||
      scope('escrow') ||
      scope('match') ||
      (scope('verify') && deal.status === 'FUNDED_PROTECTED') ||
      (scope('support') && HOLDS.has(deal.status)) ||
      (!staff &&
        org &&
        (active || (org.verification && !TERMINAL.has(deal.status))) &&
        [deal.buyer, deal.seller].includes(actor.orgId))
  );
  // Global activity counts can leak the trading activity of unrelated firms.
  const refs = new Set([...orgs, ...orders, ...deals].map(otherRecord => otherRecord.id));
  const result = {
    revision: scope('audit')
      ? state.revision
      : state.audit.filter(event => refs.has(event.ref)).length,
    sandbox: true,
    schemeRule: RULE,
    organisations: orgs.map(record => ({
      id: record.id,
      status: record.status,
      legalName: record.legalName,
      registryId: record.registryId,
      eligibility: record.eligibility,
      submittedAt: record.submittedAt,
      verificationCurrent:
        record.status === 'VERIFIED' && timestamp < time(record.verification?.expiresAt),
      verification: record.verification
        ? scope('verify')
          ? clone(record.verification)
          : {
              checkedAt: record.verification.checkedAt,
              expiresAt: record.verification.expiresAt,
            }
        : null,
      holdings: Object.values(state.holdings)
        .filter(holdingRecord => (scope('verify') || active) && holdingRecord.orgId === record.id)
        .map(holdingRecord => ({
          schemeYear: holdingRecord.schemeYear,
          quantityHalfUnits: holdingRecord.quantityHalfUnits,
          checkedAt: holdingRecord.checkedAt,
          expiresAt: holdingRecord.expiresAt,
          current: timestamp < time(holdingRecord.expiresAt),
          ...(scope('verify')
            ? {
                reference: holdingRecord.reference,
              }
            : {}),
        })),
    })),
    orders: orders.map(({ createdBy: _createdBy, orgId, ...record }) => ({
      ...clone(record),
      ...(scope('match')
        ? {
            orgId,
          }
        : {}),
      effectiveStatus:
        record.status === 'OPEN' && !(timestamp < time(record.expiresAt))
          ? 'EXPIRED'
          : record.status,
      availableHalfUnits:
        record.status === 'OPEN' && timestamp < time(record.expiresAt)
          ? record.remainingHalfUnits - record.reservedHalfUnits
          : 0,
    })),
    deals: deals.map(deal => projectDeal(deal, state, actor, { staff, scope, active, timestamp })),
  };
  if (scope('finance')) {
    result.financeTransactions = Object.values(state.deals).map(deal => ({
      id: deal.id,
      status: deal.status,
      schemeYear: deal.schemeYear,
      quantityHalfUnits: deal.quantityHalfUnits,
      quote: clone(deal.quote),
      settlement: clone(deal.settlement),
      ...(deal.fundingObservation ? { fundingObservation: clone(deal.fundingObservation) } : {}),
      escrow: deal.escrow
        ? {
            reference: deal.escrow.reference,
            status: deal.escrow.status,
          }
        : null,
    }));
  }
  if (scope('audit')) {
    result.audit = clone(state.audit);
  }
  return result;
}
function applyCommand(original, actor, command, options = {}) {
  actorOk(actor);
  check(
    original && original.schemaVersion === 1 && original.sandbox === true,
    'INVALID_STATE',
    'Only a sandbox exchange is supported'
  );
  check(
    command && typeof command === 'object' && !Array.isArray(command),
    'INVALID_COMMAND',
    'Invalid exchange command'
  );
  if (command.mode !== undefined) {
    check(command.mode === 'sandbox', 'SANDBOX_ONLY', 'Live operations are disabled', 403);
  }
  const type = token(command.type, 'command');
  const timestamp =
    options.now === undefined
      ? Date.now()
      : typeof options.now === 'number'
        ? options.now
        : Date.parse(options.now);
  check(Number.isFinite(timestamp), 'INVALID_TIME', 'Invalid server clock');
  const at = iso(timestamp),
    principal = actor;
  const key =
    command.idempotencyKey === undefined ? null : token(command.idempotencyKey, 'idempotency key');
  const cacheKey = key
    ? digest([principal.role, principal.id, principal.orgId ?? null, key])
    : null;
  const fingerprint = digest(stable(command));
  if (cacheKey && original.receipts[cacheKey]) {
    const receipt = original.receipts[cacheKey];
    check(
      receipt.fingerprint === fingerprint,
      'IDEMPOTENCY_CONFLICT',
      'Key reused with different data',
      409
    );
    return {
      state: original,
      result: clone(receipt.result),
    };
  }
  if (command.expectedRevision !== undefined) {
    check(
      command.expectedRevision === original.revision,
      'STALE_REVISION',
      'Workspace changed',
      409
    );
  }
  if (type.startsWith('PROVIDER_')) {
    role(principal, 'provider');
    check(
      command.mode === 'sandbox' && key,
      'SANDBOX_ONLY',
      'Sandbox events require a unique event key',
      403
    );
  }
  // A replay or rejection above is read-only. Copy the aggregate immediately
  // before the first mutation so retries do not clone the entire audit history.
  const state = clone(original);
  expireUnusedReservations(state, principal, command, timestamp);
  const handler = Object.hasOwn(WORKSPACE_TRANSITIONS, type) ? WORKSPACE_TRANSITIONS[type] : null;
  const result = handler
    ? handler(state, principal, command, timestamp, at)
    : dispatchDealCommand(state, principal, command, timestamp, at, type);
  if (own(state.deals, result.id)) {
    state.deals[result.id].updatedAt = at;
  }
  state.revision = safe(BigInt(state.revision) + 1n);
  state.audit.push({
    seq: state.revision,
    type,
    ref: result.id,
    actorId: principal.id,
    at,
    status: result.status,
    ...(typeof command.reason === 'string'
      ? {
          reason: command.reason.slice(0, 600),
        }
      : {}),
    ...(own(state.deals, result.id)
      ? {
          termsVersion: state.deals[result.id].termsVersion,
        }
      : {}),
  });
  if (cacheKey) {
    state.receipts[cacheKey] = {
      fingerprint,
      result: clone(result),
    };
  }
  return { state, result };
}
module.exports = {
  createState,
  quote,
  applyCommand,
  projectState,
  DomainError,
  SCHEME_RULE: RULE,
};
