'use strict';
const test = globalThis.it || require('node:test').test;
const assert = require('node:assert/strict');
const {
  createState,
  applyCommand,
  quote,
  projectState,
  DomainError,
  SCHEME_RULE,
} = require('../../lib/exchange-domain');
const START = '2026-12-27T12:00:00Z',
  staff = id => ({ role: 'admin', id, scopes: ['verify', 'match', 'escrow', 'review', 'audit'] });
const seller = { role: 'member', id: 'originS', orgId: 'orgS' },
  buyer = { role: 'member', id: 'originB', orgId: 'orgB' };
const ss = { ...seller, id: 'signerS', canSign: true },
  bs = { ...buyer, id: 'signerB', canSign: true };
const checker = staff('verifier'),
  second = staff('second'),
  cert = staff('cert');
const provider = { role: 'provider', id: 'sandbox-only-source' };
const amounts = { quantityHalfUnits: 2, unitPricePence: 30000, escrowFeePence: 598 };
function fx() {
  let state = createState(),
    now = Date.parse(START),
    seq = 0;
  const run = (a, type, body = {}) => {
    const out = applyCommand(state, a, { type, ...body }, { now });
    state = out.state;
    return out.result;
  };
  const S = () => state,
    cb = (type, body) =>
      run(provider, type, { mode: 'sandbox', idempotencyKey: `event-${++seq}`, ...body });
  const enroll = (a, kind, id, name) => {
    run(a, 'APPLY_ORG', { registryId: id, legalName: name, eligibility: kind });
    run(checker, 'VERIFY_ORG', { orgId: a.orgId, approved: true, reference: 'verified-record' });
  };
  enroll(seller, 'certificateHolder', 'regS', 'Invisible seller limited');
  enroll(buyer, 'participant', 'regB', 'Invisible buyer limited');
  const sy = '2026/27',
    os = { schemeYear: sy, quantityHalfUnits: 10, unitPricePence: 30000 };
  run(checker, 'VERIFY_HOLDING', {
    orgId: seller.orgId,
    schemeYear: sy,
    quantityHalfUnits: 10,
    reference: 'official-hold',
  });
  const so = run(seller, 'CREATE_ORDER', { ...os, side: 'sell' }).id,
    bo = run(buyer, 'CREATE_ORDER', { ...os, side: 'buy' }).id;
  const match = () => run(cert, 'MATCH', { buyOrderId: bo, sellOrderId: so, ...amounts }).id;
  const d = match(),
    f = { dealId: d, termsVersion: 1 },
    D = () => state.deals[d];
  const provisional = () => {
    for (const a of [buyer, seller]) {
      run(a, 'ACCEPT_TERMS', f);
    }
  };
  const reveal = () => {
    provisional();
    for (const a of [buyer, seller]) {
      run(a, 'CONSENT_INTRO', f);
    }
  };
  const signing = () => {
    reveal();
    for (const a of [bs, ss]) {
      run(a, 'SIGN_CONTRACT', { ...f, contractHash: D().contract.documentHash });
    }
  };
  const proposal = () => {
    signing();
    for (const a of [bs, ss]) {
      run(a, 'ACCEPT_QUOTE', f);
    }
    run(checker, 'OPEN_ESCROW', f);
  };
  const event = (type, p = {}) => cb(type, { dealId: d, providerRef: D().escrow.reference, ...p });
  const funded = () => {
    proposal();
    event('PROVIDER_ACCEPTED');
    event('PROVIDER_FUNDED', {
      amountPence: 31348,
      currency: 'GBP',
      cleared: true,
      protected: true,
      payerRegistryId: 'regB',
    });
  };
  const recheck = () => {
    funded();
    run(cert, 'RECHECK_HOLDING', {
      dealId: d,
      reference: 'fresh-forevidence',
      quantityHalfUnits: 10,
    });
  };
  const ev = {
    dealId: d,
    registryReference: 'transfer-123',
    quantityHalfUnits: 2,
    schemeYear: sy,
    sellerRegistryId: 'regS',
    buyerRegistryId: 'regB',
  };
  const evidence = () => {
    recheck();
    run(seller, 'SUBMIT_EVIDENCE', { ...ev, evidenceRef: 'seller-doc' });
    run(buyer, 'SUBMIT_EVIDENCE', { ...ev, evidenceRef: 'buyer-doc' });
  };
  const confirm = () => {
    evidence();
    run(checker, 'REVIEW_TRANSFER', { dealId: d, reference: 'official-check-1' });
    run(second, 'REVIEW_TRANSFER', { dealId: d, reference: 'official-check-2' });
  };
  const end = () => {
    confirm();
    event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
    event('PROVIDER_SELLER_PAID', {
      currency: 'GBP',
      sellerPaidPence: 29250,
      sellerRegistryId: 'regS',
    });
    event('PROVIDER_SETTLED', {
      currency: 'GBP',
      commissionReceivedPence: 1500,
      escrowFeePence: 598,
      remittanceRef: 'sim-payout',
    });
  };
  return {
    S,
    D,
    run,
    match,
    d,
    f,
    so,
    bo,
    sy,
    os,
    ev,
    enroll,
    provisional,
    reveal,
    signing,
    proposal,
    event,
    funded,
    recheck,
    evidence,
    confirm,
    end,
    advance: ms => {
      now += ms;
    },
    setClock: v => {
      now = Date.parse(v);
    },
    view: a => projectState(state, a, { now }),
  };
}
const errors = (fn, code) => assert.throws(fn, e => e instanceof DomainError && e.code === code);
test('published illustrative waterfalls, no VAT or provider confirmation claimed', () => {
  for (const [q, e, g, b, s, k] of [
    [2, 598, 30000, 31348, 29250, 1500],
    [2000, 59232, 30000000, 30809232, 29250000, 1500000],
    [20000, 59232, 300000000, 307559232, 292500000, 15000000],
  ]) {
    const r = quote({ quantityHalfUnits: q, unitPricePence: 30000, escrowFeePence: e });
    assert.deepEqual(
      [r.grossPence, r.buyerTotalPence, r.sellerNetPence, r.platformFeePence],
      [g, b, s, k]
    );
    assert.equal(r.scope, 'SANDBOX_ONLY');
    assert.equal(r.taxStatus, 'EXCLUDED_UNCONFIRMED');
  }
});
test('integer half-units use penny half-up at both rounding steps and per side', () => {
  const p = quote({ quantityHalfUnits: 1, unitPricePence: 41, escrowFeePence: 0 });
  assert.equal(p.grossPence, 21);
  assert.equal(p.sellerFeePence, 1);
  assert.equal(
    quote({ quantityHalfUnits: 2, unitPricePence: 500, escrowFeePence: 0 }).platformFeePence,
    26
  );
  for (const k of ['quantityHalfUnits', 'unitPricePence', 'escrowFeePence']) {
    for (const v of [-1, 1.5, Infinity, NaN, '2']) {
      errors(() => quote({ ...amounts, [k]: v }), 'INVALID_AMOUNT');
    }
  }
  errors(
    () => quote({ ...amounts, quantityHalfUnits: Number.MAX_SAFE_INTEGER }),
    'AMOUNT_OVERFLOW'
  );
});
test('pure command: failed command does not mutate source; duplicate retry returns same outcome', () => {
  const s = createState(),
    cmd = {
      type: 'APPLY_ORG',
      eligibility: 'participant',
      registryId: 'ref',
      legalName: 'Limited',
      idempotencyKey: 'try-1',
    };
  const t = applyCommand(s, buyer, cmd, { now: START });
  assert.equal(s.revision, 0);
  assert.equal(t.state.revision, 1);
  const replay = applyCommand(t.state, buyer, cmd, { now: START });
  assert.equal(replay.state, t.state);
  // Compare the wire contract; Jest runs structuredClone in a separate realm.
  assert.equal(JSON.stringify(replay.result), JSON.stringify(t.result));
  errors(
    () => applyCommand(t.state, buyer, { ...cmd, legalName: 'Changed' }, { now: START }),
    'IDEMPOTENCY_CONFLICT'
  );
  errors(
    () =>
      applyCommand(
        t.state,
        buyer,
        { ...cmd, expectedRevision: 0, idempotencyKey: 'try-2' },
        { now: START }
      ),
    'STALE_REVISION'
  );
});
test('replays and rejected stale commands do not clone or mutate the exchange aggregate', () => {
  const cmd = {
    type: 'APPLY_ORG',
    eligibility: 'participant',
    registryId: 'ref',
    legalName: 'Limited',
    idempotencyKey: 'retry-clone',
  };
  const first = applyCommand(createState(), buyer, cmd, { now: START });
  const original = first.state;
  const before = JSON.stringify(original);
  const realClone = globalThis.structuredClone;
  let fullClones = 0;
  globalThis.structuredClone = value => {
    if (value === original) {
      fullClones += 1;
    }
    return realClone(value);
  };
  try {
    const replay = applyCommand(original, buyer, cmd, { now: START });
    assert.equal(replay.state, original);
    assert.notEqual(replay.result, first.result);
    assert.equal(JSON.stringify(replay.result), JSON.stringify(first.result));
    errors(
      () => applyCommand(original, buyer, { ...cmd, legalName: 'Changed' }, { now: START }),
      'IDEMPOTENCY_CONFLICT'
    );
    errors(
      () =>
        applyCommand(
          original,
          buyer,
          { ...cmd, expectedRevision: 0, idempotencyKey: 'stale-clone' },
          { now: START }
        ),
      'STALE_REVISION'
    );
    assert.equal(fullClones, 0);
    assert.equal(JSON.stringify(original), before);
  } finally {
    globalThis.structuredClone = realClone;
  }
});
test('privacy: pre-consent counterparties receive only anonymous matched terms, no global order book', () => {
  const x = fx();
  x.provisional();
  x.run(seller, 'CONSENT_INTRO', x.f);
  const view = x.view(buyer);
  assert.equal(view.orders.length, 1);
  assert.equal(view.deals.length, 1);
  assert.equal(view.deals[0].identities, null);
  assert.equal(view.deals[0].minLotHalfUnits, 1);
  assert.match(view.deals[0].publicReference, /^EX-[0-9A-F]{8}$/);
  for (const privateValue of ['orgS', 'regS', 'Invisible seller limited', 'originS', x.so]) {
    assert.ok(!JSON.stringify(view).includes(privateValue));
  }
  assert.equal(x.view({ role: 'member', id: 'new', orgId: null }).deals.length, 0);
  assert.equal(x.view({ role: 'admin', id: 'ordinary' }).orders.length, 0);
  const outsider = { role: 'member', id: 'other', orgId: 'other-company' };
  assert.deepEqual(x.view(outsider).orders, []);
  errors(() => x.run(outsider, 'DISPUTE', { dealId: x.d, reason: 'test' }), 'NOT_FOUND');
  x.run(buyer, 'CONSENT_INTRO', x.f);
  assert.equal(x.view(buyer).deals[0].identities.seller.legalName, 'Invisible seller limited');
});
test('verification, dual organisational approval and explicit scoped staff roles', () => {
  const x = fx();
  errors(
    () =>
      x.run({ role: 'admin', id: 'generic' }, 'VERIFY_ORG', {
        orgId: seller.orgId,
        approved: false,
        reference: 'r',
      }),
    'FORBIDDEN'
  );
  errors(
    () =>
      x.run({ ...checker, id: seller.id }, 'VERIFY_ORG', {
        orgId: seller.orgId,
        approved: true,
        reference: 'r',
      }),
    'FORBIDDEN'
  );
  errors(() => x.run(seller, 'CREATE_ORDER', { ...x.os, side: 'buy' }), 'INELIGIBLE');
  errors(() => x.run({ ...buyer, readOnly: true }, 'ACCEPT_TERMS', x.f), 'FORBIDDEN');
  x.reveal();
  const cmd = { ...x.f, contractHash: x.D().contract.documentHash };
  errors(() => x.run({ ...seller, canSign: true }, 'SIGN_CONTRACT', cmd), 'FORBIDDEN');
  errors(() => x.run(ss, 'SIGN_CONTRACT', { ...cmd, contractHash: 'stale' }), 'CONTRACT_CHANGED');
  x.run(ss, 'SIGN_CONTRACT', cmd);
  assert.equal(x.D().status, 'IDENTITY_REVEALED');
  x.run(bs, 'SIGN_CONTRACT', cmd);
  assert.equal(x.D().status, 'CONTRACT_SIGNED');
});
test('counteroffer clears approvals, changes hash, preserves history, rejects stale terms', () => {
  const x = fx();
  const old = x.D().quote.termsHash;
  x.run(buyer, 'ACCEPT_TERMS', x.f);
  x.run(seller, 'COUNTER', { ...x.f, unitPricePence: 31000 });
  const d = x.D();
  assert.equal(d.quoteHistory.length, 2);
  assert.notEqual(d.quote.termsHash, old);
  assert.deepEqual(d.termsAccepted, {});
  errors(() => x.run(buyer, 'ACCEPT_TERMS', x.f), 'STALE_TERMS');
  x.run(buyer, 'ACCEPT_TERMS', { dealId: x.d, termsVersion: 2 });
});
test('reserve at most verified stock; no edit or withdraw while reserved; cancellation returns units', () => {
  const x = fx();
  errors(
    () => x.run(seller, 'CREATE_ORDER', { ...x.os, side: 'sell', quantityHalfUnits: 1 }),
    'INSUFFICIENT_HOLDING'
  );
  errors(() => x.run(seller, 'WITHDRAW_ORDER', { orderId: x.so }), 'RESERVED');
  errors(() => x.run(seller, 'EDIT_ORDER', { orderId: x.so, ...x.os }), 'REQUEST_UNAVAILABLE');
  for (let i = 0; i < 4; i++) {
    x.match();
  }
  errors(x.match, 'REQUEST_UNAVAILABLE');
  assert.equal(x.S().orders[x.so].reservedHalfUnits, 10);
  x.run(buyer, 'CANCEL', { dealId: x.d, reason: 'No longer matching' });
  assert.equal(x.S().orders[x.so].reservedHalfUnits, 8);
  assert.equal(x.D().settlement.commissionReceivedPence, 0);
});
test('unmatched residual request can be edited/withdrawn; expiry does not silently extend or authorise funding', () => {
  const x = fx();
  x.run(seller, 'CANCEL', { dealId: x.d, reason: 'Amend request' });
  x.run(seller, 'EDIT_ORDER', { orderId: x.so, ...x.os, quantityHalfUnits: 5 });
  assert.equal(x.S().orders[x.so].remainingHalfUnits, 5);
  x.run(seller, 'WITHDRAW_ORDER', { orderId: x.so });
  assert.equal(x.S().orders[x.so].status, 'WITHDRAWN');
  const y = fx();
  y.advance(24 * 3600e3);
  errors(() => y.run(buyer, 'ACCEPT_TERMS', y.f), 'OFFER_EXPIRED');
  y.run(checker, 'EXPIRE', { dealId: y.d });
  assert.equal(y.D().reservation.status, 'RELEASED');
});
test('scheme year and UK deadline buffer fail closed; avoids UTC-midnight extra trading hour', () => {
  const x = fx();
  x.setClock(SCHEME_RULE.opensAt);
  errors(
    () => x.run(buyer, 'CREATE_ORDER', { ...x.os, side: 'buy', schemeYear: '2027/28' }),
    'INVALID_SCHEME_YEAR'
  );
  // Renew application verification at future clock to isolate the window check.
  for (const [v, err] of [
    [SCHEME_RULE.stopNewAt, 'DEADLINE_BUFFER'],
    [SCHEME_RULE.closesAt, 'WINDOW_CLOSED'],
  ]) {
    x.setClock(v);
    x.run(checker, 'VERIFY_ORG', { orgId: buyer.orgId, approved: true, reference: 'r' });
    errors(() => x.run(buyer, 'CREATE_ORDER', { ...x.os, side: 'buy' }), err);
  }
});
test('sandbox-only protected funding requires exact quote, payer, clearance and external reference', () => {
  const x = fx();
  x.proposal();
  const ref = x.D().escrow.reference;
  errors(
    () =>
      x.run(buyer, 'PROVIDER_FUNDED', {
        dealId: x.d,
        providerRef: ref,
        mode: 'sandbox',
        idempotencyKey: 'e01',
      }),
    'FORBIDDEN'
  );
  errors(
    () =>
      x.run(provider, 'PROVIDER_ACCEPTED', {
        dealId: x.d,
        providerRef: ref,
        mode: 'live',
        idempotencyKey: 'e02',
      }),
    'SANDBOX_ONLY'
  );
  errors(
    () => x.event('PROVIDER_FUNDED', { amountPence: 31348, currency: 'GBP' }),
    'INVALID_STATE'
  );
  errors(
    () => x.event('PROVIDER_ACCEPTED', { providerRef: 'wrong' }),
    'PROVIDER_REFERENCE_MISMATCH'
  );
  x.event('PROVIDER_ACCEPTED');
  x.event('PROVIDER_FUNDED', {
    amountPence: 31348,
    currency: 'GBP',
    cleared: true,
    protected: false,
    payerRegistryId: 'regB',
  });
  assert.equal(x.D().status, 'RECONCILIATION_REQUIRED');
  errors(
    () => x.run(checker, 'RECHECK_HOLDING', { dealId: x.d, quantityHalfUnits: 10, reference: 'r' }),
    'INVALID_STATE'
  );
});
test('repeated provider reference/event id is idempotent, rejected if content differs', () => {
  const x = fx();
  x.proposal();
  const c = {
    dealId: x.d,
    providerRef: x.D().escrow.reference,
    mode: 'sandbox',
    idempotencyKey: 'event-a',
  };
  const r = x.run(provider, 'PROVIDER_ACCEPTED', c),
    rev = x.S().revision;
  assert.equal(JSON.stringify(x.run(provider, 'PROVIDER_ACCEPTED', c)), JSON.stringify(r));
  assert.equal(x.S().revision, rev);
  errors(
    () => x.run(provider, 'PROVIDER_ACCEPTED', { ...c, providerRef: 'different' }),
    'IDEMPOTENCY_CONFLICT'
  );
});
test('suspension and official holdings shortfall freeze; no sensitive member workspace when suspended', () => {
  const x = fx();
  x.run(checker, 'VERIFY_HOLDING', {
    orgId: seller.orgId,
    schemeYear: x.sy,
    quantityHalfUnits: 1,
    reference: 'lower-balance',
  });
  assert.equal(x.D().status, 'COMPLIANCE_HOLD');
  x.run(checker, 'VERIFY_ORG', { orgId: seller.orgId, approved: false, reference: 'suspended' });
  const limited = x.view(seller).deals;
  assert.equal(limited.length, 1);
  assert.equal(limited[0].id, x.d);
  assert.equal(limited[0].restricted, true);
  assert.equal(limited[0].quote, null);
  assert.equal(limited[0].settlement, null);
  assert.ok(!('identities' in limited[0]));
  assert.deepEqual(limited[0].actions, []);
  assert.equal(x.view(seller).orders.length, 0);
  x.run(checker, 'VERIFY_ORG', { orgId: seller.orgId, approved: true, reference: 'restored' });
  assert.equal(x.D().status, 'COMPLIANCE_HOLD');
});
test('no success commission from protected funding, one-sided or self-reviewed delivery, or release click', () => {
  const x = fx();
  x.recheck();
  assert.equal(x.D().settlement.commissionReceivedPence, 0);
  x.run(buyer, 'SUBMIT_EVIDENCE', { ...x.ev, evidenceRef: 'b-doc' });
  errors(
    () => x.run(checker, 'REVIEW_TRANSFER', { dealId: x.d, reference: 'off' }),
    'EVIDENCE_INCOMPLETE'
  );
  x.run(seller, 'SUBMIT_EVIDENCE', { ...x.ev, evidenceRef: 's-doc' });
  errors(
    () => x.run({ ...checker, id: buyer.id }, 'REVIEW_TRANSFER', { dealId: x.d, reference: 'off' }),
    'FORBIDDEN'
  );
  x.run(checker, 'REVIEW_TRANSFER', { dealId: x.d, reference: 'off' });
  errors(() => x.run(checker, 'REVIEW_TRANSFER', { dealId: x.d, reference: 'off2' }), 'FORBIDDEN');
  errors(
    () => x.run(second, 'REVIEW_TRANSFER', { dealId: x.d, reference: 'off' }),
    'INDEPENDENT_REVIEW_REQUIRED'
  );
  x.run(second, 'REVIEW_TRANSFER', { dealId: x.d, reference: 'off2' });
  assert.equal(x.D().status, 'OFFICIAL_TRANSFER_CONFIRMED');
  assert.equal(x.D().settlement.commissionReceivedPence, 0);
  errors(() => x.run(checker, 'PROVIDER_RELEASE_PENDING', { dealId: x.d }), 'FORBIDDEN');
});
test('partial delivery, conflicting or repeated evidence puts case on hold; forbids refund/release', () => {
  for (const make of [
    x => ({ ...x.ev, quantityHalfUnits: 1, evidenceRef: 'second' }),
    x => ({ ...x.ev, evidenceRef: 'first' }),
    x => ({ ...x.ev, registryReference: 'other', evidenceRef: 'second' }),
  ]) {
    const x = fx();
    x.recheck();
    x.run(seller, 'SUBMIT_EVIDENCE', { ...x.ev, evidenceRef: 'first' });
    x.run(buyer, 'SUBMIT_EVIDENCE', make(x));
    assert.equal(x.D().status, 'RECONCILIATION_REQUIRED');
    errors(
      () => x.run(checker, 'REQUEST_REFUND', { dealId: x.d, reason: 'incorrect transfer' }),
      'INVALID_STATE'
    );
    errors(
      () => x.event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' }),
      'INVALID_STATE'
    );
    assert.equal(x.D().settlement.commissionReceivedPence, 0);
  }
});
test('disputed or expired recheck cannot settle; protect funds if transfer might have been attempted', () => {
  const x = fx();
  x.recheck();
  x.advance(3600e3);
  x.run(buyer, 'SUBMIT_EVIDENCE', { ...x.ev, evidenceRef: 'late-proof' });
  assert.equal(x.D().status, 'RECONCILIATION_REQUIRED');
  const y = fx();
  y.recheck();
  y.run(seller, 'DISPUTE', { dealId: y.d, reason: 'awaiting official status' });
  errors(
    () => y.run(checker, 'REQUEST_REFUND', { dealId: y.d, reason: 'failed delivery' }),
    'MANUAL_REVIEW_REQUIRED'
  );
});
test('fixed refund after independent sandbox reconciliation, no success fees on failed deal', () => {
  const x = fx();
  x.funded();
  x.run(seller, 'DISPUTE', { dealId: x.d, reason: 'cancel before any delivery' });
  x.run(checker, 'REQUEST_REFUND', { dealId: x.d, reason: 'provider reconciliation requested' });
  x.event('PROVIDER_REFUNDED', {
    refundedPence: 30750,
    providerChargePence: 598,
    currency: 'GBP',
    payerRegistryId: 'regB',
  });
  assert.equal(x.D().status, 'REFUNDED');
  assert.equal(x.D().reservation.status, 'RELEASED');
  assert.equal(x.D().settlement.commissionReceivedPence, 0);
});
test('only exact independent seller payout and subsequent broker remittance produce settlement and archive', () => {
  const x = fx();
  x.end();
  assert.equal(x.D().status, 'SETTLED');
  assert.equal(x.D().settlement.commissionReceivedPence, 1500);
  assert.equal(x.D().settlement.sellerPaidPence, 29250);
  assert.equal(x.S().orders[x.so].remainingHalfUnits, 8);
  assert.equal(x.S().holdings['orgS:2026/27'].quantityHalfUnits, 8);
  assert.equal(x.D().reservation.status, 'CONSUMED');
  x.run(checker, 'ARCHIVE', { dealId: x.d });
  assert.equal(x.D().status, 'ARCHIVED');
  assert.ok(x.S().audit.length >= 25);
  const y = fx();
  y.confirm();
  y.event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'INDEPENDENT_REFEREE' });
  y.event('PROVIDER_SELLER_PAID', {
    currency: 'GBP',
    sellerPaidPence: 29250,
    sellerRegistryId: 'wrong',
  });
  assert.equal(y.D().status, 'RECONCILIATION_REQUIRED');
  assert.equal(y.D().settlement.commissionReceivedPence, 0);
});
test('a batch total, net-of-surcharge amount or incorrect escrow charge is not a deal remittance', () => {
  const cases = [
    { commissionReceivedPence: 3000, escrowFeePence: 598 },
    { commissionReceivedPence: 1499, escrowFeePence: 598 },
    { commissionReceivedPence: 1500, escrowFeePence: 599 },
  ];
  for (const remittance of cases) {
    const x = fx();
    x.confirm();
    x.event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
    x.event('PROVIDER_SELLER_PAID', {
      currency: 'GBP',
      sellerPaidPence: 29250,
      sellerRegistryId: 'regS',
    });
    x.event('PROVIDER_SETTLED', {
      ...remittance,
      currency: 'GBP',
      remittanceRef: 'bank-batch',
    });
    const deal = x.D();
    assert.equal(deal.status, 'RECONCILIATION_REQUIRED');
    assert.equal(deal.settlement.commissionReceivedPence, 0);
    assert.equal(deal.settlement.remittanceRef, undefined);
    assert.equal(deal.settlement.sellerPaidPence, 29250);
    assert.equal(deal.reservation.status, 'CONSUMED');
  }
});
test('a remittance reference cannot settle two deals through whitespace or case variants', () => {
  const x = fx();
  x.end();
  const dealId = x.match();
  const f = { dealId, termsVersion: 1 };
  const deal = () => x.S().deals[dealId];
  for (const actor of [buyer, seller]) {
    x.run(actor, 'ACCEPT_TERMS', f);
  }
  for (const actor of [buyer, seller]) {
    x.run(actor, 'CONSENT_INTRO', f);
  }
  for (const signatory of [bs, ss]) {
    x.run(signatory, 'SIGN_CONTRACT', { ...f, contractHash: deal().contract.documentHash });
  }
  for (const signatory of [bs, ss]) {
    x.run(signatory, 'ACCEPT_QUOTE', f);
  }
  x.run(checker, 'OPEN_ESCROW', f);
  let seq = 0;
  const event = (type, fields = {}) =>
    x.run(provider, type, {
      mode: 'sandbox',
      idempotencyKey: `second-deal-${++seq}`,
      dealId,
      providerRef: deal().escrow.reference,
      ...fields,
    });
  event('PROVIDER_ACCEPTED');
  event('PROVIDER_FUNDED', {
    amountPence: 31348,
    currency: 'GBP',
    cleared: true,
    protected: true,
    payerRegistryId: 'regB',
  });
  x.run(cert, 'RECHECK_HOLDING', {
    dealId,
    reference: 'fresh-second-holding',
    quantityHalfUnits: 8,
  });
  const transfer = { ...x.ev, dealId, registryReference: 'second-transfer' };
  x.run(seller, 'SUBMIT_EVIDENCE', { ...transfer, evidenceRef: 'second-seller-doc' });
  x.run(buyer, 'SUBMIT_EVIDENCE', { ...transfer, evidenceRef: 'second-buyer-doc' });
  x.run(checker, 'REVIEW_TRANSFER', { dealId, reference: 'second-official-review-1' });
  x.run(second, 'REVIEW_TRANSFER', { dealId, reference: 'second-official-review-2' });
  event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
  event('PROVIDER_SELLER_PAID', {
    currency: 'GBP',
    sellerPaidPence: 29250,
    sellerRegistryId: 'regS',
  });
  event('PROVIDER_SETTLED', {
    currency: 'GBP',
    commissionReceivedPence: 1500,
    escrowFeePence: 598,
    remittanceRef: '  SIM-PAYOUT  ',
  });
  assert.equal(deal().status, 'RECONCILIATION_REQUIRED');
  assert.equal(deal().settlement.commissionReceivedPence, 0);
  assert.equal(deal().settlement.remittanceRef, undefined);
  assert.equal(deal().settlement.sellerPaidPence, 29250);
  assert.equal(deal().reservation.status, 'CONSUMED');
  assert.equal(x.D().status, 'SETTLED');
  assert.equal(x.D().settlement.commissionReceivedPence, 1500);
  assert.equal(x.D().settlement.remittanceRef, 'sim-payout');
});
test('separate finance-only ledger excludes legal identities, document IDs, holdings and negotiation roles', () => {
  const x = fx();
  x.end();
  const fin = x.view({ id: 'finance-staff', role: 'admin', scopes: ['finance'] });
  assert.deepEqual(fin.organisations, []);
  assert.deepEqual(fin.orders, []);
  assert.deepEqual(fin.deals, []);
  assert.equal(fin.financeTransactions[0].settlement.commissionReceivedPence, 1500);
  for (const privateValue of [
    'regS',
    'regB',
    'Invisible seller limited',
    'seller-doc',
    'reviewerId',
    'orgS',
  ]) {
    assert.ok(!JSON.stringify(fin).includes(privateValue));
  }
  const matching = x.view({ id: 'limited-matcher', role: 'admin', scopes: ['match'] }).deals[0];
  assert.equal(matching.escrow, null);
  assert.equal(matching.settlement, null);
  assert.deepEqual(matching.evidence, {});
  assert.equal(matching.identities, null);
  const review = x.view(checker).deals[0];
  assert.equal(review.evidence.seller.sellerRegistryId, 'regS');
  assert.equal(review.reviews.length, 2);
});
test('unrelated member cannot infer market activity by comparing global revisions', () => {
  const x = fx();
  const stranger = { role: 'member', id: 'new-user', orgId: 'other-org' };
  const v = x.view(stranger).revision;
  x.run(buyer, 'ACCEPT_TERMS', x.f);
  assert.equal(x.view(stranger).revision, v);
});
test('scoped current-status projections use the server clock and record deal activity', () => {
  const x = fx();
  let buyerView = x.view(buyer),
    sellerView = x.view(seller);
  assert.equal(buyerView.organisations[0].verificationCurrent, true);
  assert.equal(buyerView.orders[0].effectiveStatus, 'OPEN');
  assert.equal(buyerView.deals[0].quoteCurrent, true);
  assert.equal(sellerView.organisations[0].holdings[0].current, true);
  const created = buyerView.deals[0].createdAt;
  x.advance(1000);
  x.run(buyer, 'COUNTER', { ...x.f, unitPricePence: 30123 });
  buyerView = x.view(buyer);
  assert.equal(buyerView.deals[0].createdAt, created);
  assert.equal(buyerView.deals[0].updatedAt, new Date(Date.parse(created) + 1000).toISOString());
  assert.equal(buyerView.deals[0].status, 'OFFERED');
  x.advance(86400000);
  buyerView = x.view(buyer);
  sellerView = x.view(seller);
  assert.equal(buyerView.deals[0].quoteCurrent, false);
  assert.equal(buyerView.deals[0].reservation.status, 'ACTIVE');
  assert.ok(!buyerView.deals[0].actions.includes('ACCEPT_TERMS'));
  assert.equal(sellerView.organisations[0].holdings[0].current, false);
  x.advance(7 * 86400000);
  assert.equal(x.view(buyer).orders[0].effectiveStatus, 'EXPIRED');
  assert.equal(x.view(buyer).orders[0].status, 'OPEN');
  assert.equal(x.view(buyer).orders[0].availableHalfUnits, 0);
  x.advance(90 * 86400000);
  buyerView = x.view(buyer);
  assert.equal(buyerView.organisations[0].verificationCurrent, false);
  assert.deepEqual(buyerView.orders, []);
  assert.equal(buyerView.deals[0].restricted, true);
  assert.equal(buyerView.deals[0].quoteCurrent, undefined);
});
test('pence ledger always reconciles for fractional quantities, pennies and both fee legs', () => {
  for (const q of [1, 2, 3, 10, 1001]) {
    for (const p of [1, 7, 19, 20, 21, 39, 40, 41, 101, 501, 12345]) {
      for (const e of [0, 1, 598]) {
        const r = quote({ quantityHalfUnits: q, unitPricePence: p, escrowFeePence: e });
        assert.equal(r.buyerTotalPence, r.sellerNetPence + r.platformFeePence + r.escrowFeePence);
        assert.ok(Number.isSafeInteger(r.grossPence) && r.sellerNetPence >= 0);
      }
    }
  }
});

test('an independently verified delivery disputed before release can resolve only through a sandbox referee event', () => {
  const x = fx();
  x.confirm();
  x.run(buyer, 'DISPUTE', { dealId: x.d, reason: 'Buyer requests referee review' });
  errors(
    () => x.event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' }),
    'INVALID_STATE'
  );
  errors(
    () =>
      x.run(checker, 'PROVIDER_RELEASE_PENDING', {
        dealId: x.d,
        releaseAuthority: 'INDEPENDENT_REFEREE',
      }),
    'FORBIDDEN'
  );
  const held = JSON.stringify(x.S());
  errors(
    () => x.event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'INDEPENDENT_REFEREE' }),
    'INVALID_FIELD'
  );
  assert.equal(JSON.stringify(x.S()), held);
  x.event('PROVIDER_RELEASE_PENDING', {
    releaseAuthority: 'INDEPENDENT_REFEREE',
    determinationReference: 'direct-referee-1',
  });
  assert.equal(x.D().status, 'RELEASE_PENDING');
  assert.equal(x.D().hold, null);
  assert.equal(x.D().disputeResolutions[0].determinationReference, 'direct-referee-1');
  x.run(seller, 'DISPUTE', { dealId: x.d, reason: 'Second independent review required' });
  errors(
    () =>
      x.event('PROVIDER_DISPUTE_RESOLVED', {
        releaseAuthority: 'INDEPENDENT_REFEREE',
        determinationReference: 'DIRECT-REFEREE-1',
      }),
    'DUPLICATE_RESOLUTION'
  );
  x.event('PROVIDER_DISPUTE_RESOLVED', {
    releaseAuthority: 'INDEPENDENT_REFEREE',
    determinationReference: 'direct-referee-2',
  });
  assert.equal(x.D().status, 'RELEASE_PENDING');
  assert.equal(x.D().settlement.commissionReceivedPence, 0);
  x.event('PROVIDER_SELLER_PAID', {
    currency: 'GBP',
    sellerPaidPence: 29250,
    sellerRegistryId: 'regS',
  });
  x.event('PROVIDER_SETTLED', {
    currency: 'GBP',
    commissionReceivedPence: 1500,
    escrowFeePence: 598,
    remittanceRef: 'referee-pay',
  });
  assert.equal(x.D().status, 'SETTLED');
});
test('a dispute cannot bypass compliance or reconciliation holds; referee cannot release a contested partial transfer', () => {
  const x = fx();
  x.confirm();
  x.run(checker, 'VERIFY_ORG', { orgId: buyer.orgId, approved: false, reference: 'suspended' });
  x.run(seller, 'DISPUTE', { dealId: x.d, reason: 'Concern' });
  assert.equal(x.D().status, 'COMPLIANCE_HOLD');
  x.run(checker, 'VERIFY_ORG', { orgId: buyer.orgId, approved: true, reference: 'restored' });
  errors(
    () => x.event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'INDEPENDENT_REFEREE' }),
    'INVALID_STATE'
  );
  const y = fx();
  y.recheck();
  y.run(seller, 'SUBMIT_EVIDENCE', { ...y.ev, evidenceRef: 'partial', quantityHalfUnits: 1 });
  y.run(buyer, 'DISPUTE', { dealId: y.d, reason: 'Partial' });
  assert.equal(y.D().status, 'RECONCILIATION_REQUIRED');
  errors(
    () => y.event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'INDEPENDENT_REFEREE' }),
    'INVALID_STATE'
  );
});
test('signatory cannot self-approve a deal it negotiated; an involved actor cannot later verify its own transaction', () => {
  const x = fx();
  x.run(bs, 'COUNTER', { ...x.f, unitPricePence: 30000 });
  const revised = { dealId: x.d, termsVersion: 2 };
  for (const a of [buyer, seller]) {
    x.run(a, 'ACCEPT_TERMS', revised);
  }
  for (const a of [buyer, seller]) {
    x.run(a, 'CONSENT_INTRO', revised);
  }
  assert.ok(!x.view(bs).deals[0].actions.includes('SIGN_CONTRACT'));
  errors(
    () => x.run(bs, 'SIGN_CONTRACT', { ...revised, contractHash: x.D().contract.documentHash }),
    'FORBIDDEN'
  );
  errors(
    () => x.run({ ...checker, id: bs.id }, 'CANCEL', { dealId: x.d, reason: 'self review' }),
    'FORBIDDEN'
  );
});
test('an expired uncontracted hold can be closed by an independent reviewer without recognising fees', () => {
  const x = fx();
  x.run(buyer, 'DISPUTE', { dealId: x.d, reason: 'No consent' });
  errors(
    () => x.run(seller, 'CANCEL', { dealId: x.d, reason: 'bypass hold' }),
    'MANUAL_REVIEW_REQUIRED'
  );
  x.advance(24 * 3600e3);
  x.run(checker, 'EXPIRE', { dealId: x.d });
  assert.equal(x.D().status, 'EXPIRED');
  assert.equal(x.D().reservation.status, 'RELEASED');
  assert.equal(x.D().settlement.commissionReceivedPence, 0);
});

test('expired signed but never escrowed contract can close only after two independently evidenced closure reviews', () => {
  const x = fx();
  x.signing();
  for (const signatory of [bs, ss]) {
    x.run(signatory, 'ACCEPT_QUOTE', x.f);
  }
  x.advance(24 * 3600e3);
  errors(() => x.run(checker, 'OPEN_ESCROW', x.f), 'OFFER_EXPIRED');
  errors(() => x.run(checker, 'EXPIRE', { dealId: x.d }), 'MANUAL_REVIEW_REQUIRED');
  assert.equal(x.D().reservation.status, 'ACTIVE');
  const closure = {
    dealId: x.d,
    authority: 'BOTH_PARTIES',
    reference: 'may-close-A',
    reason: 'Synthetic bilateral cancellation verified',
  };
  x.run(checker, 'REVIEW_UNFUNDED_CLOSURE', closure);
  assert.equal(x.D().status, 'DISPUTED');
  assert.equal(x.D().reservation.status, 'ACTIVE');
  assert.equal(x.view(checker).deals[0].actions.includes('REVIEW_UNFUNDED_CLOSURE'), false);
  assert.equal(x.view(second).deals[0].actions.includes('REVIEW_UNFUNDED_CLOSURE'), true);
  errors(
    () => x.run(checker, 'REVIEW_UNFUNDED_CLOSURE', { ...closure, reference: 'may-close-B' }),
    'INDEPENDENT_REVIEW_REQUIRED'
  );
  errors(
    () => x.run(second, 'REVIEW_UNFUNDED_CLOSURE', { ...closure, reference: 'MAY-CLOSE-A' }),
    'INDEPENDENT_REVIEW_REQUIRED'
  );
  errors(
    () =>
      x.run(second, 'REVIEW_UNFUNDED_CLOSURE', {
        ...closure,
        authority: 'INDEPENDENT_REFEREE',
        reference: 'may-close-B',
      }),
    'INDEPENDENT_REVIEW_REQUIRED'
  );
  x.run(second, 'REVIEW_UNFUNDED_CLOSURE', { ...closure, reference: 'may-close-B' });
  assert.equal(x.D().status, 'CANCELLED');
  assert.equal(x.D().reservation.status, 'RELEASED');
  assert.equal(x.S().orders[x.so].reservedHalfUnits, 0);
  assert.equal(x.D().settlement.commissionReceivedPence, 0);
  const y = fx();
  y.proposal();
  errors(
    () => y.run(checker, 'REVIEW_UNFUNDED_CLOSURE', { ...closure, dealId: y.d }),
    'MANUAL_REVIEW_REQUIRED'
  );
  assert.equal(y.D().reservation.status, 'ACTIVE');
});

test('post-delivery release and paid disputes resume only through independent provider determination, never a second payout', () => {
  const x = fx();
  x.confirm();
  x.event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
  x.run(buyer, 'DISPUTE', { dealId: x.d, reason: 'Synthetic payout contested' });
  errors(
    () =>
      x.event('PROVIDER_SELLER_PAID', {
        currency: 'GBP',
        sellerPaidPence: 29250,
        sellerRegistryId: 'regS',
      }),
    'INVALID_STATE'
  );
  errors(
    () =>
      x.event('PROVIDER_DISPUTE_RESOLVED', {
        releaseAuthority: 'BOTH_PARTIES',
        determinationReference: 'referee-1',
      }),
    'MANUAL_REVIEW_REQUIRED'
  );
  x.event('PROVIDER_DISPUTE_RESOLVED', {
    releaseAuthority: 'INDEPENDENT_REFEREE',
    determinationReference: 'referee-1',
  });
  assert.equal(x.D().status, 'RELEASE_PENDING');
  assert.equal(x.D().settlement.commissionReceivedPence, 0);
  x.event('PROVIDER_SELLER_PAID', {
    currency: 'GBP',
    sellerPaidPence: 29250,
    sellerRegistryId: 'regS',
  });
  x.run(seller, 'DISPUTE', { dealId: x.d, reason: 'Synthetic remittance contested' });
  errors(
    () =>
      x.event('PROVIDER_DISPUTE_RESOLVED', {
        releaseAuthority: 'INDEPENDENT_REFEREE',
        determinationReference: 'REFEREE-1',
      }),
    'DUPLICATE_RESOLUTION'
  );
  x.event('PROVIDER_DISPUTE_RESOLVED', {
    releaseAuthority: 'INDEPENDENT_REFEREE',
    determinationReference: 'referee-2',
  });
  assert.equal(x.D().status, 'SELLER_PAID');
  errors(
    () =>
      x.event('PROVIDER_SELLER_PAID', {
        currency: 'GBP',
        sellerPaidPence: 29250,
        sellerRegistryId: 'regS',
      }),
    'INVALID_STATE'
  );
  x.event('PROVIDER_SETTLED', {
    currency: 'GBP',
    commissionReceivedPence: 1500,
    escrowFeePence: 598,
    remittanceRef: 'remit-2',
  });
  assert.equal(x.D().status, 'SETTLED');
  assert.equal(x.D().settlement.sellerPaidPence, 29250);
  assert.equal(x.D().settlement.commissionReceivedPence, 1500);
  assert.equal(x.D().reservation.status, 'CONSUMED');
  assert.equal(x.D().disputeResolutions.length, 2);
  const held = fx();
  held.evidence();
  held.run(buyer, 'DISPUTE', { dealId: held.d, reason: 'Official delivery not confirmed yet' });
  errors(
    () =>
      held.event('PROVIDER_DISPUTE_RESOLVED', {
        releaseAuthority: 'INDEPENDENT_REFEREE',
        determinationReference: 'independent',
      }),
    'MANUAL_REVIEW_REQUIRED'
  );
  assert.equal(held.D().reservation.status, 'ACTIVE');
});

test('case-only variants do not satisfy independent evidence or reviewers', () => {
  const x = fx();
  x.recheck();
  x.run(buyer, 'SUBMIT_EVIDENCE', { ...x.ev, evidenceRef: 'dup-evidence' });
  x.run(seller, 'SUBMIT_EVIDENCE', { ...x.ev, evidenceRef: 'DUP-EVIDENCE' });
  assert.equal(x.D().status, 'RECONCILIATION_REQUIRED');
  const y = fx();
  y.evidence();
  y.run(checker, 'REVIEW_TRANSFER', { dealId: y.d, reference: 'independent-A' });
  errors(
    () => y.run(second, 'REVIEW_TRANSFER', { dealId: y.d, reference: 'INDEPENDENT-A' }),
    'INDEPENDENT_REVIEW_REQUIRED'
  );
  assert.equal(y.D().reservation.status, 'ACTIVE');
  assert.equal(y.D().status, 'TRANSFER_PENDING');
});

test('scoped staff deal actions expose only authorised operations and funded verification or held support summaries', () => {
  const x = fx();
  const verifyOnly = { role: 'admin', id: 'verify-staff', scopes: ['verify'] };
  const supportOnly = { role: 'admin', id: 'support-staff', scopes: ['support'] };
  assert.equal(x.view(verifyOnly).deals.length, 0);
  assert.equal(x.view(supportOnly).deals.length, 0);
  assert.equal(x.view(checker).deals[0].actions.includes('EXPIRE'), false);
  x.funded();
  const v = x.view(verifyOnly).deals[0];
  assert.equal(v.status, 'FUNDED_PROTECTED');
  assert.equal(v.quote, null);
  assert.equal(v.escrow.status, 'PROTECTED');
  assert.deepEqual(v.actions, ['RECHECK_HOLDING']);
  assert.equal(v.identities, undefined);
  x.run(buyer, 'DISPUTE', { dealId: x.d, reason: 'Synthetic help request' });
  const support = x.view(supportOnly).deals[0];
  assert.equal(support.status, 'DISPUTED');
  assert.equal(support.quote, null);
  assert.equal(support.settlement, null);
  assert.equal(support.identities, undefined);
  assert.deepEqual(support.actions, []);
  x.advance(100 * 24 * 3600e3);
  assert.equal(
    x.view(verifyOnly).organisations.find(o => o.id === seller.orgId).verificationCurrent,
    false
  );
});

test('next relevant inventory command releases expired unused lots atomically, never signed or funded lots', () => {
  const x = fx();
  x.advance(24 * 3600e3);
  // Seller holding is refreshed to permit another synthetic match after expiry.
  x.run(checker, 'VERIFY_HOLDING', {
    orgId: seller.orgId,
    schemeYear: x.sy,
    quantityHalfUnits: 10,
    reference: 'fresh-hold',
  });
  const secondDeal = x.match();
  assert.equal(x.D().status, 'EXPIRED');
  assert.equal(x.D().reservation.status, 'RELEASED');
  assert.equal(x.S().orders[x.so].reservedHalfUnits, 2);
  assert.equal(x.S().deals[secondDeal].reservation.status, 'ACTIVE');
  assert.equal(x.S().audit.filter(a => a.type === 'AUTO_EXPIRE_UNUSED').length, 1);
  const bound = fx();
  bound.signing();
  bound.advance(24 * 3600e3);
  bound.run(checker, 'VERIFY_HOLDING', {
    orgId: seller.orgId,
    schemeYear: bound.sy,
    quantityHalfUnits: 10,
    reference: 'fresh-hold',
  });
  bound.match();
  assert.equal(bound.D().status, 'CONTRACT_SIGNED');
  assert.equal(bound.S().orders[bound.so].reservedHalfUnits, 4);
  const funded = fx();
  funded.funded();
  funded.advance(24 * 3600e3);
  funded.run(checker, 'VERIFY_HOLDING', {
    orgId: seller.orgId,
    schemeYear: funded.sy,
    quantityHalfUnits: 10,
    reference: 'fresh-hold',
  });
  funded.match();
  assert.equal(funded.D().status, 'FUNDED_PROTECTED');
  assert.equal(funded.S().orders[funded.so].reservedHalfUnits, 4);
});

test('later compliance suspension cannot downgrade a funding mismatch or stop an already requested independent refund from reconciling', () => {
  const mismatch = fx();
  mismatch.proposal();
  mismatch.event('PROVIDER_ACCEPTED');
  mismatch.event('PROVIDER_FUNDED', {
    amountPence: 1,
    currency: 'GBP',
    cleared: true,
    protected: true,
    payerRegistryId: 'regB',
  });
  assert.equal(mismatch.D().status, 'RECONCILIATION_REQUIRED');
  mismatch.run(checker, 'VERIFY_ORG', {
    orgId: buyer.orgId,
    approved: false,
    reference: 'compliance-revoked',
  });
  assert.equal(mismatch.D().status, 'RECONCILIATION_REQUIRED');
  errors(
    () =>
      mismatch.event('PROVIDER_DECLINED', {
        confirmedUnfunded: true,
        providerClosed: true,
        releaseAuthority: 'INDEPENDENT_REFEREE',
        closureReference: 'not-allowed',
      }),
    'INVALID_STATE'
  );
  assert.equal(mismatch.D().reservation.status, 'ACTIVE');

  const refund = fx();
  refund.funded();
  refund.run(checker, 'REQUEST_REFUND', {
    dealId: refund.d,
    reason: 'Independent pre-delivery refund review',
  });
  refund.run(checker, 'VERIFY_ORG', {
    orgId: seller.orgId,
    approved: false,
    reference: 'compliance-after-refund',
  });
  assert.equal(refund.D().status, 'REFUND_PENDING');
  refund.event('PROVIDER_REFUNDED', {
    refundedPence: 31348,
    providerChargePence: 0,
    currency: 'GBP',
    payerRegistryId: 'regB',
  });
  assert.equal(refund.D().status, 'REFUNDED');
  assert.equal(refund.D().reservation.status, 'RELEASED');
  assert.equal(refund.D().settlement.commissionReceivedPence, 0);
});
test('an ordinary proposed or accepted escrow cannot release inventory on a bare decline or ambiguous closure', () => {
  for (const accepted of [false, true]) {
    const x = fx();
    x.proposal();
    if (accepted) {
      x.event('PROVIDER_ACCEPTED');
    }
    const initial = JSON.stringify(x.S());
    for (const fields of [
      {},
      {
        confirmedUnfunded: true,
        providerClosed: false,
        releaseAuthority: 'BOTH_PARTIES',
        closureReference: 'closure-pending',
      },
      {
        confirmedUnfunded: false,
        providerClosed: true,
        releaseAuthority: 'BOTH_PARTIES',
        closureReference: 'closure-pending',
      },
      {
        confirmedUnfunded: true,
        providerClosed: true,
        releaseAuthority: 'NONE',
        closureReference: 'closure-pending',
      },
    ]) {
      errors(() => x.event('PROVIDER_DECLINED', fields), 'MANUAL_REVIEW_REQUIRED');
      assert.equal(JSON.stringify(x.S()), initial);
      assert.equal(x.D().reservation.status, 'ACTIVE');
    }
    x.event('PROVIDER_DECLINED', {
      confirmedUnfunded: true,
      providerClosed: true,
      releaseAuthority: 'BOTH_PARTIES',
      closureReference: 'closure-confirmed',
    });
    assert.equal(x.D().status, 'PROVIDER_DECLINED');
    assert.equal(x.D().reservation.status, 'RELEASED');
    assert.equal(x.D().escrow.closureReference, 'closure-confirmed');
    assert.equal(x.D().settlement.commissionReceivedPence, 0);
    // A second independent proposal must carry new closure evidence.
    const id = x.match(),
      fields = { dealId: id, termsVersion: 1 };
    for (const a of [buyer, seller]) {
      x.run(a, 'ACCEPT_TERMS', fields);
    }
    for (const a of [buyer, seller]) {
      x.run(a, 'CONSENT_INTRO', fields);
    }
    for (const a of [bs, ss]) {
      x.run(a, 'SIGN_CONTRACT', { ...fields, contractHash: x.S().deals[id].contract.documentHash });
    }
    for (const a of [bs, ss]) {
      x.run(a, 'ACCEPT_QUOTE', fields);
    }
    x.run(checker, 'OPEN_ESCROW', fields);
    const closure = {
      dealId: id,
      providerRef: x.S().deals[id].escrow.reference,
      mode: 'sandbox',
      idempotencyKey: 'another-closure',
      confirmedUnfunded: true,
      providerClosed: true,
      releaseAuthority: 'BOTH_PARTIES',
    };
    errors(
      () =>
        x.run(provider, 'PROVIDER_DECLINED', { ...closure, closureReference: 'CLOSURE-CONFIRMED' }),
      'DUPLICATE_RESOLUTION'
    );
    assert.equal(x.S().deals[id].reservation.status, 'ACTIVE');
  }
});

test('disputed proposal remains reserved until provider independently confirms closed and unfunded', () => {
  const x = fx();
  x.proposal();
  x.run(buyer, 'DISPUTE', { dealId: x.d, reason: 'Proposal disputed before funding' });
  errors(() => x.event('PROVIDER_DECLINED'), 'MANUAL_REVIEW_REQUIRED');
  assert.equal(x.D().reservation.status, 'ACTIVE');
  x.event('PROVIDER_DECLINED', {
    confirmedUnfunded: true,
    providerClosed: true,
    releaseAuthority: 'BOTH_PARTIES',
    closureReference: 'sandbox-closure',
  });
  assert.equal(x.D().status, 'PROVIDER_DECLINED');
  assert.equal(x.D().reservation.status, 'RELEASED');
  assert.equal(x.D().settlement.commissionReceivedPence, 0);
});

test('trusted funding mismatch summary exposes only comparable GBP amount to scoped parties and never protects funds', () => {
  for (const [fields, reason, recorded] of [
    [{ amountPence: 30000 }, 'AMOUNT_MISMATCH', 30000],
    [{ currency: 'EUR', amountPence: 25000 }, 'CURRENCY_MISMATCH', null],
    [
      { payerRegistryId: 'synthetic-unrelated-private-id', amountPence: 25000 },
      'PAYER_MISMATCH',
      null,
    ],
    [{ cleared: false }, 'NOT_PROTECTED', 31348],
  ]) {
    const fixture = fx();
    fixture.proposal();
    fixture.event('PROVIDER_ACCEPTED');
    fixture.event('PROVIDER_FUNDED', {
      amountPence: 31348,
      currency: 'GBP',
      payerRegistryId: 'regB',
      cleared: true,
      protected: true,
      ...fields,
    });
    assert.equal(fixture.D().status, 'RECONCILIATION_REQUIRED');
    assert.equal(fixture.D().escrow.status, 'ACCEPTED');
    assert.equal(fixture.D().escrow.protectedAt, undefined);
    const observation = fixture.D().fundingObservation;
    assert.deepEqual(observation, {
      expectedPence: 31348,
      recordedPence: recorded,
      differencePence: recorded === null ? null : 31348 - recorded,
      currency: 'GBP',
      reason,
      at: new Date(START).toISOString(),
    });
    assert.equal(
      JSON.stringify(fixture.view(buyer).deals[0].fundingObservation),
      JSON.stringify(observation)
    );
    assert.equal(
      JSON.stringify(fixture.view(seller).deals[0].fundingObservation),
      JSON.stringify(observation)
    );
    assert.equal(
      JSON.stringify(fixture.view(checker).deals[0].fundingObservation),
      JSON.stringify(observation)
    );
    const match = fixture.view({ role: 'admin', id: 'match-only', scopes: ['match'] });
    assert.equal(match.deals[0].fundingObservation, undefined);
    assert.equal(
      fixture.view({ role: 'member', id: 'outsider', orgId: 'unknown' }).deals.length,
      0
    );
    assert.equal(
      fixture.view({ role: 'admin', id: 'finance-only', scopes: ['finance'] })
        .financeTransactions[0].fundingObservation.reason,
      reason
    );
    assert.ok(!JSON.stringify(observation).includes('synthetic-unrelated-private-id'));
    fixture.run(checker, 'VERIFY_ORG', {
      orgId: buyer.orgId,
      approved: false,
      reference: 'suspended',
    });
    assert.equal(fixture.view(buyer).deals[0].fundingObservation, undefined);
  }
  const exact = fx();
  exact.funded();
  assert.equal(exact.D().fundingObservation, undefined);
});

function serviceFixture(fixture) {
  return {
    domain: fixture.S(),
    extras: {
      memberships: [],
      profiles: [],
      cases: [],
      preferences: [],
      invites: [],
      saved: [],
      audit: [],
      requests: [],
    },
  };
}
const sandboxRecord = text => JSON.parse(text.split('\n\n')[1]);
test('final synthetic refund record is withheld until exact provider confirmation and scoped to the involved organisations', () => {
  const { projected, exportDocument } = require('../../services/exchange/service');
  const fixture = fx();
  fixture.funded();
  const docId = `refund-${fixture.d}`;
  const viewer = () => projected(serviceFixture(fixture), buyer, START);
  const document = actor => exportDocument(serviceFixture(fixture), actor, docId, START);
  const unavailable = () =>
    assert.throws(
      () => document(buyer),
      error => error.code === 'NOT_FOUND'
    );
  assert.ok(!viewer().documents.some(doc => doc.kind === 'refund'));
  unavailable();
  fixture.run(checker, 'REQUEST_REFUND', {
    dealId: fixture.d,
    reason: 'Independent cancellation review',
  });
  assert.ok(!viewer().documents.some(doc => doc.kind === 'refund'));
  unavailable();
  fixture.event('PROVIDER_REFUNDED', {
    currency: 'GBP',
    refundedPence: 30750,
    providerChargePence: 598,
    payerRegistryId: 'regB',
  });
  const docs = viewer().documents;
  assert.equal(docs.find(doc => doc.kind === 'refund').id, docId);
  assert.ok(!docs.some(doc => doc.kind === 'feeStatement'));
  const body = sandboxRecord(document(buyer));
  assert.equal(body.refundedPence, 30750);
  assert.equal(body.providerChargePence, 598);
  assert.equal(body.marketplaceSuccessFeePence, 0);
  assert.equal(body.status, 'REFUNDED');
  assert.equal(body.scope, 'SYNTHETIC_PROVIDER_RECORD_ONLY');
  assert.deepEqual(sandboxRecord(document(seller)), body);
  for (const actor of [
    { role: 'member', id: 'outsider', orgId: 'unknown' },
    { role: 'admin', id: 'match-only', scopes: ['match'] },
  ]) {
    assert.throws(
      () => document(actor),
      error => error.code === 'NOT_FOUND'
    );
  }
  const malformed = fx();
  malformed.funded();
  malformed.run(checker, 'REQUEST_REFUND', { dealId: malformed.d, reason: 'Review' });
  malformed.event('PROVIDER_REFUNDED', {
    currency: 'GBP',
    refundedPence: 1,
    providerChargePence: 598,
    payerRegistryId: 'regB',
  });
  assert.equal(malformed.D().status, 'RECONCILIATION_REQUIRED');
  assert.ok(
    !projected(serviceFixture(malformed), buyer, START).documents.some(doc => doc.kind === 'refund')
  );
});
test('synthetic success-fee statement is separate, per-party and available only after exact reconciled settlement', () => {
  const { projected, exportDocument } = require('../../services/exchange/service');
  const fixture = fx();
  fixture.confirm();
  fixture.event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
  fixture.event('PROVIDER_SELLER_PAID', {
    currency: 'GBP',
    sellerPaidPence: 29250,
    sellerRegistryId: 'regS',
  });
  const id = `fee-statement-${fixture.d}`;
  const fetch = actor => exportDocument(serviceFixture(fixture), actor, id, START);
  assert.ok(
    !projected(serviceFixture(fixture), seller, START).documents.some(
      doc => doc.kind === 'feeStatement'
    )
  );
  assert.throws(
    () => fetch(seller),
    error => error.code === 'NOT_FOUND'
  );
  fixture.event('PROVIDER_SETTLED', {
    currency: 'GBP',
    commissionReceivedPence: 1500,
    escrowFeePence: 598,
    remittanceRef: 'statement-ref',
  });
  for (const [actor, side] of [
    [buyer, 'buyer'],
    [seller, 'seller'],
  ]) {
    const statement = sandboxRecord(fetch(actor));
    assert.equal(statement.party, side);
    assert.equal(statement.marketplaceSuccessFeePence, 750);
    assert.equal(statement.scope, 'SYNTHETIC_FEE_STATEMENT_ONLY_NOT_A_TAX_INVOICE');
    assert.equal(statement.totalCommissionPence, undefined);
  }
  assert.equal(sandboxRecord(fetch(checker)).totalCommissionPence, 1500);
  assert.throws(
    () => fetch({ role: 'member', id: 'outsider', orgId: 'unrelated' }),
    error => error.code === 'NOT_FOUND'
  );
  assert.throws(
    () => fetch({ role: 'admin', id: 'matcher', scopes: ['match'] }),
    error => error.code === 'NOT_FOUND'
  );
});
