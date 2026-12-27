'use strict';
// Isolated browser regression for the staff desk. Real local API, CSRF and
// server-side scopes; fixture identity, MFA and in-memory storage only.
// From repository root: node tests/exchange-admin/browser-smoke.cjs
// Optional EXCHANGE_CHROMIUM_PATH selects an installed Chromium binary.
// Optional EXCHANGE_QA_OUTPUT_DIR (existing directory) saves both screenshots.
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
  { createMemoryStore } = load('./services/exchange/store');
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
        adminUserIds: ['officer-1', 'officer-2', 'fin'],
        adminScopes: { 'officer-1': scopes, 'officer-2': scopes, fin: ['finance'] },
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
      fin = await ctx('fin');
    const cmd = async (p, type, payload) => {
      const s = await (await p.request.get(`${base}/session`)).json();
      const r = await p.request.post(`${base}/commands`, {
        headers: { 'X-CSRF-Token': s.csrfToken },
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
      privacyConsent: true,
    });
    await cmd(m, 'OPEN_CASE', {
      subject: 'Document check needed',
      message: 'Please review our synthetic record.',
    });
    const go = async (p, hash, title) => {
      await p.goto(`${origin}/exchange/admin#${hash}`);
      await p.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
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
    await save(b, 'Send request');
    const member = await (await m.request.get(`${base}/workspace`)).json();
    assert.equal(
      member.organisationReview.requestedEvidence,
      'Upload the current account appointment.'
    );
    assert.equal(member.organisationReview.notes, undefined);
    checks.push('restricted further evidence request');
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
    await save(a, 'Submit draft');
    const rule = a.url().split('#')[1];
    await go(b, rule, 'Scheme rules');
    await b.getByRole('button', { name: 'Review draft' }).click();
    await b.getByLabel('Review notes').fill('Reviewed proposed version; not active.');
    await save(b, 'Record decision');
    assert.equal((await store.read()).extras.gov.rules[0].status, 'reviewed_not_active');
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
    checks.push('staff request and separate review');
    await go(b, 'disputes', 'Disputes and holds');
    await b.locator('tbody tr').first().getByRole('link').first().click();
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
    await go(a, 'audit', 'Audit log');
    await a.getByRole('button', { name: 'Export audit' }).click();
    const download = a.waitForEvent('download');
    await save(a, 'Download CSV');
    assert.match((await download).suggestedFilename(), /audit.*csv/);
    checks.push('audit CSV with restricted export log');
    await go(fin, 'commission', 'Marketplace commission');
    await go(fin, 'verification', 'View not available');
    await go(m, 'overview', 'Restricted access');
    checks.push('customer and finance-only denial');
    await b.setViewportSize({ width: 390, height: 844 });
    for (const [hash, title] of Object.entries(views)) {
      await go(b, hash, title);
      assert.ok(
        await b.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth
        ),
        `mobile overflow ${hash}`
      );
      checks.push(`mobile ${hash}`);
    }
    await b.getByRole('button', { name: 'Open operations menu' }).click();
    await b.getByRole('link', { name: 'Overview', exact: true }).click();
    await b.getByRole('heading', { name: 'Exchange administration' }).waitFor();
    if (process.env.EXCHANGE_QA_OUTPUT_DIR) {
      await b.screenshot({
        path: path.join(process.env.EXCHANGE_QA_OUTPUT_DIR, 'exchange-admin-mobile.png'),
      });
    }
    checks.push('mobile menu');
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
