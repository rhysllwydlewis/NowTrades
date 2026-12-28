'use strict';
// Isolated browser regression for the staff desk. Real local API, CSRF and
// server-side scopes; fixture identity, MFA and in-memory storage only.
// From repository root: node tests/exchange-admin/browser-smoke.cjs
// Optional EXCHANGE_CHROMIUM_PATH selects an installed Chromium binary.
// Optional EXCHANGE_QA_OUTPUT_DIR (existing directory) saves all 14 desktop
// design states plus the mobile and desktop overview.
process.env.NODE_ENV = 'test';
const path = require('path'),
  { createRequire } = require('module'),
  { randomUUID } = require('crypto'),
  repo = path.resolve(__dirname, '../..'),
  load = createRequire(path.join(repo, 'package.json'));
const express = load('express'),
  cookieParser = load('cookie-parser'),
  { chromium } = load('playwright'),
  assert = require('assert/strict');
const { createExchangeRouter } = load('./routes/exchange'),
  { createMemoryStore } = load('./services/exchange/store'),
  { applyCommand } = load('./lib/exchange-domain');
(async () => {
  const store = createMemoryStore(),
    app = express(),
    scopes = [
      'verify',
      'match',
      'review',
      'escrow',
      'support',
      'audit',
      'rules',
      'access',
      'finance',
    ];
  let server, browser;
  try {
    app.use(cookieParser());
    app.use(
      '/api/exchange/v1',
      createExchangeRouter({
        getMode: () => 'sandbox',
        store,
        now: () => '2026-12-27T20:00:00.000Z',
        memberUserIds: ['applicant'],
        adminUserIds: ['officer-1', 'officer-2', 'fin', 'verifier', 'supporter'],
        adminScopes: {
          'officer-1': scopes,
          'officer-2': scopes,
          fin: ['finance'],
          verifier: ['verify'],
          supporter: ['support'],
        },
        authenticate: (req, res, next) => {
          const id = req.get('x-test-person');
          if (!id) {
            return res.sendStatus(401);
          }
          req.user = {
            id,
            email: `${id}@test.invalid`,
            role: id === 'applicant' ? 'customer' : 'admin',
          };
          req.exchangeMfa = true;
          next();
        },
      })
    );
    app.get('/exchange/admin', (req, res) => res.sendFile(`${repo}/public/exchange-admin.html`));
    app.use(express.static(`${repo}/public`));
    server = await new Promise(r => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    const origin = `http://127.0.0.1:${server.address().port}`,
      base = `${origin}/api/exchange/v1`;
    browser = await chromium.launch({
      executablePath: process.env.EXCHANGE_CHROMIUM_PATH || undefined,
      args: [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--renderer-process-limit=3',
      ],
    });
    const errors = [];
    const checks = [];
    const ctx = async id => {
      const c = await browser.newContext({
          viewport: { width: 1440, height: 975 },
          locale: 'en-GB',
          extraHTTPHeaders: { 'x-test-person': id },
        }),
        page = await c.newPage();
      page.on('pageerror', e => errors.push(e.message));
      page.setDefaultTimeout(8000);
      return page;
    };
    const a = await ctx('officer-1'),
      b = await ctx('officer-2'),
      m = await ctx('applicant'),
      fin = await ctx('fin'),
      verifier = await ctx('verifier'),
      supporter = await ctx('supporter');
    const cmd = async (p, type, payload) => {
      const s = await (await p.request.get(`${base}/session`)).json();
      const r = await p.request.post(`${base}/commands`, {
        headers: { 'X-CSRF-Token': s.csrfToken, 'X-Exchange-Actor': s.actor.id },
        data: { type, payload, requestId: randomUUID() },
      });
      if (!r.ok()) {
        throw Error(`${type} ${JSON.stringify(await r.json())}`);
      }
      return (await r.json()).result;
    };
    const o = await cmd(m, 'APPLY_ORG', {
      legalName: 'Fixture Heating Ltd',
      registryId: 'SIM-UK-001',
      eligibility: 'participant',
      companyNumber: 'SIM-001',
      country: 'United Kingdom',
      representative: 'Fixture Representative',
      jobTitle: 'Operations',
      contactEmail: 'applicant@test.invalid',
      evidenceRef: 'SIM-APPLICATION',
      privacyConsent: true,
    });
    await cmd(m, 'OPEN_CASE', {
      subject: 'Document check needed',
      message: 'Please review our synthetic record.',
    });
    const go = async (p, hash, title) => {
      await p.goto(`${origin}/exchange/admin#${hash}`);
      await p.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
      assert.ok(
        await p.evaluate(() =>
          [...globalThis.document.getElementById('main').childNodes].every(
            child =>
              child.nodeType !== 3 ||
              !['null', 'undefined', 'false'].includes(child.textContent.trim())
          )
        ),
        'No literal placeholder values may be rendered in admin pages'
      );
    };
    const save = async (p, label) => {
      const [res] = await Promise.all([
        p.waitForResponse(r => r.url().endsWith('/commands')),
        p.getByRole('dialog').getByRole('button', { name: label, exact: true }).click(),
      ]);
      if (!res.ok()) {
        throw Error(JSON.stringify(await res.json()));
      }
    };
    const capture = async (page, number) => {
      if (!process.env.EXCHANGE_QA_OUTPUT_DIR) {
        return;
      }
      await page.evaluate(() => globalThis.document.fonts.ready);
      // Capture the settled page; don't mask or remove real toasts in the DOM.
      await page.locator('#notices .notice').waitFor({ state: 'hidden', timeout: 6000 });
      await page.screenshot({
        path: path.join(process.env.EXCHANGE_QA_OUTPUT_DIR, `${number}.png`),
      });
    };
    await go(a, 'overview', 'Exchange administration');
    if (process.env.EXCHANGE_QA_OUTPUT_DIR) {
      await a.screenshot({
        path: path.join(process.env.EXCHANGE_QA_OUTPUT_DIR, 'exchange-admin-desktop.png'),
      });
    }
    assert.equal(
      await a.getByRole('button', { name: 'AD, staff session details' }).innerText(),
      'AD'
    );
    checks.push('desktop overview and accessible account name');
    const views = {
      verification: 'Verification queue',
      deals: 'Deal review queue',
      disputes: 'Disputes and holds',
      reconciliation: 'Payment reconciliation',
      commission: 'Marketplace commission',
      rules: 'Scheme rules',
      audit: 'Audit log',
      access: 'Administrative access',
    };
    for (const [hash, title] of Object.entries(views)) {
      await go(a, hash, title);
      assert.ok(
        await a.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth
        )
      );
      checks.push(`desktop ${hash}`);
    }
    await go(a, 'verification', 'Verification queue');
    await a.getByRole('link', { name: 'Open', exact: true }).click();
    await a.getByLabel('Reviewer notes').fill('Proof checked in independent test.');
    await a.getByLabel('Independent evidence reference').fill('SIM-REVIEW-A');
    await a.getByLabel('Verified company legal identity.').check();
    await a.getByLabel('Verified CHMM eligibility.').check();
    await a.getByLabel('Confirmed authority and evidence.').check();
    await capture(a, 45);
    if (process.env.EXCHANGE_QA_OUTPUT_DIR) {
      await a.getByRole('button', { name: 'Request further evidence' }).click();
      await a.getByLabel('Evidence required').fill('Confirm official registry eligibility.');
      await a.getByLabel('Response deadline').fill('2027-01-10');
      await a.getByText('Selected: 10 Jan 2027', { exact: true }).waitFor();
      await a.getByRole('heading', { name: 'Request further evidence' }).click();
      await capture(a, 46);
      await a.getByRole('button', { name: 'Close dialog' }).click();
    }
    const [sub] = await Promise.all([
      a.waitForResponse(r => r.url().endsWith('/commands')),
      a.getByRole('button', { name: 'Submit for approval', exact: true }).click(),
    ]);
    assert.equal(sub.status(), 200);
    await a.getByText('A different officer must confirm this review.').waitFor();
    checks.push('submit documented first review');
    await go(b, `verification/${o.id}`, `Verification case VER-${o.id.slice(4, 12).toUpperCase()}`);
    await b.getByRole('button', { name: 'Review for approval' }).click();
    await b.getByLabel('Independent confirmation reference').fill('SIM-REVIEW-B');
    await b.getByLabel('I independently verified the evidence.').check();
    await save(b, 'Approve organisation');
    await b.getByRole('button', { name: 'Record credit holding' }).waitFor();
    checks.push('independent second review');
    await b.getByRole('button', { name: 'Request further evidence' }).click();
    await b.getByLabel('Evidence required').fill('Upload the current account appointment.');
    await b.getByLabel('Response deadline').fill('2027-01-10');
    await b.getByText('Selected: 10 Jan 2027', { exact: true }).waitFor();
    await save(b, 'Send request');
    const member = await (await m.request.get(`${base}/workspace`)).json();
    assert.equal(
      member.organisationReview.requestedEvidence,
      'Upload the current account appointment.'
    );
    assert.equal(member.organisationReview.notes, undefined);
    checks.push('restricted further evidence request');
    await store.change(input => {
      const old = { id: 'expired-owner', orgId: 'org-expired', role: 'member' },
        oldTime = '2026-09-01T12:00:00Z';
      let domain = applyCommand(
        input.domain,
        old,
        {
          type: 'APPLY_ORG',
          legalName: 'Expired Fixture',
          registryId: 'SIM-EXPIRED',
          eligibility: 'participant',
        },
        { now: oldTime }
      ).state;
      domain = applyCommand(
        domain,
        { id: 'fixture-verifier', role: 'admin', scopes },
        {
          type: 'VERIFY_ORG',
          orgId: old.orgId,
          approved: true,
          reference: 'SIM-OLD-REVIEW',
        },
        { now: oldTime }
      ).state;
      return { data: { ...input, domain }, result: { id: old.orgId } };
    });
    await go(a, 'verification/org-expired', 'Verification case org-expired');
    await a.getByText('Verification has expired.', { exact: false }).waitFor();
    await a.getByRole('button', { name: 'Submit for approval' }).waitFor();
    assert.equal(await a.getByRole('button', { name: 'Record credit holding' }).count(), 0);
    checks.push('expired verification exposes renewal rather than approved holding controls');
    if (process.env.EXCHANGE_QA_OUTPUT_DIR) {
      await store.change(input => {
        let domain = input.domain;
        for (const [label, approved] of [
          ['Review', false],
          ['Verified', true],
        ]) {
          const id = randomUUID(),
            member = { role: 'member', id: `fixture-${id}`, orgId: `org-${id}` };
          domain = applyCommand(
            domain,
            member,
            {
              type: 'APPLY_ORG',
              legalName: `${label} Fixture Heating Ltd`,
              registryId: `SIM-${id}`,
              eligibility: 'participant',
            },
            { now: '2026-12-27T20:00:00Z' }
          ).state;
          if (approved) {
            domain = applyCommand(
              domain,
              { id: 'fixture-verifier', role: 'admin', scopes },
              {
                type: 'VERIFY_ORG',
                orgId: member.orgId,
                approved: true,
                reference: 'SIM-SUPPORTING-REVIEW',
              },
              { now: '2026-12-27T20:00:00Z' }
            ).state;
          }
        }
        return { data: { ...input, domain }, result: { status: 'seeded' } };
      });
      await go(a, 'verification', 'Verification queue');
      await capture(a, 44);
    }
    await go(a, 'rules', 'Scheme rules');
    await a.getByRole('button', { name: 'New rule draft' }).click();
    await a.getByLabel('Rule version', { exact: true }).fill('QA-2027');
    await a.getByLabel('Scheme year', { exact: true }).fill('2027/28');
    await a
      .getByLabel('Official source URL')
      .fill('https://www.gov.uk/government/collections/clean-heat-market-mechanism');
    await a.getByLabel('Change summary').fill('Synthetic inactive proposal.');
    await save(a, 'Save draft');
    await a.getByRole('button', { name: 'Submit revision for review' }).click();
    await capture(a, 54);
    await save(a, 'Submit draft');
    const rule = a.url().split('#')[1];
    await go(b, rule, 'Scheme rules');
    await b.getByRole('button', { name: 'Review draft' }).click();
    await b.getByLabel('Review notes').fill('Reviewed proposed version; not active.');
    await save(b, 'Record decision');
    assert.equal((await store.read()).extras.gov.rules[0].status, 'reviewed_not_active');
    await go(b, 'rules', 'Scheme rules');
    await b.getByRole('heading', { name: 'Current rule detail' }).waitFor();
    await capture(b, 53);
    checks.push('rule author, independent approval, remains inactive');
    await go(a, 'access', 'Administrative access');
    await a.getByRole('button', { name: 'Request staff access' }).click();
    await a.getByLabel('Staff account ID').fill('new-officer');
    await a.getByLabel('Business justification').fill('Independent fixture.');
    await save(a, 'Submit request');
    await go(b, 'access', 'Administrative access');
    await b.getByRole('button', { name: 'Review', exact: true }).click();
    await b.getByLabel('Review notes').fill('Verified; no privileges granted.');
    await save(b, 'Record decision');
    assert.equal((await store.read()).extras.gov.accessRequests[0].status, 'reviewed_not_granted');
    await b.getByText('Reviewed · not granted', { exact: true }).waitFor();
    await capture(b, 56);
    checks.push('staff request and separate review');
    await go(b, 'disputes', 'Disputes and holds');
    await b.locator('tbody tr').first().getByRole('link').first().click();
    await b.getByRole('button', { name: 'Assign to me' }).waitFor();
    const supportCaseHash = b.url().split('#')[1],
      supportCaseTitle = await b.getByRole('heading', { level: 1 }).innerText();
    await b.getByRole('button', { name: 'Assign to me' }).click();
    await save(b, 'Assign case');
    await b.getByRole('button', { name: 'Record external referral' }).click();
    await b.getByLabel('Provider / referee reference').fill('TEST-REF');
    await b.getByLabel('Referral notes').fill('Recorded only, no external contact.');
    await save(b, 'Record referral');
    await b.getByRole('button', { name: 'Record resolution' }).click();
    await b.getByLabel('Resolution and independent authority').fill('Case resolved in fixture.');
    await save(b, 'Record resolution');
    checks.push('case assignment, referral record and resolution');
    // Build valid, synthetic prerequisite states with the same domain engine;
    // every operation under test below is submitted through the real browser/API.
    const seedDeal = async stage => {
      const stageTime = stage === 'expired' ? '2026-12-26T18:00:00Z' : '2026-12-27T20:00:00Z',
        unique = randomUUID().slice(0, 8),
        buyer = { id: `origin-b-${unique}`, orgId: `org-b-${unique}`, role: 'member' },
        seller = { id: `origin-s-${unique}`, orgId: `org-s-${unique}`, role: 'member' },
        actor = { id: 'fixture-reviewer', role: 'admin', scopes },
        provider = { id: 'fixture-provider', role: 'provider' };
      const { result } = await store.change(input => {
        let domain = input.domain;
        const invoke = (identity, type, fields) => {
          const out = applyCommand(domain, identity, { type, ...fields }, { now: stageTime });
          domain = out.state;
          return out.result;
        };
        for (const [member, eligibility, registryId] of [
          [buyer, 'participant', `BUY-${unique}`],
          [seller, 'certificateHolder', `SELL-${unique}`],
        ]) {
          invoke(member, 'APPLY_ORG', { legalName: member.orgId, eligibility, registryId });
          invoke(actor, 'VERIFY_ORG', {
            orgId: member.orgId,
            approved: true,
            reference: 'SIM-VERIFIED',
          });
        }
        const schemeYear = '2026/27';
        invoke(actor, 'VERIFY_HOLDING', {
          orgId: seller.orgId,
          schemeYear,
          quantityHalfUnits: 20,
          reference: 'SIM-BALANCE',
        });
        const order = { schemeYear, quantityHalfUnits: 20, unitPricePence: 30000 };
        const buyOrderId = invoke(buyer, 'CREATE_ORDER', { ...order, side: 'buy' }).id;
        const sellOrderId = invoke(seller, 'CREATE_ORDER', { ...order, side: 'sell' }).id;
        if (stage === 'unmatched') {
          return { data: { ...input, domain }, result: { buyOrderId, sellOrderId } };
        }
        const dealId = invoke(actor, 'MATCH', {
          buyOrderId,
          sellOrderId,
          quantityHalfUnits: 2,
          unitPricePence: 30000,
          escrowFeePence: 598,
        }).id;
        if (['offered', 'expired'].includes(stage)) {
          return { data: { ...input, domain }, result: { dealId } };
        }
        const version = { dealId, termsVersion: 1 },
          signers = [
            { ...buyer, id: `sign-b-${unique}`, canSign: true },
            { ...seller, id: `sign-s-${unique}`, canSign: true },
          ];
        for (const member of [buyer, seller]) {
          invoke(member, 'ACCEPT_TERMS', version);
        }
        for (const member of [buyer, seller]) {
          invoke(member, 'CONSENT_INTRO', version);
        }
        for (const signer of signers) {
          invoke(signer, 'SIGN_CONTRACT', {
            ...version,
            contractHash: domain.deals[dealId].contract.documentHash,
          });
        }
        if (stage === 'contract') {
          return { data: { ...input, domain }, result: { dealId } };
        }
        for (const signer of signers) {
          invoke(signer, 'ACCEPT_QUOTE', version);
        }
        invoke(actor, 'OPEN_ESCROW', version);
        const event = (type, fields = {}) =>
          invoke(provider, type, {
            mode: 'sandbox',
            idempotencyKey: randomUUID(),
            dealId,
            providerRef: domain.deals[dealId].escrow.reference,
            ...fields,
          });
        event('PROVIDER_ACCEPTED');
        event('PROVIDER_FUNDED', {
          amountPence: 31348,
          currency: 'GBP',
          cleared: true,
          protected: true,
          payerRegistryId: `BUY-${unique}`,
        });
        if (stage === 'funded') {
          return { data: { ...input, domain }, result: { dealId } };
        }
        invoke(actor, 'RECHECK_HOLDING', {
          dealId,
          quantityHalfUnits: 20,
          reference: 'SIM-RECHECK',
        });
        const evidence = {
          dealId,
          registryReference: `TRANSFER-${unique}`,
          quantityHalfUnits: 2,
          schemeYear,
          sellerRegistryId: `SELL-${unique}`,
          buyerRegistryId: `BUY-${unique}`,
        };
        invoke(seller, 'SUBMIT_EVIDENCE', { ...evidence, evidenceRef: 'SIM-SELLER' });
        invoke(buyer, 'SUBMIT_EVIDENCE', { ...evidence, evidenceRef: 'SIM-BUYER' });
        if (stage === 'evidence') {
          return { data: { ...input, domain }, result: { dealId } };
        }
        invoke(actor, 'REVIEW_TRANSFER', { dealId, reference: 'SIM-INDEPENDENT-1' });
        invoke({ ...actor, id: 'fixture-reviewer-2' }, 'REVIEW_TRANSFER', {
          dealId,
          reference: 'SIM-INDEPENDENT-2',
        });
        event('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
        event('PROVIDER_SELLER_PAID', {
          sellerPaidPence: 29250,
          currency: 'GBP',
          sellerRegistryId: `SELL-${unique}`,
        });
        event('PROVIDER_SETTLED', {
          commissionReceivedPence: 1500,
          escrowFeePence: 598,
          currency: 'GBP',
          remittanceRef: `SIM-REMIT-${unique}`,
        });
        return { data: { ...input, domain }, result: { dealId } };
      });
      return result;
    };
    const unmatched = await seedDeal('unmatched');
    await go(a, 'deals', 'Deal review queue');
    await a.getByRole('button', { name: 'Match requests', exact: true }).click();
    assert.match(
      await a
        .locator('select[name="buy"] option')
        .filter({ hasText: 'Max £300.00/credit' })
        .first()
        .innerText(),
      /Min lot 0\.5 credits/
    );
    assert.match(
      await a
        .locator('select[name="sell"] option')
        .filter({ hasText: 'Min £300.00/credit' })
        .first()
        .innerText(),
      /Min lot 0\.5 credits/
    );
    await a.getByLabel('Buy request', { exact: true }).selectOption(unmatched.buyOrderId);
    await a.getByLabel('Selling offer', { exact: true }).selectOption(unmatched.sellOrderId);
    await a.getByLabel('Credit quantity', { exact: true }).fill('1');
    await a.getByLabel('Price per full credit (£)', { exact: true }).fill('300');
    await a.getByLabel('Quoted external escrow fee (£)', { exact: true }).fill('5.98');
    await save(a, 'Create private match');
    await a.getByRole('heading', { name: 'Official evidence review' }).waitFor();
    await a.getByRole('button', { name: 'Cancel unbound deal', exact: true }).click();
    await a.getByLabel('Reason', { exact: true }).fill('Synthetic cancellation');
    await a.getByLabel('I confirm this administrative action.').check();
    await save(a, 'Cancel unbound deal');
    await a
      .getByRole('button', { name: 'Cancel unbound deal', exact: true })
      .waitFor({ state: 'detached' });
    checks.push('admin creates and safely cancels an unbound deal');
    const expired = await seedDeal('expired');
    await go(a, `deals/${expired.dealId}`, 'Official evidence review');
    await a.getByRole('button', { name: 'Expire reservation' }).click();
    await a.getByLabel('I confirm this administrative action.').check();
    await save(a, 'Expire reservation');
    assert.equal((await store.read()).domain.deals[expired.dealId].status, 'EXPIRED');
    checks.push('admin expires eligible reservation');
    const funded = await seedDeal('funded');
    await go(verifier, `deals/${funded.dealId}`, 'Official evidence review');
    assert.equal(
      await verifier.getByRole('button', { name: 'Request provider refund' }).count(),
      0
    );
    await verifier.getByRole('button', { name: 'Recheck credit balance' }).click();
    await verifier.getByLabel('Verified full-credit equivalent').fill('10');
    await verifier.getByLabel('Official balance reference').fill('SIM-FRESH-BALANCE');
    await save(verifier, 'Record holding');
    assert.equal((await store.read()).domain.deals[funded.dealId].status, 'CREDITS_REVERIFIED');
    checks.push('verify-only role can recheck funded deal without refund authority');
    const refund = await seedDeal('funded');
    await go(a, `deals/${refund.dealId}`, 'Official evidence review');
    await a.getByRole('button', { name: 'Request provider refund' }).click();
    await a.getByLabel('Reason', { exact: true }).fill('Synthetic pre-delivery refund');
    await a.getByLabel('I confirm this administrative action.').check();
    await save(a, 'Request provider refund');
    assert.equal((await store.read()).domain.deals[refund.dealId].status, 'REFUND_PENDING');
    await go(supporter, `disputes/${refund.dealId}`, 'Deal hold');
    await supporter.getByRole('button', { name: 'Open linked case' }).click();
    await supporter.getByLabel('Case notes').fill('Internal fixture note.');
    await save(supporter, 'Open case');
    await supporter.getByText('Internal operations case.', { exact: false }).waitFor();
    assert.equal(
      await supporter.getByRole('button', { name: 'Request evidence', exact: true }).count(),
      0
    );
    checks.push('refund request does not move funds; support-only linked case is internal');
    await store.change(input => {
      const deal = input.domain.deals[refund.dealId];
      const out = applyCommand(
        input.domain,
        { id: 'fixture-provider', role: 'provider' },
        {
          type: 'PROVIDER_REFUNDED',
          mode: 'sandbox',
          idempotencyKey: randomUUID(),
          dealId: deal.id,
          providerRef: deal.escrow.reference,
          currency: 'GBP',
          refundedPence: 30750,
          providerChargePence: 598,
          payerRegistryId: deal.identities.buyer.registryId,
        },
        { now: '2026-12-27T20:00:00Z' }
      );
      return { data: { ...input, domain: out.state }, result: out.result };
    });
    await go(a, 'reconciliation', 'Payment reconciliation');
    const refundRow = a.getByRole('row').filter({
      has: a.getByRole('link', {
        name: `EX-${refund.dealId.slice(5, 13).toUpperCase()}`,
        exact: true,
      }),
    });
    await refundRow.getByText('£307.50', { exact: true }).waitFor();
    await refundRow.getByText('£5.98', { exact: true }).waitFor();
    await refundRow.getByText('Refunded', { exact: true }).waitFor();
    checks.push('reconciliation shows independently confirmed refund and provider charge');
    const contract = await seedDeal('contract');
    for (const [page, reference] of [
      [a, 'SIM-CLOSURE-A'],
      [b, 'SIM-CLOSURE-B'],
    ]) {
      await go(page, `deals/${contract.dealId}`, 'Official evidence review');
      await page.getByRole('button', { name: 'Review unpaid contract closure' }).click();
      await page.getByLabel('Independent authority reference').fill(reference);
      await page.getByLabel('Closure reason').fill('Both parties requested fixture closure.');
      await page
        .getByLabel('I verified that no proposal, payment or delivery has started.')
        .check();
      await save(page, 'Record closure review');
    }
    assert.equal((await store.read()).domain.deals[contract.dealId].status, 'CANCELLED');
    checks.push('two independent staff close unpaid contract without funds');
    const settlement = await seedDeal('settled');
    await go(a, `deals/${settlement.dealId}`, 'Official evidence review');
    await a.getByRole('button', { name: 'Archive settlement' }).click();
    await a.getByLabel('I confirm this administrative action.').check();
    await save(a, 'Archive settlement');
    assert.equal((await store.read()).domain.deals[settlement.dealId].status, 'ARCHIVED');
    checks.push('completed settlement archived without changing payments');
    let galleryDealReference = null;
    if (process.env.EXCHANGE_QA_OUTPUT_DIR) {
      const pendingReview = await seedDeal('evidence');
      galleryDealReference = `EX-${pendingReview.dealId.slice(5, 13).toUpperCase()}`;
      await go(a, `deals/${pendingReview.dealId}`, 'Official evidence review');
      await a.getByText('Both records received', { exact: true }).waitFor();
      await capture(a, 48);
      await a.getByRole('button', { name: 'Place deal on hold' }).click();
      await a.getByLabel('Reason for hold').fill('Synthetic registry reconciliation review.');
      await save(a, 'Place on hold');
      await go(a, `disputes/${pendingReview.dealId}`, 'Deal hold');
      await a.getByRole('button', { name: 'Open linked case' }).click();
      await a.getByLabel('Case notes').fill('Independent evidence review remains on hold.');
      await save(a, 'Open case');
      await a.getByText('Internal operations case.', { exact: false }).waitFor();
      await a.getByText('Earlier deal activity (7)', { exact: true }).waitFor();
      await capture(a, 50);
      await a.getByText('Earlier deal activity (7)', { exact: true }).click();
      await a.getByText('Provisionally accepted', { exact: true }).waitFor();
      await go(a, 'disputes', 'Disputes and holds');
      await capture(a, 49);
      await go(a, 'overview', 'Exchange administration');
      await capture(a, 43);
      await go(a, 'deals', 'Deal review queue');
      await capture(a, 47);
      await go(a, 'reconciliation', 'Payment reconciliation');
      await capture(a, 51);
      await go(a, 'commission', 'Marketplace commission');
      await capture(a, 52);
    }
    await go(a, 'audit', 'Audit log');
    if (galleryDealReference) {
      await a.getByLabel('Search case or deal').fill(galleryDealReference);
      await a.getByRole('cell', { name: galleryDealReference, exact: true }).first().waitFor();
      await capture(a, 55);
      await a.getByLabel('Search case or deal').fill('');
    }
    await a.getByRole('button', { name: 'Export audit' }).click();
    const download = a.waitForEvent('download');
    await save(a, 'Download CSV');
    assert.match((await download).suggestedFilename(), /audit.*csv/);
    checks.push('audit CSV with restricted export log');
    await a.getByRole('button', { name: 'Operations notifications' }).click();
    await a.getByRole('button', { name: 'Mark as read', exact: true }).first().click();
    await save(a, 'Mark as read');
    await a.getByRole('dialog').getByText('Read', { exact: true }).waitFor();
    await a.getByRole('button', { name: 'Close dialog' }).click();
    assert.ok(
      (await store.read()).extras.gov.read.some(receipt => receipt.actorId === 'officer-1')
    );
    checks.push('personal admin notification read state persists');
    await go(a, 'rules', 'Scheme rules');
    await a.getByRole('button', { name: 'New rule draft' }).click();
    await a.getByLabel('Rule version', { exact: true }).fill('DELAYED-RESPONSE');
    await a.getByLabel('Scheme year', { exact: true }).fill('2027/28');
    await a
      .getByLabel('Official source URL')
      .fill('https://www.gov.uk/government/collections/clean-heat-market-mechanism');
    await a.getByLabel('Change summary').fill('Synthetic delayed fixture.');
    let releaseResponse = () => {},
      responseStored = () => {};
    const stored = new Promise(resolve => {
      responseStored = resolve;
    });
    const release = new Promise(resolve => {
      releaseResponse = resolve;
    });
    const delayed = async route => {
      const response = await route.fetch();
      responseStored();
      await release;
      await route.fulfill({ response });
    };
    await a.route('**/api/exchange/v1/commands', delayed);
    await a.getByRole('dialog').getByRole('button', { name: 'Save draft', exact: true }).click();
    await stored;
    await a.evaluate(() => {
      globalThis.location.hash = 'access';
    });
    await a.getByRole('heading', { name: 'Administrative access', level: 1 }).waitFor();
    await a.getByRole('button', { name: 'Request staff access' }).click();
    releaseResponse();
    await a.getByText('Saved.', { exact: true }).waitFor();
    assert.match(a.url(), /#access$/);
    await a.getByRole('dialog').getByRole('heading', { name: 'Request staff access' }).waitFor();
    await a.getByRole('button', { name: 'Close dialog' }).click();
    await a.unroute('**/api/exchange/v1/commands', delayed);
    checks.push('delayed command cannot hijack a newer route or close a newer dialog');
    await go(a, 'rules', 'Scheme rules');
    await a.getByRole('button', { name: 'New rule draft' }).click();
    await a.getByLabel('Rule version', { exact: true }).fill('STALE-ACTOR');
    await a.getByLabel('Scheme year', { exact: true }).fill('2027/28');
    await a
      .getByLabel('Official source URL')
      .fill('https://www.gov.uk/government/collections/clean-heat-market-mechanism');
    await a.getByLabel('Change summary').fill('Must never be submitted under another account.');
    const switchActor = route =>
      route.continue({
        headers: { ...route.request().headers(), 'x-test-person': 'officer-2' },
      });
    await a.route('**/api/exchange/v1/commands', switchActor);
    const [stale] = await Promise.all([
      a.waitForResponse(response => response.url().endsWith('/commands')),
      a.getByRole('dialog').getByRole('button', { name: 'Save draft', exact: true }).click(),
    ]);
    assert.equal(stale.status(), 409);
    assert.equal((await stale.json()).code, 'SESSION_CHANGED');
    await a.getByRole('heading', { name: 'Sign in to Exchange administration' }).waitFor();
    assert.equal(await a.getByRole('dialog').count(), 0);
    assert.equal(await a.getByRole('link', { name: 'Scheme rules', exact: true }).count(), 0);
    assert.ok(!(await store.read()).extras.gov.rules.some(rule => rule.version === 'STALE-ACTOR'));
    await a.unroute('**/api/exchange/v1/commands', switchActor);
    checks.push('switched-account mutation is rejected and sensitive staff view is cleared');
    await go(a, 'verification', 'Verification queue');
    await a.bringToFront();
    await a.route('**/api/exchange/v1/session', switchActor);
    await a.evaluate(() => {
      globalThis.document.dispatchEvent(new globalThis.Event('visibilitychange'));
    });
    await a.getByRole('heading', { name: 'Sign in to Exchange administration' }).waitFor();
    assert.equal(await a.getByText('Fixture Heating Ltd', { exact: true }).count(), 0);
    await a.unroute('**/api/exchange/v1/session', switchActor);
    checks.push('visible-tab session check clears stale verification records');
    await go(fin, 'commission', 'Marketplace commission');
    await go(fin, 'verification', 'View not available');
    await go(m, 'overview', 'Restricted access');
    checks.push('customer and finance-only denial');
    const responsiveHold = await seedDeal('funded');
    await cmd(b, 'DISPUTE', {
      dealId: responsiveHold.dealId,
      reason: 'Responsive synthetic hold.',
    });
    const responsiveViews = [
      ['overview', 'Exchange administration'],
      ...Object.entries(views),
      [`verification/${o.id}`, `Verification case VER-${o.id.slice(4, 12).toUpperCase()}`],
      ['verification/org-expired', 'Verification case org-expired'],
      [`deals/${funded.dealId}`, 'Official evidence review'],
      [`deals/${settlement.dealId}`, 'Official evidence review'],
      [`disputes/${responsiveHold.dealId}`, 'Deal hold'],
      [supportCaseHash, supportCaseTitle],
      [rule, 'Scheme rules'],
    ];
    for (const [hash, title] of responsiveViews) {
      await go(b, hash, title);
      for (const width of [320, 390, 768, 1024, 1440]) {
        await b.setViewportSize({ width, height: width >= 1024 ? 975 : 844 });
        assert.ok(
          await b.evaluate(
            () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth
          ),
          `${width}px overflow ${hash}`
        );
        checks.push(`${width}px ${hash.split('/')[0]} ${title}`);
      }
    }
    await b.setViewportSize({ width: 390, height: 844 });
    await b.getByRole('button', { name: 'Open operations menu' }).click();
    await b.getByRole('link', { name: 'Overview', exact: true }).click();
    await b.getByRole('heading', { name: 'Exchange administration' }).waitFor();
    if (process.env.EXCHANGE_QA_OUTPUT_DIR) {
      await b.screenshot({
        path: path.join(process.env.EXCHANGE_QA_OUTPUT_DIR, 'exchange-admin-mobile.png'),
      });
    }
    checks.push('mobile menu');
    await b.setViewportSize({ width: 320, height: 768 });
    await go(b, 'commission', 'Marketplace commission');
    assert.ok(
      await b.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth
      )
    );
    checks.push('320px financial view does not overflow');
    assert.deepEqual(errors, []);
    console.log(`PASS ${checks.length} checks, no page errors\n${checks.join('\n')}`);
  } finally {
    await browser?.close();
    server?.close();
  }
})().catch(e => {
  console.error(e);
  process.exit(1);
});
