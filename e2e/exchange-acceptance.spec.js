/**
 * Independent sandbox acceptance. Every example gets a new loopback listener,
 * cookie jar and in-memory aggregate. No real users, databases, escrow or credits.
 * Only existing site login and durable storage are replaced. The Exchange router,
 * CSRF, allowlists/MFA gates, projections, operations and DOM are the real modules.
 * The fixture and ephemeral identity cookies are never mounted in application code.
 */
const { test: base, expect } = require('@playwright/test');
const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const publicDir = path.resolve(__dirname, '../public');
const prefix = '/api/exchange/v1';
const fixedNow = '2026-12-27T12:00:00.000Z';
const test = base.extend({
  exchange: async ({ playwright }, use) => {
    const previousEnv = process.env.NODE_ENV;
    const simulatorEnv = [process.env.EXCHANGE_MODE, process.env.EXCHANGE_SIMULATOR];
    process.env.EXCHANGE_MODE = 'sandbox';
    process.env.EXCHANGE_SIMULATOR = 'enabled';
    process.env.NODE_ENV = 'test';
    let server;
    const identities = new Map();
    const contexts = [];
    try {
      const { createExchangeRouter } = require('../routes/exchange');
      const { createMemoryStore } = require('../services/exchange/store');
      const app = express();
      const scopes = [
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
      const staffIds = ['reviewer-a', 'reviewer-b', 'finance'];
      const memberIds = [
        'buyer',
        'seller',
        'third',
        'buyer-signatory',
        'seller-signatory',
        'no-mfa',
        'new-enrollee',
      ];
      const roles = ['anonymous', 'outsider', ...memberIds, ...staffIds];
      const keys = {};
      for (const id of roles.filter(id => id !== 'anonymous')) {
        const key = randomUUID();
        identities.set(key, {
          id,
          email: id + '@qa.invalid',
          role: staffIds.includes(id) ? 'admin' : 'customer',
        });
        keys[id] = key;
      }
      const state = { mode: 'sandbox', now: fixedNow };
      const ephemeralStore = createMemoryStore();
      app.use(cookieParser());
      // Real auth template/JS, explicit isolated HTTP fixture for password and
      // OTP challenge. Real password/TOTP verification and JWT claims are
      // separately exercised by the PostgreSQL-backed full-app integration.
      const challenges = new Map();
      const enrolled = new Set();
      const pendingEnrolment = new Set();
      app.get('/auth', (_req, res) => res.sendFile(path.join(publicDir, 'auth.html')));
      app.get('/api/v1/auth/me', (req, res) =>
        res.json({ user: identities.get(req.cookies.qa_session) || null })
      );
      app.get('/api/v1/csrf-token', (_req, res) => res.json({ csrfToken: 'qa-auth-fixture' }));
      // The real Exchange-specific reset presentation posts to the shared
      // recovery endpoint. No test emails are sent by this UI-only fixture.
      app.post('/api/v1/auth/forgot', express.json(), (_req, res) =>
        res.json({ ok: true, message: 'If this email is registered, reset instructions are sent.' })
      );
      app.post('/api/v1/auth/login', express.json(), (req, res) => {
        const identity = [...identities.values()].find(user => user.email === req.body.email);
        if (!identity || req.body.password !== 'SyntheticQA42!password') {
          return res.status(401).json({ error: 'Wrong fixture credentials' });
        }
        if (identity.id === 'new-enrollee' && !enrolled.has(identity.id)) {
          return res
            .cookie('qa_session', keys[identity.id], { httpOnly: true, sameSite: 'strict' })
            .cookie('qa_stale', '1', { httpOnly: true, sameSite: 'strict' })
            .json({ ok: true, user: identity });
        }
        const tempToken = randomUUID();
        challenges.set(tempToken, identity.id);
        return res.json({ ok: false, requires2FA: true, tempToken });
      });
      app.post('/api/v1/auth/login-2fa', express.json(), (req, res) => {
        const who = challenges.get(req.body.tempToken);
        if (!who || req.body.token !== '654321') {
          return res.status(401).json({ error: 'Invalid fixture code' });
        }
        challenges.delete(req.body.tempToken);
        return res
          .cookie('qa_session', keys[who], { httpOnly: true, sameSite: 'strict' })
          .clearCookie('qa_stale')
          .json({ ok: true, user: identities.get(keys[who]) });
      });
      const enrollee = req => identities.get(req.cookies.qa_session)?.id === 'new-enrollee';
      app.get('/api/v1/me/2fa/status', (req, res) => {
        if (!enrollee(req)) return res.sendStatus(403);
        return res.json({ ok: true, enabled: enrolled.has('new-enrollee') });
      });
      app.post('/api/v1/me/2fa/setup', express.json(), (req, res) => {
        if (!enrollee(req) || enrolled.has('new-enrollee')) return res.sendStatus(403);
        pendingEnrolment.add('new-enrollee');
        return res.json({
          ok: true,
          qrCode:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO3fOJUAAAAASUVORK5CYII=',
          manualKey: 'JBSWY3DPEHPK3PXP',
          backupCodes: [
            'a1b2c3d4',
            'f5e6d7c8',
            '12345678',
            'abcdef01',
            '76543210',
            'deadbeef',
            '00aa00bb',
            '11223344',
            '55667788',
            '9900ffaa',
          ],
        });
      });
      app.post('/api/v1/me/2fa/verify', express.json(), (req, res) => {
        if (
          !enrollee(req) ||
          !pendingEnrolment.has('new-enrollee') ||
          req.body.token !== '123456'
        ) {
          return res.status(401).json({ error: 'Invalid fixture enrolment code' });
        }
        pendingEnrolment.delete('new-enrollee');
        enrolled.add('new-enrollee');
        return res.json({ ok: true });
      });
      app.use(
        prefix,
        createExchangeRouter({
          getMode: () => state.mode,
          now: () => state.now,
          store: ephemeralStore,
          lookupInvitee: async id =>
            memberIds.includes(id) && id !== 'no-mfa'
              ? {
                  id,
                  email: id + '@qa.invalid',
                  verified: true,
                  twoFactorEnabled: true,
                  role: 'customer',
                }
              : null,
          adminUserIds: staffIds,
          adminScopes: { 'reviewer-a': scopes, 'reviewer-b': scopes, finance: ['finance'] },
          memberUserIds: memberIds,
          authenticate(req, res, next) {
            const user = identities.get(req.cookies.qa_session);
            if (!user) return res.status(401).json({ code: 'AUTH_REQUIRED' });
            req.user = user;
            req.exchangeMfa =
              user.id !== 'no-mfa' &&
              (user.id !== 'new-enrollee' || enrolled.has(user.id)) &&
              req.cookies.qa_stale !== '1';
            next();
          },
        })
      );
      app.get('/exchange', (_req, res) => res.sendFile(path.join(publicDir, 'exchange.html')));
      app.get('/exchange-admin', (_req, res) =>
        res.sendFile(path.join(publicDir, 'exchange-admin.html'))
      );
      app.use('/assets', express.static(path.join(publicDir, 'assets')));
      await new Promise((resolve, reject) => {
        server = app.listen(0, '127.0.0.1', resolve);
        server.once('error', reject);
      });
      const origin = 'http://127.0.0.1:' + server.address().port;
      const clients = new Map();
      const client = async who => {
        if (clients.has(who)) return clients.get(who);
        const ctx = await playwright.request.newContext({
          baseURL: origin,
          storageState: {
            cookies:
              who === 'anonymous'
                ? []
                : [
                    {
                      name: 'qa_session',
                      value: keys[who],
                      domain: '127.0.0.1',
                      path: '/',
                      httpOnly: true,
                      secure: false,
                      sameSite: 'Strict',
                      expires: -1,
                    },
                  ],
            origins: [],
          },
        });
        contexts.push(ctx);
        const session = await ctx.get(prefix + '/session');
        const json = await session.json();
        const out = {
          session,
          json,
          ctx,
          async command(type, payload, opts = {}) {
            const headers = opts.csrf === false ? {} : { 'X-CSRF-Token': json.csrfToken || '' };
            const resp = await ctx.post(prefix + '/commands', {
              headers,
              data: {
                type,
                payload,
                requestId: opts.requestId || randomUUID(),
              },
            });
            return { status: resp.status(), body: await resp.json() };
          },
          async ok(type, payload, opts) {
            const v = await this.command(type, payload, opts);
            expect(v.status, type + ': ' + JSON.stringify(v.body.code || v.body.error || '')).toBe(
              200
            );
            return v.body;
          },
          async workspace() {
            const r = await ctx.get(prefix + '/workspace');
            expect(r.status()).toBe(200);
            return r.json();
          },
        };
        clients.set(who, out);
        return out;
      };
      await use({
        origin,
        state,
        client,
        async provider(event) {
          return require('../services/exchange/sandbox-provider').ingestFixture(
            ephemeralStore,
            { mode: 'sandbox', idempotencyKey: randomUUID(), ...event },
            { now: state.now }
          );
        },
        async signInPage(context, who, { stale = false } = {}) {
          await context.clock.setFixedTime(new Date(fixedNow));
          await context.addCookies([
            {
              name: 'qa_session',
              value: keys[who],
              url: origin,
              httpOnly: true,
              sameSite: 'Strict',
            },
            ...(stale ? [{ name: 'qa_stale', value: '1', url: origin }] : []),
          ]);
        },
      });
    } finally {
      await Promise.all(contexts.map(c => c.dispose()));
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve, reject) =>
          server.close(err => (err ? reject(err) : resolve()))
        );
      }
      for (const [i, key] of ['EXCHANGE_MODE', 'EXCHANGE_SIMULATOR'].entries()) {
        if (simulatorEnv[i] === undefined) delete process.env[key];
        else process.env[key] = simulatorEnv[i];
      }
      if (previousEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousEnv;
    }
  },
});

const appData = who => ({
  legalName: 'QA ' + who + ' Ltd',
  companyNumber: 'SIM-QA-' + who.toUpperCase(),
  country: 'United Kingdom',
  registryId: 'QA-' + who.toUpperCase(),
  eligibility: who === 'seller' ? 'certificateHolder' : 'participant',
  privacyConsent: true,
  contactEmail: who + '@qa.invalid',
  representative: 'Synthetic representative',
  jobTitle: 'Compliance officer',
  evidenceRef: 'SIM-QA-EVIDENCE',
});
const orderData = (side, quantityHalfUnits = 2) => ({
  side,
  schemeYear: '2026/27',
  quantityHalfUnits,
  unitPricePence: 30000,
});
async function verified(exchange, who) {
  const account = await exchange.client(who);
  const first = await exchange.client('reviewer-a');
  const second = await exchange.client('reviewer-b');
  const evidenceRef = await uploadFixture(account, 'application', 'pdf');
  const {
    result: { id },
  } = await account.ok('APPLY_ORG', { ...appData(who), evidenceRef });
  const check = {
    orgId: id,
    reference: 'QA-ELIGIBILITY',
    notes: 'Synthetic organisation evidence reviewed.',
    legalChecked: true,
    eligibilityChecked: true,
    authorityChecked: true,
  };
  await first.ok('SUBMIT_ORG_REVIEW', check);
  await second.ok('VERIFY_ORG', { orgId: id, approved: true, reference: 'QA-REVIEW-B' });
  return { account, id };
}
async function matched(exchange, units = 2, escrowFeePence = 598) {
  const { account: buyer } = await verified(exchange, 'buyer');
  const { account: seller, id: sellerOrg } = await verified(exchange, 'seller');
  const admin = await exchange.client('reviewer-b');
  await admin.ok('VERIFY_HOLDING', {
    orgId: sellerOrg,
    schemeYear: '2026/27',
    quantityHalfUnits: units,
    reference: 'QA-HOLDING',
  });
  const {
    result: { id: buyId },
  } = await buyer.ok('CREATE_ORDER', orderData('buy', units));
  const {
    result: { id: sellId },
  } = await seller.ok('CREATE_ORDER', orderData('sell', units));
  const match = {
    buyOrderId: buyId,
    sellOrderId: sellId,
    quantityHalfUnits: units,
    unitPricePence: 30000,
    escrowFeePence,
  };
  const {
    result: { id },
  } = await admin.ok('MATCH', match);
  return { id, buyer, seller, admin, match };
}

test('disabled mode cannot be turned on by a browser; ordinary accounts and absent MFA cannot enter', async ({
  exchange,
}) => {
  const guest = await exchange.client('anonymous');
  expect((await guest.ctx.get(prefix + '/workspace')).status()).toBe(401);
  const ordinary = await exchange.client('outsider');
  expect(ordinary.session.status()).toBe(403);
  const unstepped = await exchange.client('no-mfa');
  expect(unstepped.session.status()).toBe(403);
  expect(unstepped.json.code).toBe('MFA_REQUIRED');
  const member = await exchange.client('buyer');
  expect(member.session.headers()['cache-control']).toContain('no-store');
  exchange.state.mode = 'disabled';
  expect(await (await member.ctx.get(prefix + '/session')).json()).toMatchObject({
    mode: 'disabled',
    authenticated: false,
  });
  expect((await member.ctx.get(prefix + '/workspace')).status()).toBe(503);
  expect((await member.command('APPLY_ORG', appData('buyer'))).status).toBe(503);
});

test('application, dual review and record visibility survive reload; insufficient staff permissions fail closed', async ({
  exchange,
}) => {
  const buyer = await exchange.client('buyer'),
    third = await exchange.client('third');
  const reviewer = await exchange.client('reviewer-a'),
    approver = await exchange.client('reviewer-b'),
    finance = await exchange.client('finance');
  expect((await buyer.command('APPLY_ORG', appData('buyer'), { csrf: false })).status).toBe(403);
  expect(
    (await buyer.command('APPLY_ORG', { ...appData('buyer'), companyNumber: '' })).status
  ).toBe(400);
  expect((await buyer.workspace()).organisation).toBeFalsy();
  const buyerEvidence = await uploadFixture(buyer, 'application', 'pdf');
  const thirdEvidence = await uploadFixture(third, 'application', 'pdf');
  expect(
    (await buyer.command('APPLY_ORG', { ...appData('buyer'), evidenceRef: thirdEvidence })).status
  ).toBe(404);
  const applicationData = { ...appData('buyer'), evidenceRef: buyerEvidence };
  const requestId = 'qa-repeat-application';
  const application = await buyer.ok('APPLY_ORG', applicationData, { requestId });
  expect((await buyer.ok('APPLY_ORG', applicationData, { requestId })).result.id).toBe(
    application.result.id
  );
  const id = application.result.id;
  expect((await buyer.workspace()).organisation.status).toBe('PENDING');
  expect((await buyer.command('CREATE_ORDER', orderData('buy'))).status).toBe(403);
  expect(JSON.stringify(await third.workspace())).not.toContain('QA-BUYER');
  expect((await third.ctx.get(prefix + '/documents/application-' + id)).status()).toBe(404);
  const verify = { orgId: id, approved: true, reference: 'QA-REVIEW' };
  expect((await approver.command('VERIFY_ORG', verify)).status).toBe(409);
  const check = {
    orgId: id,
    reference: 'QA-DOC',
    notes: 'Independent synthetic case.',
    legalChecked: true,
    eligibilityChecked: true,
    authorityChecked: true,
  };
  expect((await finance.command('SUBMIT_ORG_REVIEW', check)).status).toBe(403);
  await reviewer.ok('SUBMIT_ORG_REVIEW', check);
  expect((await reviewer.command('VERIFY_ORG', verify)).status).toBe(403);
  expect((await buyer.command('VERIFY_ORG', verify)).status).toBe(403);
  await approver.ok('VERIFY_ORG', verify);
  expect((await buyer.workspace()).organisation.status).toBe('VERIFIED');
  expect(
    (await buyer.ctx.get(prefix + '/documents/application-' + id)).headers()['content-disposition']
  ).toContain('attachment');
});

for (const example of [
  { q: 2, escrow: 598, gross: 30000, fee: 750, net: 29250, total: 31348 },
  { q: 2000, escrow: 59232, gross: 30000000, fee: 750000, net: 29250000, total: 30809232 },
]) {
  test(
    'private match, penny waterfall, consent and reservation: ' + example.q / 2 + ' credits',
    async ({ exchange }) => {
      const { id, buyer, seller, admin, match } = await matched(
        exchange,
        example.q,
        example.escrow
      );
      const stranger = await exchange.client('third');
      expect((await stranger.workspace()).deals).toEqual([]);
      expect((await stranger.command('SAVE_OFFER', { dealId: id, saved: true })).status).toBe(403);
      const before = (await buyer.workspace()).deals[0];
      expect(before.quote).toMatchObject({
        grossPence: example.gross,
        buyerFeePence: example.fee,
        sellerFeePence: example.fee,
        sellerNetPence: example.net,
        buyerTotalPence: example.total,
        platformFeePence: 2 * example.fee,
        escrowFeePence: example.escrow,
      });
      expect(JSON.stringify(before)).not.toContain('QA-SELLER');
      expect((await admin.command('MATCH', match)).status).toBe(409);
      expect((await buyer.command('SAVE_OFFER', { dealId: id, saved: true })).status).toBe(200);
      expect((await buyer.workspace()).savedOfferIds).toContain(id);
      let terms = { dealId: id, termsVersion: before.termsVersion };
      await seller.ok('COUNTER', { ...terms, unitPricePence: 29900 });
      expect((await buyer.command('ACCEPT_TERMS', terms)).status).toBe(409);
      terms = { dealId: id, termsVersion: (await buyer.workspace()).deals[0].termsVersion };
      await seller.ok('ACCEPT_TERMS', terms);
      await buyer.ok('ACCEPT_TERMS', terms);
      await buyer.ok('CONSENT_INTRO', terms);
      expect(JSON.stringify((await buyer.workspace()).deals)).not.toContain('QA-SELLER');
      await seller.ok('CONSENT_INTRO', terms);
      const revealed = (await buyer.workspace()).deals[0];
      expect(revealed.identities.seller).toMatchObject({ registryId: 'QA-SELLER' });
      expect(JSON.stringify(await stranger.workspace())).not.toContain('QA-SELLER');
      expect(
        (
          await buyer.command('SIGN_CONTRACT', {
            ...terms,
            contractHash: revealed.contract.documentHash,
          })
        ).status
      ).toBe(403);
      expect((await buyer.workspace()).documents.some(d => d.kind === 'receipt')).toBe(false);
    }
  );
}

test('help case, real text export and preferences are tenant scoped', async ({ exchange }) => {
  const { account: buyer, id } = await verified(exchange, 'buyer');
  const seller = await exchange.client('seller');
  const {
    result: { id: caseId },
  } = await buyer.ok('OPEN_CASE', {
    subject: 'QA application',
    message: 'Synthetic ticket reference alpha.',
  });
  expect((await buyer.workspace()).cases.find(c => c.id === caseId).messages[0].message).toContain(
    'reference alpha'
  );
  expect(JSON.stringify(await seller.workspace())).not.toContain('reference alpha');
  expect((await seller.command('REPLY_CASE', { caseId, message: 'Synthetic reply' })).status).toBe(
    404
  );
  const support = await exchange.client('reviewer-b');
  await support.ok('REPLY_CASE', { caseId, message: 'Synthetic support reply.' });
  expect((await buyer.workspace()).cases[0].messages.at(-1).message).toContain('support reply');
  await buyer.ok('UPDATE_PREFERENCES', { emailUpdates: true });
  expect((await buyer.workspace()).preferences.emailUpdates).toBe(true);
  expect((await seller.workspace()).preferences.emailUpdates).toBe(false);
  const doc = await buyer.ctx.get(prefix + '/documents/application-' + id);
  expect(doc.ok()).toBe(true);
  expect(await doc.text()).toContain('QA buyer Ltd');
  expect((await seller.ctx.get(prefix + '/documents/application-' + id)).status()).toBe(404);
});

test('suspension protects outstanding deals without permitting new dealing or exposing private terms', async ({
  page,
  context,
  exchange,
}) => {
  const { id, buyer, seller, admin } = await matched(exchange);
  const orgId = (await buyer.workspace()).organisation.id;
  await admin.ok('VERIFY_ORG', { orgId, approved: false, reference: 'QA-SUSPENSION' });
  const w = await buyer.workspace();
  expect(w.organisation.status).toBe('SUSPENDED');
  const existing = w.deals.find(d => d.id === id);
  expect(existing, 'existing obligations cannot vanish from suspended member view').toBeTruthy();
  expect(existing.status).toBe('COMPLIANCE_HOLD');
  expect(existing.actions || []).toEqual([]);
  expect(JSON.stringify(existing)).not.toContain('QA-SELLER');
  const refused = await buyer.command('CREATE_ORDER', orderData('buy'));
  expect(refused).toMatchObject({ status: 409, body: { code: 'ORGANISATION_ON_HOLD' } });
  expect((await seller.workspace()).deals.find(d => d.id === id).status).toBe('COMPLIANCE_HOLD');
  await buyer.ok('OPEN_CASE', {
    dealId: id,
    subject: 'Outstanding deal',
    message: 'Synthetic support request about the protected deal.',
  });
  await exchange.signInPage(context, 'buyer');
  const main = await openPrivate(page, exchange, 'deal/' + id);
  await expect(main).not.toContainText('QA seller Ltd');
  await viewportMatrix(page, 'restricted-outstanding-deal');
  await openPrivate(page, exchange, 'buy');
  await expect(main).not.toContainText('Submit request');
  await viewportMatrix(page, 'restricted-new-deal');
});

// The proposal is produced through the same real HTTP commands as a member and two
// independent staff/signatory pairs, not by writing directly to fixture state.
async function proposed(exchange) {
  const { id, buyer, seller, admin } = await matched(exchange);
  const terms = { dealId: id, termsVersion: (await buyer.workspace()).deals[0].termsVersion };
  await buyer.ok('ACCEPT_TERMS', terms);
  await seller.ok('ACCEPT_TERMS', terms);
  await buyer.ok('CONSENT_INTRO', terms);
  await seller.ok('CONSENT_INTRO', terms);
  const doc = (await buyer.workspace()).deals[0].contract;
  const signed = [];
  for (const [name, owner] of [
    ['buyer', buyer],
    ['seller', seller],
  ]) {
    const invitee = await exchange.client(name + '-signatory');
    const invite = await owner.ok('INVITE_MEMBER', {
      email: name + '-signatory@qa.invalid',
      role: 'signatory',
    });
    await invitee.ok('ACCEPT_INVITE', { inviteId: invite.result.id });
    expect([403, 404]).toContain(
      (await invitee.command('SIGN_CONTRACT', { ...terms, contractHash: doc.documentHash })).status
    );
    await admin.ok('APPROVE_MEMBER', { inviteId: invite.result.id, reference: 'QA-SIGNER' });
    expect(
      (await invitee.command('SIGN_CONTRACT', { ...terms, contractHash: 'old-reviewed-version' }))
        .status
    ).toBe(409);
    await invitee.ok('SIGN_CONTRACT', { ...terms, contractHash: doc.documentHash });
    signed.push(invitee);
  }
  for (const signer of signed) await signer.ok('ACCEPT_QUOTE', terms);
  expect((await buyer.workspace()).deals[0].status).toBe('ESCROW_READY');
  await admin.ok('OPEN_ESCROW', terms);
  expect((await buyer.workspace()).deals[0].status).toBe('ESCROW_PROPOSED');
  expect((await buyer.workspace()).documents.some(d => d.kind === 'receipt')).toBe(false);
  // Even a fully authorised site officer has no make-payment, transfer or release route.
  expect((await admin.command('PROVIDER_SETTLED', { dealId: id })).status).toBe(400);
  expect(
    (await buyer.command('REVIEW_TRANSFER', { dealId: id, reference: 'QA-NO-PROOF' })).status
  ).toBe(403);
  expect((await buyer.workspace()).deals[0].status).toBe('ESCROW_PROPOSED');
  const pending = (await buyer.workspace()).deals[0];
  const provider = (type, fields = {}) =>
    exchange.provider({ type, dealId: id, providerRef: pending.escrow.reference, ...fields });
  return { id, buyer, seller, admin, provider };
}

test('complete two-organisation synthetic settlement: independent signatures, provider records, official evidence and receipts', async ({
  page,
  context,
  exchange,
}, testInfo) => {
  test.setTimeout(90000);
  const { id, buyer, seller, admin, provider } = await proposed(exchange);
  await provider('PROVIDER_ACCEPTED');
  await provider('PROVIDER_FUNDED', {
    amountPence: 31348,
    currency: 'GBP',
    cleared: true,
    protected: true,
    payerRegistryId: 'QA-BUYER',
  });
  await admin.ok('RECHECK_HOLDING', {
    dealId: id,
    reference: 'QA-FRESH-REGISTRY',
    quantityHalfUnits: 2,
  });
  const proof = {
    dealId: id,
    registryReference: 'QA-OFFICIAL-XFER',
    quantityHalfUnits: 2,
    schemeYear: '2026/27',
    sellerRegistryId: 'QA-SELLER',
    buyerRegistryId: 'QA-BUYER',
  };
  const submit = async (who, actor) => {
    const file = await uploadFixture(actor, 'transfer', 'pdf', id);
    await actor.ok('SUBMIT_EVIDENCE', { ...proof, evidenceRef: file });
    expect((await actor.ctx.get(prefix + '/documents/' + file)).status(), who).toBe(200);
  };
  await submit('seller', seller);
  const first = await exchange.client('reviewer-a');
  expect(
    (await first.command('REVIEW_TRANSFER', { dealId: id, reference: 'QA-PREMATURE' })).status
  ).toBe(409);
  await submit('buyer', buyer);
  await first.ok('REVIEW_TRANSFER', { dealId: id, reference: 'QA-REGISTRY-FIRST' });
  expect(
    (await first.command('REVIEW_TRANSFER', { dealId: id, reference: 'QA-SAME-REVIEWER' })).status
  ).toBe(403);
  await admin.ok('REVIEW_TRANSFER', { dealId: id, reference: 'QA-REGISTRY-SECOND' });
  expect((await buyer.workspace()).deals[0].status).toBe('OFFICIAL_TRANSFER_CONFIRMED');
  expect((await buyer.workspace()).documents.some(d => d.kind === 'receipt')).toBe(false);
  await provider('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
  await provider('PROVIDER_SELLER_PAID', {
    currency: 'GBP',
    sellerPaidPence: 29250,
    sellerRegistryId: 'QA-SELLER',
  });
  expect((await buyer.workspace()).documents.some(d => d.kind === 'receipt')).toBe(false);
  const confirmation = {
    currency: 'GBP',
    commissionReceivedPence: 1500,
    escrowFeePence: 598,
    remittanceRef: 'QA-REMITTANCE',
    idempotencyKey: 'qa-settlement-idempotent',
  };
  await provider('PROVIDER_SETTLED', confirmation);
  await provider('PROVIDER_SETTLED', confirmation);
  for (const party of [buyer, seller]) {
    const w = await party.workspace();
    expect(w.deals[0].status).toBe('SETTLED');
    const receipts = w.documents.filter(d => d.kind === 'receipt');
    expect(receipts).toHaveLength(1);
    const r = await party.ctx.get(prefix + '/documents/' + receipts[0].id);
    expect(await r.text()).toContain('QA-REMITTANCE');
    const fees = w.documents.filter(d => d.kind === 'feeStatement');
    expect(fees).toHaveLength(1);
    const statement = await party.ctx.get(prefix + '/documents/' + fees[0].id);
    expect(statement.status()).toBe(200);
    expect(await statement.text()).toContain('SYNTHETIC_FEE_STATEMENT_ONLY_NOT_A_TAX_INVOICE');
  }
  const third = await exchange.client('third');
  expect((await third.ctx.get(prefix + '/documents/receipt-' + id)).status()).toBe(404);
  await page.setViewportSize({ width: 1440, height: 975 });
  await exchange.signInPage(context, 'seller');
  const main = await openPrivate(page, exchange, 'deal/' + id);
  await expect(main).toContainText('£292.50');
  await expect(main).toContainText(/settle/i);
  await testInfo.attach('seller-settlement-receipt', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

test('browser: both organisations click through commercial consent, signatures, quote, transfer evidence and scoped receipt', async ({
  browser,
  exchange,
}) => {
  test.setTimeout(180000);
  const { id, buyer, seller, admin } = await matched(exchange);
  const first = await exchange.client('reviewer-a');
  // These separate approved signatories come from the same HTTP admission
  // workflow exercised independently, not locally fabricated privileges.
  for (const [who, owner] of [
    ['buyer', buyer],
    ['seller', seller],
  ]) {
    const invited = await owner.ok('INVITE_MEMBER', {
      email: who + '-signatory@qa.invalid',
      role: 'signatory',
    });
    const signatory = await exchange.client(who + '-signatory');
    await signatory.ok('ACCEPT_INVITE', { inviteId: invited.result.id });
    await admin.ok('APPROVE_MEMBER', { inviteId: invited.result.id, reference: 'QA-UI-SIGNER' });
  }
  const screens = new Map();
  const contexts = [];
  try {
    for (const who of ['buyer', 'seller', 'buyer-signatory', 'seller-signatory']) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 975 } });
      contexts.push(context);
      await exchange.signInPage(context, who);
      screens.set(who, await context.newPage());
    }
    const status = async () => (await buyer.workspace()).deals.find(d => d.id === id).status;
    const route = async (who, key = 'deal') => {
      const page = screens.get(who);
      // Each same-hash visit must refresh the other organisation's latest action.
      await page.goto(exchange.origin + '/exchange#' + key + '/' + id);
      await page.reload();
      await expect(page.getByRole('main')).toHaveAttribute('data-view', key);
      await viewportMatrix(page, `lifecycle-${await status()}-${who}-${key}`);
      return page;
    };
    const confirm = async (page, action, submit, message) => {
      await page.getByRole('main').getByRole('button', { name: action, exact: true }).click();
      const modal = page.getByRole('dialog');
      await expect(modal).toBeVisible();
      await viewportMatrix(
        page,
        `lifecycle-dialog-${action.replace(/[^a-z]+/gi, '-').toLowerCase()}`
      );
      await modal.getByRole('checkbox').check();
      await modal.getByRole('button', { name: submit, exact: true }).click();
      await expect(modal).not.toBeVisible();
      await expect(page.locator('#announce')).toHaveText(message);
    };
    for (const who of ['buyer', 'seller']) {
      const page = await route(who);
      await expect(page.getByRole('main')).not.toContainText('QA seller Ltd');
      await confirm(
        page,
        'Review and accept',
        'Accept offer',
        'Your organisation accepted the terms.'
      );
    }
    expect(await status()).toBe('PROVISIONALLY_ACCEPTED');
    for (const who of ['buyer', 'seller']) {
      const page = await route(who);
      await expect(page.getByRole('main')).not.toContainText('QA seller Ltd');
      await confirm(
        page,
        'Review introduction terms',
        'Give consent',
        'Your introduction consent was recorded.'
      );
    }
    expect(await status()).toBe('IDENTITY_REVEALED');
    const originator = await route('buyer', 'contract');
    await expect(originator.getByRole('main')).toContainText('QA seller Ltd');
    // Old copy is not a security assertion: require that no actual signing
    // action is exposed to the unauthorised deal originator.
    await expect(originator.locator('[data-act=sign]')).toHaveCount(0);
    for (const who of ['buyer-signatory', 'seller-signatory']) {
      const page = await route(who, 'contract');
      await expect(page.getByRole('main')).toContainText('QA seller Ltd');
      await confirm(
        page,
        'Sign sandbox agreement',
        'Sign sandbox contract',
        'Sandbox signature recorded.'
      );
    }
    expect(await status()).toBe('CONTRACT_SIGNED');
    for (const who of ['buyer-signatory', 'seller-signatory']) {
      await confirm(
        await route(who),
        'Review final quote',
        'Approve quote',
        'Your quote approval was recorded.'
      );
    }
    expect(await status()).toBe('ESCROW_READY');
    const deal = (await buyer.workspace()).deals.find(d => d.id === id);
    const opened = await admin.ok('OPEN_ESCROW', { dealId: id, termsVersion: deal.termsVersion });
    const providerRef = opened.workspace.deals.find(d => d.id === id).escrow.reference;
    const provider = (type, payload = {}) =>
      exchange.provider({ type, dealId: id, providerRef, ...payload });
    const page = await route('buyer');
    await page.getByRole('main').getByRole('button', { name: 'View escrow handoff' }).click();
    await expect(page.getByRole('dialog')).toContainText('There is no live escrow provider');
    await viewportMatrix(page, 'lifecycle-escrow-handoff-dialog');
    await page.keyboard.press('Escape');
    await provider('PROVIDER_ACCEPTED');
    await route('buyer');
    await provider('PROVIDER_FUNDED', {
      amountPence: 31348,
      currency: 'GBP',
      cleared: true,
      protected: true,
      payerRegistryId: 'QA-BUYER',
    });
    await route('buyer');
    await route('seller', 'balance');
    await admin.ok('RECHECK_HOLDING', {
      dealId: id,
      quantityHalfUnits: 2,
      reference: 'QA-RECHECK',
    });
    for (const [who, account] of [
      ['seller', seller],
      ['buyer', buyer],
    ]) {
      const tab = await route(who);
      await tab.getByRole('main').getByRole('link', { name: 'Submit transfer evidence' }).click();
      const form = tab.locator('form[data-form=registry]');
      await expect(form).toBeVisible();
      await viewportMatrix(tab, `lifecycle-evidence-upload-${who}`);
      const file = await account.ctx.get(prefix + '/document-samples/evidence.pdf');
      expect(file.ok()).toBe(true);
      await form.locator('input[type=file]').setInputFiles({
        name: 'evidence.pdf',
        mimeType: 'application/pdf',
        buffer: await file.body(),
      });
      await expect(form.locator('[name=evidenceRef]')).toHaveValue(/^evidence-/);
      for (const [name, value] of Object.entries({
        registryReference: 'QA-UI-OFFICIAL-XFER',
        quantity: '1',
        schemeYear: '2026/27',
        sellerRegistryId: 'QA-SELLER',
        buyerRegistryId: 'QA-BUYER',
      })) {
        await form.locator('[name=' + name + ']').fill(value);
      }
      await form.getByRole('checkbox').check();
      await form.getByRole('button', { name: 'Submit evidence' }).click();
      await expect(tab.locator('#announce')).toHaveText(
        'Evidence received for independent review.'
      );
    }
    await route('buyer');
    await first.ok('REVIEW_TRANSFER', { dealId: id, reference: 'QA-UI-REVIEW-FIRST' });
    await admin.ok('REVIEW_TRANSFER', { dealId: id, reference: 'QA-UI-REVIEW-SECOND' });
    await route('buyer');
    await provider('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
    await route('seller');
    await provider('PROVIDER_SELLER_PAID', {
      currency: 'GBP',
      sellerPaidPence: 29250,
      sellerRegistryId: 'QA-SELLER',
    });
    await route('seller');
    await provider('PROVIDER_SETTLED', {
      currency: 'GBP',
      commissionReceivedPence: 1500,
      escrowFeePence: 598,
      remittanceRef: 'QA-UI-REMITTANCE',
    });
    expect(await status()).toBe('SETTLED');
    await route('buyer');
    const receipt = await route('seller');
    await expect(receipt.getByRole('main')).toContainText('£292.50');
    await receipt.getByRole('main').getByRole('button', { name: 'Download receipt' }).click();
    const download = receipt.waitForEvent('download');
    await receipt
      .getByRole('dialog')
      .getByRole('button', { name: 'Download combined text pack' })
      .click();
    const stream = await (await download).createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toContain('QA-UI-REMITTANCE');
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

async function openPrivate(page, exchange, route) {
  await page.goto(exchange.origin + '/exchange#' + route);
  const main = page.getByRole('main');
  // A hash navigation returns before the new route is rendered. The previous
  // heading alone is not evidence of reaching the requested destination.
  await expect(main).toHaveAttribute('data-view', route.split('/')[0]);
  await expect(main.locator('h1')).toHaveCount(1);
  return main;
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow, label + ': page horizontally overflows').toBeLessThanOrEqual(1);
}

// Every common workspace and lifecycle view is exercised at the same five
// real browser breakpoints. Visual evidence is optional for local audit runs.
async function viewportMatrix(page, label) {
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width >= 1024 ? 975 : 844 });
    await assertNoHorizontalOverflow(page, `${label} at ${width}`);
    const splitAmounts = await page.locator('.money-value, .sum > strong').evaluateAll(elements =>
      elements
        .filter(element => {
          if (!element.getClientRects().length || !element.textContent.includes('£')) return false;
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getClientRects().length > 1 || element.scrollWidth > element.clientWidth + 1;
        })
        .map(element => element.textContent)
    );
    expect(splitAmounts, `${label} at ${width}: unbroken GBP amounts`).toEqual([]);
    if (process.env.EXCHANGE_QA_OUTPUT_DIR && [320, 1440].includes(width)) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: path.join(process.env.EXCHANGE_QA_OUTPUT_DIR, `${label}-${width}.png`),
      });
    }
  }
}

test('browser: complete a buying request, catch quarter-credit validation, reload and withdraw', async ({
  page,
  context,
  exchange,
}) => {
  const { account } = await verified(exchange, 'buyer');
  await exchange.signInPage(context, 'buyer');
  await openPrivate(page, exchange, 'buy');
  const form = page.locator('form[data-form=create-order]');
  await expect(form).toBeVisible();
  await form.getByLabel('Credit quantity').fill('0.25');
  await form.getByLabel('Maximum price').fill('300');
  await form.getByLabel('I confirm').check();
  await form.getByRole('button', { name: 'Create request' }).click();
  expect((await account.workspace()).orders).toEqual([]);
  await form.getByLabel('Credit quantity').fill('15.5');
  await form.locator('[name=expiry]').fill('2027-09-30');
  await expect(page.locator('#estimate')).toContainText('£116.25');
  await form.getByRole('button', { name: 'Create request' }).click();
  await expect(page.getByRole('main')).toHaveAttribute('data-view', 'requests');
  await expect(page.getByRole('main')).toContainText('Buying request created.');
  await expect.poll(async () => (await account.workspace()).orders.length).toBe(1);
  const [order] = (await account.workspace()).orders;
  expect(order.quantityHalfUnits).toBe(31);
  // A UK end-of-day value is an hour ahead of UTC during British Summer Time.
  expect(order.expiresAt).toBe('2027-09-30T22:59:59.999Z');
  await page.reload();
  await openPrivate(page, exchange, 'requests');
  const manage = page.getByRole('link', { name: 'Manage' }).first();
  await expect(manage).toBeVisible();
  await manage.click();
  const withdraw = page.getByRole('button', { name: 'Withdraw' });
  await expect(withdraw).toBeVisible();
  await withdraw.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(withdraw).toBeFocused();
  await withdraw.click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Withdraw|Confirm/i })
    .last()
    .click();
  await expect.poll(async () => (await account.workspace()).orders[0].status).toBe('WITHDRAWN');
});

test('browser: changing order price preserves an unchanged precise expiry', async ({
  page,
  context,
  exchange,
}) => {
  const { account } = await verified(exchange, 'buyer');
  const expiresAt = '2027-01-04T13:12:00.000Z';
  const {
    result: { id },
  } = await account.ok('CREATE_ORDER', { ...orderData('buy'), expiresAt });
  await exchange.signInPage(context, 'buyer');
  await openPrivate(page, exchange, 'edit/' + id);
  const form = page.locator('form[data-form=edit-order]');
  await expect(form.locator('[name=expiry]')).toHaveValue('2027-01-04');
  await form.locator('[name=price]').fill('285');
  await form.getByLabel('I confirm').check();
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('main')).toContainText('Request updated.');
  const order = (await account.workspace()).orders.find(o => o.id === id);
  expect(order).toMatchObject({ expiresAt, unitPricePence: 28500 });
});

test('browser: an eligible buyer can leave the optional maximum price unset', async ({
  page,
  context,
  exchange,
}) => {
  const { account } = await verified(exchange, 'buyer');
  await exchange.signInPage(context, 'buyer');
  await openPrivate(page, exchange, 'buy');
  const form = page.locator('form[data-form=create-order]');
  await form.locator('[name=quantity]').fill('1');
  await expect(form.locator('[name=price]')).toHaveValue('');
  await form.getByLabel('I confirm').check();
  await form.getByRole('button', { name: 'Create request' }).click();
  await expect(page.getByRole('main')).toContainText('Buying request created.');
  expect((await account.workspace()).orders).toEqual([
    expect.objectContaining({ side: 'buy', quantityHalfUnits: 2, unitPricePence: null }),
  ]);
});

test('browser: a dual-role participant can navigate both buying and selling matches', async ({
  page,
  context,
  exchange,
}) => {
  const { account: dual, id: dualOrg } = await verified(exchange, 'buyer');
  const { account: buyer } = await verified(exchange, 'third');
  const { account: seller, id: sellerOrg } = await verified(exchange, 'seller');
  const admin = await exchange.client('reviewer-b');
  for (const orgId of [dualOrg, sellerOrg]) {
    await admin.ok('VERIFY_HOLDING', {
      orgId,
      schemeYear: '2026/27',
      quantityHalfUnits: 2,
      reference: 'QA-DUAL-ROLE-HOLDING',
    });
  }
  const match = async (b, s) => {
    const buyOrderId = (await b.ok('CREATE_ORDER', orderData('buy'))).result.id;
    const sellOrderId = (await s.ok('CREATE_ORDER', orderData('sell'))).result.id;
    return (
      await admin.ok('MATCH', {
        buyOrderId,
        sellOrderId,
        quantityHalfUnits: 2,
        unitPricePence: 30000,
        escrowFeePence: 598,
      })
    ).result.id;
  };
  const sellingMatch = await match(buyer, dual);
  const buyingMatch = await match(dual, seller);
  expect((await dual.workspace()).deals.map(d => d.side).sort()).toEqual(['buyer', 'seller']);
  await exchange.signInPage(context, 'buyer');
  await openPrivate(page, exchange, 'matches/' + sellingMatch);
  const tabs = page.getByRole('navigation', { name: 'Match side' });
  const buy = tabs.getByRole('link', { name: 'Buying matches' });
  const sell = tabs.getByRole('link', { name: 'Selling matches' });
  await expect(sell).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('main')).toContainText('Buyer offer preview');
  await buy.click();
  await expect(page).toHaveURL(/#matches\//);
  expect(decodeURIComponent(new URL(page.url()).hash)).toBe('#matches/' + buyingMatch);
  await expect(buy).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('main')).toContainText('Find the credits you need.');
  await sell.click();
  await expect(sell).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('main')).toContainText('Buyer offer preview');
});

test('browser: real private matches at five widths; match details, counter dialog and rendering stay accessible', async ({
  page,
  context,
  exchange,
}, testInfo) => {
  const { id } = await matched(exchange, 2000, 59232);
  await exchange.signInPage(context, 'buyer');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 975 : 844 });
    const main = await openPrivate(page, exchange, 'matches');
    await expect(main.getByRole('heading', { name: 'Deal preview' })).toBeVisible();
    await expect(main).toContainText('£308,092.32');
    await expect(main).not.toContainText('QA seller Ltd');
    await expect(main).not.toContainText('Verified access, private by design');
    await assertNoHorizontalOverflow(page, 'matches at ' + width);
    if (width === 1440 || width === 390) {
      await testInfo.attach('private-matches-' + width, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    }
    const trigger = main.getByRole('button', { name: /Make a private counteroffer/i });
    await trigger.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'counter dialog at ' + width);
    if (width === 1440) {
      await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    } else {
      await page.keyboard.press('Escape');
    }
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(trigger).toBeFocused();
  }
  await page.getByRole('link', { name: 'Review and accept offer' }).click();
  await expect(page).toHaveURL(new RegExp('#deal/' + id));
  await page.setViewportSize({ width: 1440, height: 975 });
  const deals = await openPrivate(page, exchange, 'deals');
  // Regression: desktop metrics use the same actual responsive three-column grid
  // as the approved design, not an unstyled vertical stack.
  await expect(deals.locator('.stats')).toBeVisible();
  expect(
    await deals
      .locator('.stats')
      .evaluate(el => getComputedStyle(el).gridTemplateColumns.split(/\s+/).length)
  ).toBe(3);
  expect(errors).toEqual([]);
});

test('browser: ordinary members denied admin case data, authorised staff queues remain usable at phone and desktop widths', async ({
  browser,
  exchange,
}) => {
  const { id } = await verified(exchange, 'buyer');
  const contexts = [];
  try {
    const member = await browser.newContext();
    contexts.push(member);
    await exchange.signInPage(member, 'buyer');
    const blocked = await member.newPage();
    const reads = [];
    blocked.on('request', r => {
      if (r.url().endsWith(prefix + '/workspace')) reads.push(r.url());
    });
    await blocked.goto(exchange.origin + '/exchange-admin#verification/' + id);
    await expect(blocked.getByRole('main')).toContainText(
      /restricted|not authorised|required|not have access|unavailable/i
    );
    await expect(blocked.getByRole('main')).not.toContainText('QA-BUYER');
    expect(reads).toEqual([]);
    const staff = await browser.newContext();
    contexts.push(staff);
    await exchange.signInPage(staff, 'reviewer-a');
    const page = await staff.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [route, title] of [
        ['overview', 'Exchange administration'],
        ['verification', 'Verification queue'],
        ['verification/' + id, /^Verification case /],
        ['deals', 'Deal review queue'],
        ['disputes', 'Disputes and holds'],
        ['reconciliation', 'Payment reconciliation'],
        ['commission', 'Marketplace commission'],
        ['rules', 'Scheme rules'],
        ['audit', 'Audit log'],
        ['access', 'Administrative access'],
      ]) {
        await page.goto(exchange.origin + '/exchange-admin#' + route);
        const main = page.getByRole('main');
        await expect(main.locator('h1')).toHaveCount(1);
        await expect(main.locator('h1')).toHaveText(title);
        await expect(main).not.toContainText('Checking access');
        await expect(main).not.toContainText(
          /staff access required|not authorised|temporarily unavailable/i
        );
        await assertNoHorizontalOverflow(page, 'admin ' + route + ' at ' + width);
        if (route === 'verification/' + id) await expect(main).toContainText('QA buyer Ltd');
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map(c => c.close()));
  }
});

async function uploadFixture(actor, purpose, ext = 'pdf', dealId) {
  const sample = await actor.ctx.get(prefix + '/document-samples/evidence.' + ext);
  expect(sample.status()).toBe(200);
  const bytes = await sample.body();
  const mimeType = ext === 'pdf' ? 'application/pdf' : 'image/png';
  const fields = {
    fileName: 'qa.' + ext,
    mimeType,
    base64: bytes.toString('base64'),
    purpose,
    requestId: randomUUID(),
    ...(dealId ? { dealId } : {}),
  };
  const post = await actor.ctx.post(prefix + '/documents', {
    headers: { 'X-CSRF-Token': actor.json.csrfToken },
    data: fields,
  });
  expect(post.status(), await post.text()).toBe(200);
  const id = (await post.json()).result.id;
  const returned = await actor.ctx.get(prefix + '/documents/' + id);
  expect(returned.headers()['content-type']).toContain(mimeType);
  expect(returned.headers()['content-disposition']).toContain('attachment');
  expect((await returned.body()).equals(bytes)).toBe(true);
  return id;
}
test('private evidence upload: canonical synthetic PDFs/PNGs round-trip and access remains scoped', async ({
  exchange,
}) => {
  const buyer = await exchange.client('buyer'),
    other = await exchange.client('third');
  for (const ext of ['pdf', 'png']) {
    const id = await uploadFixture(buyer, 'application', ext);
    expect((await other.ctx.get(prefix + '/documents/' + id)).status()).toBe(404);
    expect((await other.workspace()).documents.some(d => d.id === id)).toBe(false);
  }
  const bad = await buyer.ctx.post(prefix + '/documents', {
    headers: { 'X-CSRF-Token': buyer.json.csrfToken },
    data: {
      fileName: 'noncanonical.pdf',
      mimeType: 'application/pdf',
      base64: Buffer.from('This is not a PDF fixture.').toString('base64'),
      purpose: 'application',
      requestId: randomUUID(),
    },
  });
  expect(bad.status()).toBe(422);
  expect((await bad.json()).code).toBe('SYNTHETIC_FILE_REQUIRED');
});

test('browser: enter through public fees and complete the three-step application with a real, private synthetic PDF upload', async ({
  page,
  context,
  exchange,
}) => {
  test.setTimeout(90000);
  const actor = await exchange.client('buyer');
  await exchange.signInPage(context, 'buyer');
  await openPrivate(page, exchange, 'landing');
  await expect(page.getByRole('main')).toContainText('No real money or credits change hands.');
  const feesLink = page
    .getByRole('navigation', { name: 'Site navigation' })
    .locator('[href="#fees"]');
  await expect(feesLink).toHaveCount(1);
  await expect(feesLink).toHaveAccessibleName('How it works & fees');
  await page.getByRole('main').getByRole('link', { name: 'How it works' }).click();
  const main = page.getByRole('main');
  await expect(main).toContainText('2.5%');
  await main.getByRole('link', { name: 'Request access' }).click();
  const first = main.locator('[data-form="application-1"]');
  await expect(first).toBeVisible();
  await viewportMatrix(page, 'application-details');
  for (const [key, value] of Object.entries({
    legalName: 'QA Applicant Company',
    companyNumber: 'QA123456',
    registryId: 'QA-APPLICANT',
    contactEmail: 'applicant@qa.invalid',
    representative: 'QA Applicant',
    jobTitle: 'Director',
  }))
    await first.locator('[name="' + key + '"]').fill(value);
  await first.getByRole('button', { name: 'Save draft' }).click();
  await expect
    .poll(async () => (await actor.workspace()).applicationDraft?.jobTitle)
    .toBe('Director');
  const third = await exchange.client('third');
  expect((await third.workspace()).applicationDraft).toBeFalsy();
  await page.reload();
  await expect(first.locator('[name=legalName]')).toHaveValue('QA Applicant Company');
  await first.locator('[name=jobTitle]').fill('');
  await first.getByRole('button', { name: 'Save draft' }).click();
  await expect
    .poll(async () => (await actor.workspace()).applicationDraft?.jobTitle || '')
    .toBe('');
  await page.reload();
  await expect(first.locator('[name=jobTitle]')).toHaveValue('');
  await first.locator('[name=jobTitle]').fill('Director');
  await first.getByRole('checkbox').check();
  await first.getByRole('button', { name: 'Continue' }).click();
  const evidence = main.locator('[data-form="application-2"]');
  await expect(evidence).toBeVisible();
  await viewportMatrix(page, 'application-evidence');
  const file = await actor.ctx.get(prefix + '/document-samples/evidence.pdf');
  expect(file.ok()).toBe(true);
  await evidence.locator('input[type=file]').setInputFiles({
    name: 'synthetic.pdf',
    mimeType: 'application/pdf',
    buffer: await file.body(),
  });
  await expect(evidence.locator('[name=evidenceRef]')).toHaveValue(/^evidence-/);
  await evidence.getByRole('checkbox').check();
  await evidence.getByRole('button', { name: 'Continue' }).click();
  const review = main.locator('[data-form="application-3"]');
  await expect(review).toContainText('QA-APPLICANT');
  await viewportMatrix(page, 'application-review');
  await review.getByRole('checkbox').check();
  await review.getByRole('button', { name: 'Submit application' }).click();
  await expect.poll(async () => (await actor.workspace()).organisation?.status).toBe('PENDING');
  await page.reload();
  await expect(main).toContainText(/pending|Application received/i);
  await viewportMatrix(page, 'application-pending');
  await page.goto(exchange.origin + '/exchange#matches');
  await expect(main).not.toContainText('Deal preview');
  await expect(main).toContainText(/pending|verification/i);
});

test('browser: member settings, team invitation, notifications and support thread persist', async ({
  page,
  context,
  exchange,
}) => {
  test.setTimeout(90000);
  const { account } = await verified(exchange, 'buyer');
  await exchange.signInPage(context, 'buyer');
  for (const [key, title] of [
    ['overview', 'Exchange overview'],
    ['requests', 'My requests'],
    ['deals', 'My deals'],
    ['documents', 'Documents & invoices'],
    ['profile', 'Organisation profile'],
    ['team', 'Team permissions'],
    ['security', 'Account security'],
    ['preferences', 'Notification preferences'],
    ['support', 'Help & support'],
    ['saved', 'Saved offers'],
    ['verification', 'Verification & access'],
  ]) {
    const main = await openPrivate(page, exchange, key);
    await expect(main.locator('h1')).toHaveText(title);
    await expect(main).not.toContainText('No accessible record');
    await assertNoHorizontalOverflow(page, key);
  }
  await openPrivate(page, exchange, 'overview');
  const alerts = page.getByRole('button', { name: 'Notifications', exact: true });
  await alerts.click();
  await expect(page.getByRole('dialog')).toContainText('Notifications');
  await page.keyboard.press('Escape');
  await expect(alerts).toBeFocused();
  await openPrivate(page, exchange, 'preferences');
  const prefs = page.locator('form[data-form=preferences]');
  await prefs.locator('[name=emailUpdates]').check();
  await prefs.locator('[name=dealUpdates]').check();
  await prefs.locator('[name=supportUpdates]').uncheck();
  await prefs.locator('[name=deadlineUpdates]').check();
  await prefs.getByRole('button', { name: /save/i }).click();
  await expect(page.getByRole('main')).toContainText('Notification preferences saved.');
  await expect
    .poll(async () => (await account.workspace()).preferences)
    .toMatchObject({
      emailUpdates: true,
      dealUpdates: true,
      supportUpdates: false,
      deadlineUpdates: true,
    });
  await page.reload();
  await expect(prefs.locator('[name=dealUpdates]')).toBeChecked();
  await expect(prefs.locator('[name=supportUpdates]')).not.toBeChecked();
  await openPrivate(page, exchange, 'team');
  await page.getByRole('main').getByRole('button', { name: 'Request member invitation' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Business email').fill('buyer-signatory@qa.invalid');
  await dialog.getByLabel('Requested role').selectOption('signatory');
  await dialog.locator('button[type=submit]').click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('main')).toContainText('Sandbox invitation created.');
  await expect.poll(async () => (await account.workspace()).invitations.length).toBe(1);
  const inviteId = (await account.workspace()).invitations[0].id;
  await page.getByRole('main').getByRole('button', { name: 'Withdraw', exact: true }).click();
  await dialog.locator('button[type=submit]').click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('main')).toContainText('Team invitation withdrawn.');
  await expect
    .poll(async () => (await account.workspace()).invitations[0].status)
    .toBe('withdrawn');
  const invited = await exchange.client('buyer-signatory');
  expect((await invited.command('ACCEPT_INVITE', { inviteId })).status).toBe(404);
  await openPrivate(page, exchange, 'support');
  await page.getByRole('main').getByRole('button', { name: 'Open support ticket' }).click();
  const f = dialog.locator('form');
  await f.locator('[name=subject]').fill('QA Help Request');
  await f.locator('textarea').fill('Test the private replies.');
  await f.getByRole('button', { name: 'Submit ticket' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('main')).toHaveAttribute('data-view', 'case');
  await expect(page.getByRole('main')).toContainText('Case opened.');
  await expect.poll(async () => (await account.workspace()).cases.length).toBe(1);
  const ticket = (await account.workspace()).cases[0];
  await openPrivate(page, exchange, 'case/' + ticket.id);
  await expect(page.getByRole('main')).toContainText('Test the private replies.');
  const thread = page.getByRole('main').locator('form');
  await thread.locator('textarea').fill('QA Follow up');
  await thread.locator('button[type=submit]').click();
  await expect(page.getByRole('main')).toContainText('Reply added.');
  await expect
    .poll(async () => (await account.workspace()).cases[0].messages.at(-1).message)
    .toBe('QA Follow up');
  await page.reload();
  await expect(page.getByRole('main')).toContainText('QA Follow up');
});

test('browser: scoped document filters, related-deal support and versioned notification reads', async ({
  page,
  context,
  exchange,
}) => {
  test.setTimeout(90000);
  const { id, buyer, seller } = await matched(exchange);
  await exchange.signInPage(context, 'buyer');
  await openPrivate(page, exchange, 'documents');
  const results = page.locator('#document-results');
  await expect(results).toContainText('Organisation application');
  await page.getByLabel('Document type').selectOption('evidence');
  await expect(results).toContainText('Synthetic application evidence.pdf');
  await expect(results).not.toContainText('Organisation application');
  const search = page.getByLabel('Search documents');
  await search.fill('not-a-scoped-document');
  await expect(results).toContainText('No matching documents');
  await expect(search).toBeFocused();
  await search.fill('');
  await expect(results).toContainText('Synthetic application evidence.pdf');

  await openPrivate(page, exchange, 'support');
  await page.getByRole('main').getByRole('button', { name: 'Open support ticket' }).click();
  const modal = page.getByRole('dialog');
  const related = modal.getByLabel('Related transaction');
  expect(
    await related.locator('option').evaluateAll(options => options.map(option => option.value))
  ).toEqual(['', id]);
  await related.selectOption(id);
  await modal.getByLabel('Subject').fill('QA private linked case');
  await modal.locator('textarea').fill('Inspect the selected transaction only.');
  await modal.getByRole('button', { name: 'Submit ticket' }).click();
  await expect(modal).not.toBeVisible();
  await expect(page.getByRole('main')).toHaveAttribute('data-view', 'case');
  await expect(
    page.getByRole('main').getByRole('link', { name: 'View related deal' })
  ).toHaveAttribute('href', '#deal/' + id);
  const incident = (await buyer.workspace()).cases.find(
    c => c.subject === 'QA private linked case'
  );
  expect(incident.dealId).toBe(id);
  expect((await seller.workspace()).cases).toEqual([]);

  await openPrivate(page, exchange, 'overview');
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  const note = modal.locator('[data-act=mark-notification-read]').first();
  const noteId = await note.getAttribute('data-id');
  expect(noteId).toBeTruthy();
  await note.click();
  await expect(page.locator('#announce')).toHaveText('Notification marked as read.');
  expect((await buyer.workspace()).notifications.find(n => n.id === noteId).read).toBe(true);
  expect((await seller.workspace()).notifications.every(n => n.read === false)).toBe(true);
  await modal.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.locator('#announce')).toHaveText('Notifications marked as read.');
  expect((await buyer.workspace()).notifications.every(n => n.read === true)).toBe(true);
  await page.keyboard.press('Escape');
  await page.reload();
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(modal.locator('[data-act=mark-notification-read]')).toHaveCount(0);
  await expect(modal.getByRole('button', { name: 'Mark all as read' })).toHaveCount(0);

  const before = (await buyer.workspace()).notificationsVersion;
  await buyer.ok('REPLY_CASE', { caseId: incident.id, message: 'One further synthetic update.' });
  const stale = await buyer.command('MARK_ALL_NOTIFICATIONS_READ', { notificationVersion: before });
  expect(stale).toMatchObject({ status: 409, body: { code: 'STALE_NOTIFICATION' } });
  const changed = (await buyer.workspace()).notifications.find(n => n.resourceId === incident.id);
  expect(changed.read).toBe(false);
  const outsider = await seller.command('MARK_NOTIFICATION_READ', {
    notificationId: changed.id,
    notificationVersion: changed.version,
  });
  expect(outsider.status).toBe(404);
});

test('browser: a delayed successful write cannot navigate back or destroy a newer dialog', async ({
  page,
  context,
  exchange,
}) => {
  const { account } = await verified(exchange, 'buyer');
  await exchange.signInPage(context, 'buyer');
  await openPrivate(page, exchange, 'preferences');
  const url = exchange.origin + prefix + '/commands';
  let markStored, releaseResponse;
  const stored = new Promise(resolve => {
    markStored = resolve;
  });
  const release = new Promise(resolve => {
    releaseResponse = resolve;
  });
  await page.route(url, async route => {
    if (route.request().postDataJSON()?.type !== 'UPDATE_PREFERENCES') {
      return route.continue();
    }
    const response = await route.fetch();
    markStored(response.status());
    // Server committed, but the browser has not seen the response.
    await release;
    await route.fulfill({ response });
  });
  try {
    const prefs = page.locator('form[data-form=preferences]');
    await prefs.locator('[name=emailUpdates]').check();
    await prefs.getByRole('button', { name: /save/i }).click();
    expect(await stored).toBe(200);
    expect((await account.workspace()).preferences.emailUpdates).toBe(true);
    // A user can navigate while an asynchronous request is in flight and start
    // a different task without having to predict response arrival timing.
    await openPrivate(page, exchange, 'support');
    await page.getByRole('main').getByRole('button', { name: 'Open support ticket' }).click();
    const modal = page.getByRole('dialog');
    await modal.getByLabel('Subject').fill('Unrelated unsent question');
    await modal.locator('textarea').fill('Do not replace my current work.');
    releaseResponse();
    await expect(page.locator('#announce')).toHaveText('Notification preferences saved.');
    await expect(page.getByRole('main')).toHaveAttribute('data-view', 'support');
    await expect(modal).toBeVisible();
    await expect(modal.getByLabel('Subject')).toHaveValue('Unrelated unsent question');
    await expect(modal.locator('textarea')).toHaveValue('Do not replace my current work.');
    expect((await account.workspace()).cases).toEqual([]);
  } finally {
    releaseResponse();
    await page.unroute(url);
  }
});

test('refund cannot earn success commission or request a second buyer payment', async ({
  page,
  context,
  exchange,
}) => {
  test.setTimeout(60000);
  const { id, buyer, admin, provider } = await proposed(exchange);
  await provider('PROVIDER_ACCEPTED');
  await provider('PROVIDER_FUNDED', {
    amountPence: 31348,
    currency: 'GBP',
    cleared: true,
    protected: true,
    payerRegistryId: 'QA-BUYER',
  });
  await admin.ok('REQUEST_REFUND', {
    dealId: id,
    reason: 'Synthetic eligibility check failed before any delivery.',
  });
  expect((await buyer.workspace()).deals[0].status).toBe('REFUND_PENDING');
  await exchange.signInPage(context, 'buyer');
  await openPrivate(page, exchange, 'deal/' + id);
  await viewportMatrix(page, 'refund-pending');
  await provider('PROVIDER_REFUNDED', {
    currency: 'GBP',
    refundedPence: 30750,
    providerChargePence: 598,
    payerRegistryId: 'QA-BUYER',
  });
  const w = await buyer.workspace();
  expect(w.deals[0].status).toBe('REFUNDED');
  expect(w.documents.some(d => d.kind === 'receipt')).toBe(false);
  expect(w.documents.some(d => d.kind === 'feeStatement')).toBe(false);
  const refund = w.documents.find(d => d.kind === 'refund');
  expect(refund).toBeTruthy();
  const record = await buyer.ctx.get(prefix + '/documents/' + refund.id);
  expect(record.status()).toBe(200);
  expect(await record.text()).toContain('"marketplaceSuccessFeePence": 0');
  const outsider = await exchange.client('third');
  expect((await outsider.ctx.get(prefix + '/documents/' + refund.id)).status()).toBe(404);
  const finance = await exchange.client('finance');
  const summary = (await finance.workspace()).financeTransactions.find(d => d.id === id);
  expect(summary).toBeTruthy();
  expect(summary.settlement?.commissionReceivedPence || 0).toBe(0);
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Check status', exact: true }).click();
  await expect(main).toContainText(/refund completed|refunded/i);
  await expect(main).toContainText('£307.50');
  await expect(main).not.toContainText(/Your total to fund|Buyer total to fund/i);
  await viewportMatrix(page, 'refund-completed');
});
test('misdirected provider amount holds deal; no protected funding, release or receipt', async ({
  page,
  context,
  exchange,
}) => {
  const { id, buyer, admin, provider } = await proposed(exchange);
  await provider('PROVIDER_ACCEPTED');
  await provider('PROVIDER_FUNDED', {
    amountPence: 31347,
    currency: 'GBP',
    cleared: true,
    protected: true,
    payerRegistryId: 'QA-BUYER',
  });
  const w = await buyer.workspace();
  expect(w.deals[0].status).toBe('RECONCILIATION_REQUIRED');
  expect(w.documents.some(d => d.kind === 'receipt')).toBe(false);
  expect(
    (
      await admin.command('RECHECK_HOLDING', {
        dealId: id,
        reference: 'QA-NOT-FUNDED',
        quantityHalfUnits: 2,
      })
    ).status
  ).toBe(409);
  await exchange.signInPage(context, 'buyer');
  const main = await openPrivate(page, exchange, 'deal/' + id);
  await expect(main).toContainText('£313.47');
  await expect(main).toContainText('£0.01');
  await expect(main).not.toContainText(/confirmed protected funding/i);
  await viewportMatrix(page, 'funding-mismatch');
});

for (const [who, destination, linkName] of [
  ['buyer', '/exchange', 'Continue to account security'],
  ['reviewer-a', '/exchange-admin', 'Sign in'],
]) {
  test(`browser: stale ${who} site session requires password and OTP before returning to Exchange`, async ({
    page,
    context,
    exchange,
  }) => {
    test.setTimeout(90000);
    if (who === 'buyer') await verified(exchange, who);
    const origin = exchange.origin;
    await exchange.signInPage(context, who, { stale: true });
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    ]);
    // Auth uses existing public imagery and optional social providers. Never
    // contact them when exercising this local synthetic flow.
    await page.route(
      url => url.origin !== origin,
      route => route.abort()
    );
    const challenges = [];
    const verificationPosts = [];
    page.on('request', req => {
      if (new URL(req.url()).pathname === '/api/v1/auth/login-2fa') {
        verificationPosts.push(req.postDataJSON());
      }
    });
    const session = () => page.request.get(origin + prefix + '/session');
    expect((await session()).status()).toBe(403);
    await page.goto(origin + destination + '#overview');
    await page.getByRole('main').getByRole('link', { name: linkName, exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/auth\\?redirect=.*reauth=exchange'));
    await expect(page.locator('#login-status')).toContainText(
      'Sign in again with your authenticator'
    );
    const login = page.locator('#login-form');
    const challenge = page.locator('#login-twofactor-form');
    const start = async () => {
      await login.locator('#login-email').fill(who + '@qa.invalid');
      await login.locator('#login-password').fill('SyntheticQA42!password');
      const response = page.waitForResponse(
        res => new URL(res.url()).pathname === '/api/v1/auth/login'
      );
      await login.locator('[type=submit]').click();
      challenges.push((await (await response).json()).tempToken);
      await expect(challenge).toBeVisible();
      await expect(login).not.toBeVisible();
      await expect(challenge.getByRole('heading', { name: 'Secure your account' })).toBeVisible();
      await expect(challenge.getByRole('button', { name: 'Verify and continue' })).toBeVisible();
    };
    await start();
    expect((await session()).status()).toBe(403);
    await challenge.locator('#login-twofactor-code').fill('012345');
    await challenge.locator('[type=submit]').click();
    await expect(challenge.locator('#login-twofactor-status')).toContainText(
      'Invalid fixture code'
    );
    expect((await session()).status()).toBe(403);
    await challenge.locator('#login-twofactor-restart').click();
    await expect(login).toBeVisible();
    await start();
    expect(challenges[1]).not.toBe(challenges[0]);
    await challenge.locator('#login-twofactor-code').fill('654321');
    await challenge.locator('[type=submit]').click();
    await expect(page).toHaveURL(origin + destination);
    expect((await session()).status()).toBe(200);
    expect(verificationPosts).toHaveLength(2);
    expect(verificationPosts[0]).toMatchObject({ token: '012345', tempToken: challenges[0] });
    expect(verificationPosts[1]).toMatchObject({ token: '654321', tempToken: challenges[1] });
    await expect(page.getByRole('main').locator('h1')).toHaveText(
      who === 'buyer' ? 'Exchange overview' : 'Exchange administration'
    );
  });
}

test('browser: new eligible account enrols an authenticator, then must freshly sign in with OTP', async ({
  page,
  context,
  exchange,
}) => {
  test.setTimeout(90000);
  const origin = exchange.origin;
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  const session = () => page.request.get(origin + prefix + '/session');
  await page.goto(origin + '/exchange#overview');
  await page.getByRole('main').getByRole('link', { name: 'Continue to sign in' }).click();
  await expect(page).toHaveURL(/\/auth\?redirect=%2Fexchange$/i);
  const login = page.locator('#login-form');
  const passwordLogin = async () => {
    await expect(login.locator('[type=submit]')).toBeEnabled({ timeout: 15000 });
    await login.locator('#login-email').fill('new-enrollee@qa.invalid');
    await login.locator('#login-password').fill('SyntheticQA42!password');
    const response = page.waitForResponse(
      res => new URL(res.url()).pathname === '/api/v1/auth/login'
    );
    await login.locator('[type=submit]').click();
    expect((await response).status()).toBe(200);
  };
  await passwordLogin();
  const enrolment = page.locator('#login-enrolment-form');
  await expect(enrolment).toBeVisible();
  expect((await session()).status()).toBe(403);
  await enrolment.locator('#login-enrolment-start').click();
  await expect(enrolment.locator('#login-enrolment-manual-key')).toContainText('JBSWY3DPEHPK3PXP');
  await expect(enrolment.locator('#login-enrolment-recovery-codes')).toContainText('a1b2c3d4');
  await expect(enrolment.locator('#login-enrolment-qr')).toBeVisible();
  await enrolment.locator('#login-enrolment-saved').check();
  await enrolment.locator('#login-enrolment-code').fill('123456');
  await enrolment.locator('[type=submit]').click();
  await expect(enrolment).not.toBeVisible();
  await expect(login).toBeVisible();
  await expect(page.locator('body')).not.toContainText('JBSWY3DPEHPK3PXP');
  await expect(page.locator('body')).not.toContainText('a1b2c3d4');
  expect((await session()).status()).toBe(403);
  expect(new URL(page.url()).pathname).toBe('/auth');
  await passwordLogin();
  const challenge = page.locator('#login-twofactor-form');
  await expect(challenge).toBeVisible();
  expect((await session()).status()).toBe(403);
  await challenge.locator('#login-twofactor-code').fill('654321');
  await challenge.locator('[type=submit]').click();
  await expect(page).toHaveURL(origin + '/exchange');
  expect((await session()).status()).toBe(200);
  // Site login plus a factor still does not imply approved organisation.
  await expect(page.getByRole('main')).toContainText(/verification required|verified access/i);
});

test('browser: delayed or missing auth script never submits credential fields as a GET URL', async ({
  browser,
  exchange,
}) => {
  const origin = exchange.origin;
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    ]);
    const page = await context.newPage();
    await page.route(
      url => url.origin !== origin,
      route => route.abort()
    );
    const requests = [];
    page.on('request', request => requests.push({ method: request.method(), url: request.url() }));
    await page.goto(origin + '/auth?redirect=%2Fexchange');
    const login = page.locator('#login-form');
    for (const id of [
      'login-form',
      'register-form',
      'login-twofactor-form',
      'login-enrolment-form',
      'exchange-reset-form',
    ]) {
      await expect(page.locator('#' + id)).toHaveAttribute('method', /post/i);
    }
    await expect(login.locator('[type=submit]')).toBeDisabled();
    await expect(login).toHaveAttribute('inert', '');
    await login.evaluate(form => {
      form.querySelector('#login-email').value = 'early-submit@qa.invalid';
      form.querySelector('#login-password').value = 'SyntheticNeverInURL42!';
      form.querySelector('#login-password').focus();
    });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(origin + '/auth?redirect=%2Fexchange');
    expect(
      requests.some(req => /early-submit|SyntheticNeverInURL42/i.test(decodeURIComponent(req.url)))
    ).toBe(false);
  } finally {
    await context.close();
  }
  const delayedContext = await browser.newContext();
  try {
    await delayedContext.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    ]);
    const page = await delayedContext.newPage();
    await page.route(
      url => url.origin !== origin,
      route => route.abort()
    );
    // Deliberately fail the shared handler script. A half-loaded document
    // must remain safe even if a native form submission is forced.
    await page.route(/\/assets\/js\/app\.js(?:\?|$)/, route => route.abort());
    await page.route(
      url => url.pathname === '/api/v1/auth/login',
      route => {
        if (route.request().method() === 'POST') return route.fulfill({ status: 204 });
        return route.continue();
      }
    );
    await page.goto(origin + '/auth?redirect=%2Fexchange');
    const login = page.locator('#login-form');
    await expect(login.locator('[type=submit]')).toBeDisabled();
    await expect(login).toHaveAttribute('inert', '');
    await login.evaluate(form => {
      form.querySelector('#login-email').value = 'early-submit@qa.invalid';
      form.querySelector('#login-password').value = 'SyntheticNeverInURL42!';
    });
    const nativeSubmission = page.waitForRequest(
      request => new URL(request.url()).pathname === '/api/v1/auth/login'
    );
    await login.evaluate(form => HTMLFormElement.prototype.submit.call(form));
    const request = await nativeSubmission;
    expect(request.method()).toBe('POST');
    expect(decodeURIComponent(request.url())).not.toMatch(/early-submit|SyntheticNeverInURL42/i);
  } finally {
    await delayedContext.close();
  }
});

test('browser: focused Exchange password recovery posts to shared authentication and ordinary login remains unchanged', async ({
  page,
  context,
  exchange,
}) => {
  test.setTimeout(90000);
  const origin = exchange.origin;
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  // Direct scoped target is the actual site authentication page, not an
  // inert Exchange-branded form or another identity system.
  await page.goto(origin + '/auth?redirect=%2Fexchange-admin');
  await expect(page.locator('html')).toHaveClass(/exchange-auth-mode/);
  await expect(page.locator('#login-form')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sign in to Exchange' })).toBeVisible();
  const feesLink = page.locator('.exchange-auth-navigation a[href="/exchange#fees"]');
  await expect(feesLink).toHaveCount(1);
  await expect(feesLink).toHaveAccessibleName('How it works & fees');
  await page.locator('#login-form [data-exchange-reset-link]').click();
  await expect(page).toHaveURL(origin + '/auth?redirect=%2Fexchange-admin&reset=exchange');
  const reset = page.locator('#exchange-reset-form');
  await expect(reset).toBeVisible();
  await expect(page.locator('#login-form')).not.toBeVisible();
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await assertNoHorizontalOverflow(page, 'Exchange reset ' + width);
  }
  await reset.locator('#exchange-reset-email').fill('not-found@qa.invalid');
  const posted = page.waitForRequest(req => new URL(req.url()).pathname === '/api/v1/auth/forgot');
  await reset.getByRole('button', { name: /reset/i }).click();
  const request = await posted;
  expect(request.method()).toBe('POST');
  expect(request.postDataJSON()).toEqual({ email: 'not-found@qa.invalid' });
  await expect(reset.locator('#exchange-reset-status')).toContainText(
    'If this email is registered'
  );
  expect((await page.request.get(origin + prefix + '/workspace')).status()).toBe(401);
  // A non-Exchange return target must still use ordinary NowTrades login.
  await page.goto(origin + '/auth?redirect=%2Fdashboard%2Fcustomer');
  await expect(page.locator('html')).not.toHaveClass(/exchange-auth-mode/);
  await expect(page.locator('#login-form')).toBeVisible();
  await expect(page.locator('#exchange-reset-form')).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
});

test('automated accessibility smoke on active member, financial and restricted staff screens', async ({
  browser,
  exchange,
}) => {
  test.setTimeout(120000);
  const { AxeBuilder } = require('@axe-core/playwright');
  await matched(exchange);
  const findings = [];
  for (const [persona, paths] of [
    [
      'buyer',
      [
        ['/exchange#landing', 'Heat pump credit exchange'],
        ['/exchange#buy', 'Request credits'],
        ['/exchange#matches', 'Find the credits you need.'],
        ['/exchange#preferences', 'Notification preferences'],
      ],
    ],
    [
      'reviewer-b',
      [
        ['/exchange-admin#overview', 'Exchange administration'],
        ['/exchange-admin#verification', 'Verification queue'],
      ],
    ],
  ]) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 975 },
      reducedMotion: 'reduce',
    });
    try {
      await exchange.signInPage(context, persona);
      const page = await context.newPage();
      for (const [path, expected] of paths) {
        await page.goto(exchange.origin + path);
        await expect(page.getByRole('main').locator('h1')).toHaveText(expected);
        await expect(page.getByRole('main')).not.toContainText('Checking access…');
        const result = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();
        for (const v of result.violations.filter(
          x => x.impact === 'critical' || x.impact === 'serious'
        ))
          findings.push({
            path,
            id: v.id,
            impact: v.impact,
            selectors: v.nodes.map(n => n.target.join(' ')),
          });
      }
    } finally {
      await context.close();
    }
  }
  expect(findings, 'automated WCAG A/AA serious/critical findings').toEqual([]);
});

test('browser: server expiry and verification remain authoritative despite a skewed device clock', async ({
  page,
  context,
  exchange,
}) => {
  const { id } = await matched(exchange, 2);
  await exchange.signInPage(context, 'buyer');
  await context.clock.setFixedTime(new Date('2027-08-01T12:00:00.000Z'));
  await page.goto(exchange.origin + '/exchange#matches');
  await expect(
    page.getByRole('main').getByRole('heading', { name: 'Find the credits you need.' })
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Review and accept offer' })).toBeVisible();
  await page.goto(exchange.origin + '/exchange#requests');
  await expect(page.getByRole('main').locator('tbody tr')).toContainText('Open');
  await page.goto(exchange.origin + '/exchange#verification');
  await expect(
    page.getByRole('main').getByRole('heading', { name: 'Verification & access' })
  ).toBeVisible();
  // The server knows the quote expired despite the device's earlier date.
  // It disappears from live matching; its reserved record remains reviewable.
  exchange.state.now = '2026-12-29T12:00:00.000Z';
  await context.clock.setFixedTime(new Date('2026-12-01T12:00:00.000Z'));
  await page.goto(exchange.origin + '/exchange#matches');
  await expect(page.getByRole('main')).toContainText('No matching offers yet');
  await expect(page.getByRole('link', { name: 'Review and accept offer' })).toHaveCount(0);
  await page.goto(exchange.origin + '/exchange#deal/' + encodeURIComponent(id));
  await expect(page.getByRole('button', { name: 'Review expired quote' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review and accept' })).toHaveCount(0);
  await viewportMatrix(page, 'expired-quote');
});

test('browser: Recent deals shows the five most recently updated real records, not the first five inserted', async ({
  page,
  context,
  exchange,
}) => {
  const { account: buyer } = await verified(exchange, 'buyer');
  const { account: seller, id: sellerOrg } = await verified(exchange, 'seller');
  const admin = await exchange.client('reviewer-b');
  await admin.ok('VERIFY_HOLDING', {
    orgId: sellerOrg,
    schemeYear: '2026/27',
    quantityHalfUnits: 12,
    reference: 'QA-RECENT-HOLDING',
  });
  const { result: buy } = await buyer.ok('CREATE_ORDER', orderData('buy', 12));
  const { result: sell } = await seller.ok('CREATE_ORDER', orderData('sell', 12));
  const deals = [];
  for (let index = 0; index < 6; index++) {
    exchange.state.now = new Date(Date.parse(fixedNow) + index * 60000).toISOString();
    const { result } = await admin.ok('MATCH', {
      buyOrderId: buy.id,
      sellOrderId: sell.id,
      quantityHalfUnits: 2,
      unitPricePence: 30000,
      escrowFeePence: 598,
    });
    deals.push(result.id);
  }
  exchange.state.now = new Date(Date.parse(fixedNow) + 7 * 60000).toISOString();
  await buyer.ok('COUNTER', { dealId: deals[0], termsVersion: 1, unitPricePence: 30500 });
  await exchange.signInPage(context, 'buyer');
  await page.goto(exchange.origin + '/exchange#overview');
  const panel = page
    .getByRole('main')
    .locator('section.panel')
    .filter({ has: page.getByRole('heading', { name: 'Recent deals' }) });
  const links = panel.getByRole('link', { name: 'View deal' });
  await expect(links).toHaveCount(5);
  expect(await links.evaluateAll(nodes => nodes.map(node => node.getAttribute('href')))).toEqual(
    [deals[0], deals[5], deals[4], deals[3], deals[2]].map(id => '#deal/' + encodeURIComponent(id))
  );
});

test('browser: participant navigation, forms, tables and account views fit all five supported widths', async ({
  browser,
  exchange,
}) => {
  test.setTimeout(120000);
  const { buyer, id, match } = await matched(exchange, 2000, 59232);
  const { result: pendingRequest } = await buyer.ok('CREATE_ORDER', orderData('buy', 4));
  await buyer.ok('SAVE_OFFER', { dealId: id, saved: true });
  const { result: opened } = await buyer.ok('OPEN_CASE', {
    dealId: id,
    subject: 'Synthetic viewport support case',
    message: 'Please review the sample offer.',
  });
  const buyOrder = match.buyOrderId;
  const sellOrder = match.sellOrderId;
  const contexts = [];
  const errors = [];
  try {
    const views = [
      [
        'buyer',
        [
          'landing',
          'fees',
          'overview',
          'matches',
          'saved',
          'requests',
          'requests/buy',
          'requests/sell',
          'order/' + buyOrder,
          'edit/' + pendingRequest.id,
          'buy',
          'sell',
          'deals',
          'deal/' + id,
          'documents',
          'verification',
          'profile',
          'team',
          'security',
          'preferences',
          'support',
          'case/' + opened.id,
        ],
      ],
      [
        'seller',
        [
          'overview',
          'matches',
          'requests/sell',
          'order/' + sellOrder,
          'sell',
          'deal/' + id,
          'verification',
        ],
      ],
      [
        'third',
        ['application', 'verification', 'team', 'support', 'profile', 'security', 'preferences'],
      ],
    ];
    for (const [who, routes] of views) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 975 } });
      contexts.push(context);
      await exchange.signInPage(context, who);
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      for (const route of routes) {
        const main = await openPrivate(page, exchange, route);
        await expect(main).not.toContainText('Workspace unavailable');
        if (route === 'order/' + buyOrder || route === 'order/' + sellOrder) {
          await expect(main.locator(`a[href="#deal/${id}"]`)).toBeVisible();
          await expect(main).toContainText(who === 'buyer' ? 'Seller #EX-' : 'Buyer #EX-');
        }
        if (route === 'case/' + opened.id) {
          await expect(main.locator('h1')).toHaveText(/^Support case DSP-[A-F0-9]{8}$/u);
        }
        await viewportMatrix(
          page,
          `${who}-${route.replace(/\/.+$/, route.startsWith('requests/') ? '-' + route.split('/')[1] : '-detail')}`
        );
      }
      if (who === 'buyer') {
        const main = await openPrivate(page, exchange, 'matches');
        await main.getByRole('button', { name: 'Make a private counteroffer' }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await viewportMatrix(page, 'buyer-counter-dialog');
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Notifications' }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await viewportMatrix(page, 'buyer-notifications-dialog');
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

test('browser: independently declined synthetic escrow displays no payment or commission and releases the lot', async ({
  exchange,
  page,
  context,
}) => {
  const { id, buyer, seller, provider } = await proposed(exchange);
  await provider('PROVIDER_DECLINED', {
    confirmedUnfunded: true,
    providerClosed: true,
    releaseAuthority: 'BOTH_PARTIES',
    closureReference: 'QA-DECLINED-CLOSURE',
  });
  const workspace = await buyer.workspace();
  expect(workspace.deals[0].status).toBe('PROVIDER_DECLINED');
  expect(workspace.orders[0].reservedHalfUnits).toBe(0);
  expect((await seller.workspace()).orders[0].reservedHalfUnits).toBe(0);
  expect(workspace.documents.some(d => d.kind === 'receipt')).toBe(false);
  await exchange.signInPage(context, 'buyer');
  const main = await openPrivate(page, exchange, 'deal/' + id);
  await expect(main).toContainText(/declined|could not proceed/i);
  await expect(main).not.toContainText(/Your total to fund|Buyer total to fund/i);
  await viewportMatrix(page, 'provider-declined');
});

test('browser: a disputed deal retains its reservation and shows a support pathway at all widths', async ({
  exchange,
  page,
  context,
}) => {
  const { id, buyer, admin } = await matched(exchange);
  await buyer.ok('DISPUTE', { dealId: id, reason: 'Synthetic independent investigation' });
  const workspace = await buyer.workspace();
  expect(workspace.deals[0].status).toBe('DISPUTED');
  expect(workspace.orders[0].reservedHalfUnits).toBe(2);
  const staff = await admin.workspace();
  expect(staff.deals.find(deal => deal.id === id).status).toBe('DISPUTED');
  await exchange.signInPage(context, 'buyer');
  const main = await openPrivate(page, exchange, 'deal/' + id);
  await expect(main).toContainText(/hold|dispute/i);
  await expect(main.getByRole('button', { name: 'Review and accept' })).toHaveCount(0);
  await viewportMatrix(page, 'disputed-deal');
});

test('browser: compact member table actions remain one line and tablet matches do not stretch empty panels', async ({
  browser,
  exchange,
}) => {
  await matched(exchange, 2000, 59232);
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await context.route(
      url => url.origin !== exchange.origin,
      route => route.abort()
    );
    await exchange.signInPage(context, 'buyer');
    const page = await context.newPage();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const route of ['overview', 'deals', 'documents']) {
        const main = await openPrivate(page, exchange, route);
        const actions = main.locator('table .btn.tiny');
        expect(await actions.count()).toBeGreaterThan(0);
        for (const action of await actions.all()) {
          const layout = await action.evaluate(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return {
              text: node.textContent.trim(),
              lines: [...range.getClientRects()].filter(rect => rect.width > 1).length,
              height: node.getBoundingClientRect().height,
            };
          });
          expect(layout.lines, layout.text).toBe(1);
          expect(layout.height, layout.text).toBeGreaterThanOrEqual(44);
          await action.scrollIntoViewIfNeeded();
          await expect(action).toBeInViewport();
        }
        await assertNoHorizontalOverflow(page, route);
      }
    }
    await page.setViewportSize({ width: 768, height: 900 });
    const matches = await openPrivate(page, exchange, 'matches');
    const panels = matches.locator('.split > .panel');
    const first = await panels.first().boundingBox();
    const last = await panels.last().boundingBox();
    expect(first.height).toBeLessThan(last.height);
    await assertNoHorizontalOverflow(page, 'matches tablet');
  } finally {
    await context.close();
  }
});

test('browser: tablet admin shows compact priority work and unbroken rule versions', async ({
  browser,
  exchange,
}) => {
  await matched(exchange);
  const context = await browser.newContext({
    viewport: { width: 768, height: 900 },
    serviceWorkers: 'block',
  });
  try {
    await context.route(
      url => url.origin !== exchange.origin,
      route => route.abort()
    );
    await exchange.signInPage(context, 'reviewer-a');
    const page = await context.newPage();
    await page.goto(exchange.origin + '/exchange-admin#overview');
    const main = page.getByRole('main');
    await expect(main.locator('h1')).toHaveText('Exchange administration');
    const priority = main
      .locator('.panel')
      .filter({ has: page.getByRole('heading', { name: 'Priority work' }) });
    await expect(priority).toBeVisible();
    expect((await priority.boundingBox()).height).toBeLessThan(250);
    await page.goto(exchange.origin + '/exchange-admin#rules');
    await expect(main.locator('h1')).toHaveText('Scheme rules');
    const version = main.locator('table a[href="#rules"]');
    await expect(version).toBeVisible();
    const rects = await version.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter(rect => rect.width > 1).length;
    });
    expect(rects).toBe(1);
    await assertNoHorizontalOverflow(page, 'admin rules tablet');
    await page.setViewportSize({ width: 1440, height: 900 });
    await assertNoHorizontalOverflow(page, 'admin rules desktop');
    await expect(version).toBeVisible();
  } finally {
    await context.close();
  }
});
