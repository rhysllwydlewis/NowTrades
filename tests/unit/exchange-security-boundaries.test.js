'use strict';

// Independent, local-only regression checks. No external accounts, registry or funds.
const assert = require('node:assert/strict');
const suite = globalThis.describe || require('node:test').describe;
const testCase = globalThis.it || require('node:test').it;
const { createState, applyCommand, projectState } = require('../../lib/exchange-domain');

const NOW = '2026-12-20T12:00:00.000Z';
const year = '2026/27';
const actor = (id, orgId) => ({ id, orgId, role: 'member' });
const seller = actor('author-s', 'party-s');
const buyer = actor('author-b', 'party-b');
const third = actor('author-c', 'party-c');
const officer = {
  id: 'case-officer',
  role: 'admin',
  scopes: ['verify', 'match', 'review', 'escrow'],
};
const legalS = 'SYNTHETIC TEST PEBBLE LTD';
const legalB = 'SYNTHETIC TEST TILE LTD';

function fixture() {
  let state = createState();
  function act(a, type, fields = {}) {
    const x = applyCommand(state, a, { type, ...fields }, { now: NOW });
    state = x.state;
    return x.result;
  }
  const data = {};
  for (const [a, legalName, registryId] of [
    [seller, legalS, 'REG-FIX-S'],
    [buyer, legalB, 'REG-FIX-B'],
    [third, 'SYNTHETIC TEST THIRD LTD', 'REG-FIX-C'],
  ]) {
    act(a, 'APPLY_ORG', { eligibility: 'participant', registryId, legalName });
    act(officer, 'VERIFY_ORG', { orgId: a.orgId, approved: true, reference: 'fixture-verify' });
  }
  act(officer, 'VERIFY_HOLDING', {
    orgId: seller.orgId,
    schemeYear: year,
    quantityHalfUnits: 4,
    reference: 'fixture-hold',
  });
  function request(who, side) {
    return act(who, 'CREATE_ORDER', {
      side,
      schemeYear: year,
      quantityHalfUnits: 4,
      unitPricePence: 30000,
    }).id;
  }
  data.sellOrderId = request(seller, 'sell');
  data.buyOrderId = request(buyer, 'buy');
  const match = { ...data, quantityHalfUnits: 4, unitPricePence: 30000, escrowFeePence: 598 };
  const dealId = act(officer, 'MATCH', match).id;
  return { act, state: () => state, dealId, match };
}

suite('Exchange trust boundaries (synthetic organisations only)', () => {
  testCase(
    'never presents a counterparty identity or a different organisation’s order to an uninvolved member',
    () => {
      const f = fixture();
      const view = a => JSON.stringify(projectState(f.state(), a, { now: NOW }));
      assert.ok(!view(buyer).includes(legalS));
      assert.ok(!view(seller).includes(legalB));
      for (const secret of [
        legalS,
        legalB,
        'REG-FIX-S',
        'REG-FIX-B',
        f.dealId,
        f.match.buyOrderId,
        f.match.sellOrderId,
      ]) {
        assert.ok(!view(third).includes(secret));
      }
      const field = { dealId: f.dealId, termsVersion: 1 };
      f.act(buyer, 'ACCEPT_TERMS', field);
      f.act(seller, 'ACCEPT_TERMS', field);
      f.act(buyer, 'CONSENT_INTRO', field);
      assert.ok(!view(buyer).includes(legalS));
      f.act(seller, 'CONSENT_INTRO', field);
      assert.ok(view(buyer).includes(legalS));
      assert.ok(view(seller).includes(legalB));
      assert.ok(!view(third).includes(legalS));
    }
  );

  testCase('refuses changes by an uninvolved member without changing balances or revision', () => {
    const f = fixture();
    const before = JSON.stringify(f.state());
    assert.throws(() => f.act(third, 'WITHDRAW_ORDER', { orderId: f.match.buyOrderId }));
    assert.throws(() => f.act(third, 'ACCEPT_TERMS', { dealId: f.dealId, termsVersion: 1 }));
    assert.throws(() => f.act(third, 'SUBMIT_EVIDENCE', { dealId: f.dealId }));
    assert.equal(JSON.stringify(f.state()), before);
  });

  testCase(
    'requires another signatory, explicit terms revision and both introduction consents',
    () => {
      const f = fixture();
      const field = { dealId: f.dealId, termsVersion: 1 };
      f.act(buyer, 'COUNTER', { ...field, unitPricePence: 29900 });
      assert.throws(() => f.act(buyer, 'ACCEPT_TERMS', field));
      field.termsVersion = 2;
      for (const a of [buyer, seller]) {
        f.act(a, 'ACCEPT_TERMS', field);
      }
      f.act(buyer, 'CONSENT_INTRO', field);
      assert.throws(() => f.act({ ...seller, canSign: true }, 'SIGN_CONTRACT', field));
      f.act(seller, 'CONSENT_INTRO', field);
      assert.throws(() => f.act({ ...seller, canSign: true }, 'SIGN_CONTRACT', field));
      assert.throws(() => f.act({ ...seller, id: 'separate-member' }, 'SIGN_CONTRACT', field));
    }
  );

  testCase(
    'prevents a second commitment against the same units and late acceptance of an expired quote',
    () => {
      const f = fixture();
      assert.throws(() => f.act(officer, 'MATCH', f.match));
      assert.throws(() =>
        applyCommand(
          f.state(),
          buyer,
          { type: 'ACCEPT_TERMS', dealId: f.dealId, termsVersion: 1 },
          { now: '2026-12-22T12:00:00Z' }
        )
      );
      const d = f.state().deals[f.dealId];
      assert.equal(d.reservation.quantityHalfUnits, 4);
      assert.equal(d.status, 'OFFERED');
    }
  );

  testCase(
    'keeps provider-only actions unavailable to members or staff; refuses incomplete settlement',
    () => {
      const f = fixture();
      const state = JSON.stringify(f.state());
      const fields = { dealId: f.dealId, mode: 'sandbox', idempotencyKey: 'fake-fixture-event' };
      for (const a of [buyer, seller, officer]) {
        assert.throws(() => f.act(a, 'PROVIDER_FUNDED', fields));
        assert.throws(() => f.act(a, 'PROVIDER_SETTLED', fields));
      }
      assert.throws(() =>
        f.act({ role: 'provider', id: 'fixture-provider' }, 'PROVIDER_SETTLED', fields)
      );
      assert.throws(() =>
        f.act(officer, 'REVIEW_TRANSFER', { dealId: f.dealId, reference: 'fixture-review' })
      );
      assert.equal(JSON.stringify(f.state()), state);
    }
  );

  testCase(
    'cannot change the meaning of an existing idempotency key or use an earlier revision',
    () => {
      const f = fixture();
      const c = {
        dealId: f.dealId,
        termsVersion: 1,
        idempotencyKey: 'fixture-key',
        expectedRevision: f.state().revision,
      };
      const first = f.act(buyer, 'ACCEPT_TERMS', c);
      const revision = f.state().revision;
      assert.equal(JSON.stringify(f.act(buyer, 'ACCEPT_TERMS', c)), JSON.stringify(first));
      assert.equal(f.state().revision, revision);
      assert.throws(() => f.act(buyer, 'COUNTER', { ...c, unitPricePence: 30000 }));
      assert.throws(() => f.act(seller, 'ACCEPT_TERMS', { ...c, idempotencyKey: 'new-key' }));
      assert.equal(f.state().revision, revision);
    }
  );
});

suite('Exchange settlement and restricted review', () => {
  function proposed() {
    const f = fixture();
    const terms = { dealId: f.dealId, termsVersion: 1 };
    for (const type of ['ACCEPT_TERMS', 'CONSENT_INTRO']) {
      for (const member of [seller, buyer]) {
        f.act(member, type, terms);
      }
    }
    const contractHash = f.state().deals[f.dealId].contract.documentHash;
    for (const type of ['SIGN_CONTRACT', 'ACCEPT_QUOTE']) {
      for (const member of [seller, buyer]) {
        f.act({ ...member, id: `${member.id}-signatory`, canSign: true }, type, {
          ...terms,
          contractHash,
        });
      }
    }
    f.act(officer, 'OPEN_ESCROW', terms);
    const d = f.state().deals[f.dealId];
    const provider = { role: 'provider', id: 'unit-test-provider' };
    let seq = 0;
    const recorded = (type, fields = {}) =>
      f.act(provider, type, {
        ...fields,
        dealId: d.id,
        mode: 'sandbox',
        providerRef: d.escrow.reference,
        idempotencyKey: `fixture-record-${++seq}`,
      });
    recorded('PROVIDER_ACCEPTED');
    return { f, recorded, d };
  }

  function fullyDelivered() {
    const { f, recorded, d } = proposed();
    recorded('PROVIDER_FUNDED', {
      amountPence: d.quote.buyerTotalPence,
      cleared: true,
      protected: true,
      payerRegistryId: 'REG-FIX-B',
      currency: 'GBP',
    });
    f.act(officer, 'RECHECK_HOLDING', {
      dealId: d.id,
      reference: 'fixture-recheck',
      quantityHalfUnits: 4,
    });
    const evidence = {
      dealId: d.id,
      registryReference: 'FIXTURE-DELIVERED',
      quantityHalfUnits: 4,
      schemeYear: year,
      sellerRegistryId: 'REG-FIX-S',
      buyerRegistryId: 'REG-FIX-B',
    };
    f.act(seller, 'SUBMIT_EVIDENCE', { ...evidence, evidenceRef: 'fixture-seller-evidence' });
    f.act(buyer, 'SUBMIT_EVIDENCE', { ...evidence, evidenceRef: 'fixture-buyer-evidence' });
    for (const id of ['independent-one', 'independent-two']) {
      f.act({ ...officer, id }, 'REVIEW_TRANSFER', { dealId: d.id, reference: id });
    }
    assert.equal(f.state().deals[d.id].status, 'OFFICIAL_TRANSFER_CONFIRMED');
    return { f, recorded, d };
  }

  testCase(
    'a disputed delivered deal requires an independent provider referee record; it cannot be released by a staff approval',
    () => {
      const { f, recorded, d } = fullyDelivered();
      f.act(buyer, 'DISPUTE', { dealId: d.id, reason: 'Synthetic delivery evidence question' });
      const before = JSON.stringify(f.state());
      assert.throws(() =>
        recorded('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' })
      );
      assert.throws(() =>
        f.act(officer, 'PROVIDER_RELEASE_PENDING', {
          dealId: d.id,
          releaseAuthority: 'INDEPENDENT_REFEREE',
        })
      );
      assert.throws(() =>
        f.act(officer, 'REQUEST_REFUND', { dealId: d.id, reason: 'Synthetic review' })
      );
      assert.equal(JSON.stringify(f.state()), before);
      assert.throws(() =>
        recorded('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'INDEPENDENT_REFEREE' })
      );
      assert.equal(JSON.stringify(f.state()), before);
      recorded('PROVIDER_RELEASE_PENDING', {
        releaseAuthority: 'INDEPENDENT_REFEREE',
        determinationReference: 'fixture-independent-determination',
      });
      const result = f.state().deals[d.id];
      assert.equal(
        result.disputeResolutions[0].determinationReference,
        'fixture-independent-determination'
      );
      assert.equal(result.status, 'RELEASE_PENDING');
      assert.equal(result.settlement.commissionReceivedPence, 0);
      assert.equal(result.reservation.status, 'CONSUMED');
      assert.ok(result.resolvedHold);
    }
  );
  testCase(
    'an independent referee cannot override an incomplete transfer, funding mismatch or compliance hold',
    () => {
      for (const kind of ['not-delivered', 'mismatch', 'compliance']) {
        const { f, recorded, d } = kind === 'compliance' ? fullyDelivered() : proposed();
        if (kind !== 'compliance') {
          recorded('PROVIDER_FUNDED', {
            amountPence: d.quote.buyerTotalPence - (kind === 'mismatch' ? 1 : 0),
            cleared: true,
            protected: true,
            payerRegistryId: 'REG-FIX-B',
            currency: 'GBP',
          });
        } else {
          f.act(officer, 'VERIFY_ORG', {
            orgId: seller.orgId,
            approved: false,
            reference: 'synthetic-hold',
          });
        }
        f.act(buyer, 'DISPUTE', { dealId: d.id, reason: 'Synthetic reconciliation question' });
        const state = f.state().deals[d.id];
        assert.equal(
          state.status,
          {
            'not-delivered': 'DISPUTED',
            mismatch: 'RECONCILIATION_REQUIRED',
            compliance: 'COMPLIANCE_HOLD',
          }[kind]
        );
        assert.throws(() =>
          recorded('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'INDEPENDENT_REFEREE' })
        );
        assert.equal(f.state().deals[d.id].status, state.status);
        assert.equal(f.state().deals[d.id].settlement.commissionReceivedPence, 0);
      }
    }
  );

  testCase('does not treat partial funding or a different currency as protected funds', () => {
    for (const [currency, delta] of [
      ['EUR', 0],
      ['GBP', 1],
    ]) {
      const { d, recorded, f } = proposed();
      recorded('PROVIDER_FUNDED', {
        amountPence: d.quote.buyerTotalPence - delta,
        cleared: true,
        protected: true,
        payerRegistryId: 'REG-FIX-B',
        currency,
      });
      const held = f.state().deals[d.id];
      assert.equal(held.status, 'RECONCILIATION_REQUIRED');
      assert.equal(held.settlement.commissionReceivedPence, 0);
      assert.throws(() =>
        f.act(officer, 'RECHECK_HOLDING', {
          dealId: d.id,
          reference: 'fixture-recheck',
          quantityHalfUnits: 4,
        })
      );
    }
  });

  testCase(
    'requires evidence from both counterparties and two distinct, independent reviewers',
    () => {
      const { d, recorded, f } = proposed();
      recorded('PROVIDER_FUNDED', {
        amountPence: d.quote.buyerTotalPence,
        cleared: true,
        protected: true,
        payerRegistryId: 'REG-FIX-B',
        currency: 'GBP',
      });
      f.act(officer, 'RECHECK_HOLDING', {
        dealId: d.id,
        reference: 'fixture-recheck',
        quantityHalfUnits: 4,
      });
      const evidence = {
        dealId: d.id,
        registryReference: 'FIXTURE-BOTH',
        quantityHalfUnits: 4,
        schemeYear: year,
        sellerRegistryId: 'REG-FIX-S',
        buyerRegistryId: 'REG-FIX-B',
      };
      const review = (a, ref) => f.act(a, 'REVIEW_TRANSFER', { dealId: d.id, reference: ref });
      f.act(seller, 'SUBMIT_EVIDENCE', { ...evidence, evidenceRef: 'seller-private-ref' });
      assert.throws(() => review(officer, 'review-ref-a'));
      f.act(buyer, 'SUBMIT_EVIDENCE', { ...evidence, evidenceRef: 'buyer-private-ref' });
      assert.throws(() => review({ ...officer, id: seller.id }, 'review-ref-a'));
      review({ ...officer, id: 'reviewer-one' }, 'review-ref-a');
      assert.throws(() => review({ ...officer, id: 'reviewer-one' }, 'review-ref-b'));
      assert.equal(f.state().deals[d.id].status, 'TRANSFER_PENDING');
      review({ ...officer, id: 'reviewer-two' }, 'review-ref-b');
      assert.equal(f.state().deals[d.id].status, 'OFFICIAL_TRANSFER_CONFIRMED');
      // Registry and payment are still different events.
      assert.equal(f.state().deals[d.id].settlement.commissionReceivedPence, 0);
    }
  );

  testCase(
    'requires affirmative staff grants and removes sensitive trade data on suspension',
    () => {
      const f = fixture();
      const noGrants = { id: 'new-staff', role: 'admin' };
      const restricted = JSON.stringify(projectState(f.state(), noGrants, { now: NOW }));
      for (const value of [legalS, legalB, f.dealId, f.match.sellOrderId]) {
        assert.ok(!restricted.includes(value));
      }
      assert.throws(() =>
        f.act(noGrants, 'VERIFY_ORG', {
          orgId: seller.orgId,
          approved: false,
          reference: 'fixture',
        })
      );
      f.act(officer, 'VERIFY_ORG', {
        orgId: buyer.orgId,
        approved: false,
        reference: 'fixture-suspension',
      });
      const v = projectState(f.state(), buyer, { now: NOW });
      assert.equal(v.orders.length, 0);
      assert.ok(!v.deals.some(d => d.quote || d.identities || d.evidence || d.settlement));
      assert.ok(!JSON.stringify(v).includes(legalS));
    }
  );
});
