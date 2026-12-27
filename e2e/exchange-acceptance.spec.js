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
      const state = { mode: 'sandbox' };
      const ephemeralStore = createMemoryStore();
      app.use(cookieParser());
      app.use(
        prefix,
        createExchangeRouter({
          getMode: () => state.mode,
          now: () => fixedNow,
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
            req.exchangeMfa = user.id !== 'no-mfa';
            next();
          },
        })
      );
      app.get('/exchange', (_req, res) => res.sendFile(path.join(publicDir, 'exchange.html')));
      app.get('/exchange/admin', (_req, res) =>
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
            { now: fixedNow }
          );
        },
        async signInPage(context, who) {
          await context.clock.setFixedTime(new Date(fixedNow));
          await context.addCookies([
            {
              name: 'qa_session',
              value: keys[who],
              url: origin,
              httpOnly: true,
              sameSite: 'Strict',
            },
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
  registryId: 'QA-' + who.toUpperCase(),
  eligibility: who === 'seller' ? 'certificateHolder' : 'participant',
  privacyConsent: true,
  contactEmail: who + '@qa.invalid',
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
  const {
    result: { id },
  } = await account.ok('APPLY_ORG', appData(who));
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
  const requestId = 'qa-repeat-application';
  const application = await buyer.ok('APPLY_ORG', appData('buyer'), { requestId });
  expect((await buyer.ok('APPLY_ORG', appData('buyer'), { requestId })).result.id).toBe(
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
      expect((await stranger.command('SAVE_OFFER', { dealId: id, saved: true })).status).not.toBe(
        200
      );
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
  expect((await buyer.command('CREATE_ORDER', orderData('buy'))).status).not.toBe(200);
  expect((await seller.workspace()).deals.find(d => d.id === id).status).toBe('COMPLIANCE_HOLD');
  await buyer.ok('OPEN_CASE', {
    dealId: id,
    subject: 'Outstanding deal',
    message: 'Synthetic support request about the protected deal.',
  });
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
    expect(
      (await invitee.command('SIGN_CONTRACT', { ...terms, contractHash: doc.documentHash })).status
    ).not.toBe(200);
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

async function openPrivate(page, exchange, route) {
  await page.goto(exchange.origin + '/exchange#' + route);
  const main = page.getByRole('main');
  await expect(main.locator('h1')).toHaveCount(1);
  return main;
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow, label + ': page horizontally overflows').toBeLessThanOrEqual(1);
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
  await expect(page.locator('#estimate')).toContainText('£116.25');
  await form.getByRole('button', { name: 'Create request' }).click();
  await expect.poll(async () => (await account.workspace()).orders.length).toBe(1);
  const [order] = (await account.workspace()).orders;
  expect(order.quantityHalfUnits).toBe(31);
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

test('browser: real private matches at four widths; match details, counter dialog and rendering stay accessible', async ({
  page,
  context,
  exchange,
}, testInfo) => {
  const { id } = await matched(exchange, 2000, 59232);
  await exchange.signInPage(context, 'buyer');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const width of [1440, 768, 390, 320]) {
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
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(trigger).toBeFocused();
  }
  await page.getByRole('link', { name: 'Review and accept offer' }).click();
  await expect(page).toHaveURL(new RegExp('#deal/' + id));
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
    await blocked.goto(exchange.origin + '/exchange/admin#verification/' + id);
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
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const route of [
        'overview',
        'verification',
        'verification/' + id,
        'deals',
        'disputes',
        'reconciliation',
        'commission',
        'rules',
        'audit',
        'access',
      ]) {
        await page.goto(exchange.origin + '/exchange/admin#' + route);
        const main = page.getByRole('main');
        await expect(main.locator('h1')).toHaveCount(1);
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
  await page.getByRole('main').getByRole('link', { name: 'How it works' }).click();
  const main = page.getByRole('main');
  await expect(main).toContainText('2.5%');
  await main.getByRole('link', { name: 'Request access' }).click();
  const first = main.locator('[data-form="application-1"]');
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
  await review.getByRole('checkbox').check();
  await review.getByRole('button', { name: 'Submit application' }).click();
  await expect.poll(async () => (await actor.workspace()).organisation?.status).toBe('PENDING');
  await page.reload();
  await expect(main).toContainText(/pending|Application received/i);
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
  for (const key of [
    'overview',
    'requests',
    'deals',
    'documents',
    'profile',
    'team',
    'security',
    'preferences',
    'support',
    'saved',
    'verification',
  ]) {
    const main = await openPrivate(page, exchange, key);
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
  await expect.poll(async () => (await account.workspace()).invitations.length).toBe(1);
  const inviteId = (await account.workspace()).invitations[0].id;
  await page.getByRole('main').getByRole('button', { name: 'Withdraw', exact: true }).click();
  await dialog.locator('button[type=submit]').click();
  await expect
    .poll(async () => (await account.workspace()).invitations[0].status)
    .toBe('withdrawn');
  const invited = await exchange.client('buyer-signatory');
  expect((await invited.command('ACCEPT_INVITE', { inviteId })).status).not.toBe(200);
  await openPrivate(page, exchange, 'support');
  await page.getByRole('main').getByRole('button', { name: 'Open support ticket' }).click();
  const f = dialog.locator('form');
  await f.locator('[name=subject]').fill('QA Help Request');
  await f.locator('textarea').fill('Test the private replies.');
  await f.getByRole('button', { name: 'Submit ticket' }).click();
  await expect.poll(async () => (await account.workspace()).cases.length).toBe(1);
  const ticket = (await account.workspace()).cases[0];
  await openPrivate(page, exchange, 'case/' + ticket.id);
  await expect(page.getByRole('main')).toContainText('Test the private replies.');
  const thread = page.getByRole('main').locator('form');
  await thread.locator('textarea').fill('QA Follow up');
  await thread.locator('button[type=submit]').click();
  await expect
    .poll(async () => (await account.workspace()).cases[0].messages.at(-1).message)
    .toBe('QA Follow up');
  await page.reload();
  await expect(page.getByRole('main')).toContainText('QA Follow up');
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
  await provider('PROVIDER_REFUNDED', {
    currency: 'GBP',
    refundedPence: 30750,
    providerChargePence: 598,
    payerRegistryId: 'QA-BUYER',
  });
  const w = await buyer.workspace();
  expect(w.deals[0].status).toBe('REFUNDED');
  expect(w.documents.some(d => d.kind === 'receipt')).toBe(false);
  const finance = await exchange.client('finance');
  const summary = (await finance.workspace()).financeTransactions.find(d => d.id === id);
  expect(summary).toBeTruthy();
  expect(summary.settlement?.commissionReceivedPence || 0).toBe(0);
  await exchange.signInPage(context, 'buyer');
  const main = await openPrivate(page, exchange, 'deal/' + id);
  await expect(main).toContainText(/refund completed|refunded/i);
  await expect(main).toContainText('£307.50');
  await expect(main).not.toContainText(/Your total to fund|Buyer total to fund/i);
});
test('misdirected provider amount holds deal; no protected funding, release or receipt', async ({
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
    ['buyer', ['/exchange#landing', '/exchange#buy', '/exchange#matches', '/exchange#preferences']],
    ['reviewer-b', ['/exchange/admin#overview', '/exchange/admin#verification']],
  ]) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 975 },
      reducedMotion: 'reduce',
    });
    try {
      await exchange.signInPage(context, persona);
      const page = await context.newPage();
      for (const path of paths) {
        await page.goto(exchange.origin + path);
        await expect(page.getByRole('main').locator('h1')).toBeVisible();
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
