'use strict';

// Explicit opt-in: isolated localhost PostgreSQL only. This exercises the
// actual NowTrades app, password + TOTP login, persisted accounts and real
// PostgreSQL-backed Exchange router. Provider and registry records are
// synthetic and no external service is called.
const testLocal = process.env.EXCHANGE_TEST_REAL_APP === '1' ? test : test.skip;

testLocal(
  'full app: OTP sessions, verified private match, synthetic protected escrow and exact successful settlement with PostgreSQL',
  async () => {
    const databaseUrl = new URL(process.env.DATABASE_URL);
    expect(process.env.NODE_ENV).toBe('test');
    expect(process.env.CI).toBe('true');
    expect(process.env.E2E_MODE).toBe('full');
    expect(process.env.NOWTRADES_LOCAL_ACCEPTANCE).toBe('true');
    expect(databaseUrl.hostname).toBe('127.0.0.1');
    expect(databaseUrl.pathname).toBe('/nowtrades_e2e');
    const { randomUUID } = require('node:crypto');
    const request = require('supertest');
    const bcrypt = require('bcryptjs');
    const speakeasy = require('speakeasy');
    const jwt = require('jsonwebtoken');
    const { encrypt } = require('../../utils/encryption');
    const db = require('../../db');
    const dbUnified = require('../../db-unified');
    const { createStore } = require('../../services/exchange/store');
    const { ingestFixture } = require('../../services/exchange/sandbox-provider');
    const idPrefix = `exchange-real-${randomUUID().slice(0, 12)}`;
    const ids = {};
    const parties = ['buyer', 'seller', 'buyerSigner', 'sellerSigner', 'outsider'];
    const staff = ['review1', 'review2'];
    const all = [...parties, ...staff];
    for (const who of all) {
      ids[who] = `${idPrefix}-${who}`;
    }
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
    process.env.EXCHANGE_MODE = 'sandbox';
    process.env.EXCHANGE_SIMULATOR = 'enabled';
    process.env.EXCHANGE_SANDBOX_USER_IDS = parties.map(who => ids[who]).join(',');
    process.env.EXCHANGE_ADMIN_USER_IDS = staff.map(who => ids[who]).join(',');
    process.env.EXCHANGE_ADMIN_SCOPES = JSON.stringify(
      Object.fromEntries(staff.map(who => [ids[who], scopes]))
    );
    const fixtures = {};
    const sessions = {};
    const tokens = {};
    const email = who => `${ids[who].toLowerCase()}@example.invalid`;
    const price = 30000;
    const base = '/api/exchange/v1';
    await dbUnified.initializeDatabase();
    expect((await dbUnified.getStatus()).engine).toBe('postgresql');
    const app = require('../../server');
    try {
      // Exercise the actual application/template route, independently of the
      // hosted browser fixture's isolated asset server. Public entry is safe
      // and available without revealing the private synthetic workspace.
      const publicExchange = await request(app).get('/exchange-info');
      expect(publicExchange.status).toBe(200);
      expect(publicExchange.text).toMatch(
        /<h1 id="exchange-info-title">A private marketplace for <span>heat pump credits\.<\/span><\/h1>/u
      );
      expect(publicExchange.text).not.toContain('Synthetic buyer');
      const password = `${randomUUID()}!Q1`;
      for (const who of all) {
        let secret = speakeasy.generateSecret().base32;
        const newEnrollment = who === 'outsider';
        await dbUnified.insertOne('users', {
          id: ids[who],
          name: `Synthetic ${who}`,
          email: email(who),
          role: staff.includes(who) ? 'admin' : 'customer',
          verified: true,
          passwordHash: await bcrypt.hash(password, 4),
          twoFactorEnabled: !newEnrollment,
          ...(!newEnrollment ? { twoFactorSecret: encrypt(secret) } : {}),
          createdAt: new Date().toISOString(),
        });
        const a = request.agent(app);
        sessions[who] = a;
        let start = await a.post('/api/v1/auth/login').send({ email: email(who), password });
        if (newEnrollment) {
          expect(start.status).toBe(200);
          expect(start.body.ok).toBe(true);
          expect((await a.get(`${base}/session`)).status).toBe(403);
          const csrf = (await a.get('/api/v1/csrf-token')).body.csrfToken;
          const setup = await a.post('/api/v1/me/2fa/setup').set('X-CSRF-Token', csrf).send({});
          expect(setup.status).toBe(200);
          expect(setup.body.qrCode).toMatch(/^data:image\/png;base64,/);
          expect(setup.body.backupCodes).toHaveLength(10);
          secret = setup.body.manualKey;
          expect(secret).toMatch(/^[A-Z2-7=]+$/);
          const verified = await a
            .post('/api/v1/me/2fa/verify')
            .set('X-CSRF-Token', csrf)
            .send({
              token: speakeasy.totp({ secret, encoding: 'base32' }),
            });
          expect(verified.status).toBe(200);
          // Enabling an authenticator revokes the old password-only session;
          // it cannot stand in for a fresh password-and-OTP login.
          const revoked = await a.get(`${base}/session`);
          expect(revoked.status).toBe(401);
          expect(revoked.body.code).toBe('AUTH_REQUIRED');
          const recoveryChallenge = await a
            .post('/api/v1/auth/login')
            .send({ email: email(who), password });
          expect(recoveryChallenge.body.requires2FA).toBe(true);
          const recoveryCode = setup.body.backupCodes[0];
          const useRecovery = () =>
            request(app).post('/api/v1/auth/login-2fa').send({
              tempToken: recoveryChallenge.body.tempToken,
              backupCode: recoveryCode,
            });
          const attempts = await Promise.all([useRecovery(), useRecovery()]);
          expect(attempts.map(response => response.status).sort()).toEqual([200, 401]);
          const recovered = attempts.find(response => response.status === 200);
          const recoveryCookie = recovered.headers['set-cookie']
            .find(value => value.startsWith('token='))
            .split(';')[0];
          expect(
            (await request(app).get(`${base}/session`).set('Cookie', recoveryCookie)).status
          ).toBe(403);
          const afterRecovery = await dbUnified.findOne('users', { id: ids[who] });
          expect(afterRecovery.twoFactorBackupCodes).toHaveLength(9);
          start = await a.post('/api/v1/auth/login').send({ email: email(who), password });
        }
        fixtures[who] = secret;
        if (start.status !== 200 || !start.body.requires2FA) {
          throw Error('Password login challenge did not start');
        }
        // Unfinished challenge cannot be used as an authenticated session.
        const premature = await request(app)
          .get(`${base}/workspace`)
          .set('Cookie', `token=${start.body.tempToken}`);
        expect(premature.status).toBe(401);
        const done = await a.post('/api/v1/auth/login-2fa').send({
          tempToken: start.body.tempToken,
          token: speakeasy.totp({ secret, encoding: 'base32' }),
        });
        if (done.status !== 200) {
          throw Error(`Actual two-factor session failed ${done.status}`);
        }
        const cookie = done.headers['set-cookie'].find(v => v.startsWith('token='));
        const claim = jwt.verify(cookie.split(';')[0].slice(6), process.env.JWT_SECRET);
        expect(claim.amr).toContain('otp');
        const session = await a.get(`${base}/session`);
        if (session.status !== 200 || !session.body.authenticated) {
          throw Error(`Exchange session unavailable: ${JSON.stringify(session.body)}`);
        }
        tokens[who] = session.body.csrfToken;
      }
      expect((await sessions.buyer.get('/exchange')).status).toBe(200);
      expect((await sessions.buyer.get('/exchange-admin')).status).toBe(404);
      const adminPage = await sessions.review1.get('/exchange-admin');
      expect(adminPage.status).toBe(200);
      expect(adminPage.headers['cache-control']).toContain('no-store');
      const write = async (who, type, payload = {}) =>
        sessions[who]
          .post(`${base}/commands`)
          .set('X-CSRF-Token', tokens[who])
          .send({ type, payload, requestId: randomUUID() });
      const ok = async (...args) => {
        const r = await write(...args);
        if (r.status !== 200) {
          throw Error(`${args[1]}: ${r.status} ${JSON.stringify(r.body)}`);
        }
        return r.body;
      };
      const reg = who => `SIM-${ids[who]}`;
      const org = {};
      for (const who of ['buyer', 'seller']) {
        org[who] = (
          await ok(who, 'APPLY_ORG', {
            legalName: `Synthetic ${who}`,
            companyNumber: 'SIM-COMP',
            country: 'United Kingdom',
            representative: 'Synthetic Representative',
            jobTitle: 'Compliance officer',
            contactEmail: email(who),
            evidenceRef: 'SIM-EVIDENCE',
            registryId: reg(who),
            eligibility: who === 'buyer' ? 'participant' : 'certificateHolder',
            privacyConsent: true,
          })
        ).result.id;
        await ok('review1', 'SUBMIT_ORG_REVIEW', {
          orgId: org[who],
          reference: 'SIM-REVIEW',
          notes: 'Synthetic fixture independently checked.',
          legalChecked: true,
          eligibilityChecked: true,
          authorityChecked: true,
        });
        await ok('review2', 'VERIFY_ORG', {
          orgId: org[who],
          approved: true,
          reference: 'SIM-DECISION',
        });
        const signer = `${who}Signer`;
        const invitation = await ok(who, 'INVITE_MEMBER', {
          email: email(signer),
          role: 'signatory',
        });
        await ok(signer, 'ACCEPT_INVITE', { inviteId: invitation.result.id });
        await ok('review2', 'APPROVE_MEMBER', {
          inviteId: invitation.result.id,
          reference: 'SIM-APPROVAL',
        });
      }
      const order = { schemeYear: '2026/27', quantityHalfUnits: 2000, unitPricePence: price };
      await ok('review1', 'VERIFY_HOLDING', {
        orgId: org.seller,
        schemeYear: order.schemeYear,
        quantityHalfUnits: 2000,
        reference: 'SIM-HOLDING',
      });
      const buy = (await ok('buyer', 'CREATE_ORDER', { ...order, side: 'buy' })).result.id;
      const sell = (await ok('seller', 'CREATE_ORDER', { ...order, side: 'sell' })).result.id;
      const match = await ok('review1', 'MATCH', {
        buyOrderId: buy,
        sellOrderId: sell,
        quantityHalfUnits: 2000,
        unitPricePence: price,
        escrowFeePence: 59232,
      });
      const deal = (await sessions.buyer.get(`${base}/workspace`)).body.deals.find(
        d => d.id === match.result.id
      );
      expect(deal).toBeDefined();
      expect(deal.identities).toBeFalsy();
      expect(deal.quote.buyerTotalPence).toBe(30809232);
      expect((await sessions.outsider.get(`${base}/workspace`)).body.deals).toEqual([]);
      const terms = { dealId: deal.id, termsVersion: deal.termsVersion };
      await ok('buyer', 'ACCEPT_TERMS', terms);
      await ok('seller', 'ACCEPT_TERMS', terms);
      await ok('buyer', 'CONSENT_INTRO', terms);
      const consent = await ok('seller', 'CONSENT_INTRO', terms);
      const revealed = consent.workspace.deals.find(d => d.id === deal.id);
      for (const who of ['buyerSigner', 'sellerSigner']) {
        await ok(who, 'SIGN_CONTRACT', { ...terms, contractHash: revealed.contract.documentHash });
      }
      for (const who of ['buyerSigner', 'sellerSigner']) {
        await ok(who, 'ACCEPT_QUOTE', terms);
      }
      const opened = await ok('review1', 'OPEN_ESCROW', terms);
      const providerRef = opened.workspace.deals.find(d => d.id === deal.id).escrow.reference;
      // Local explicit fixture ingester, not an HTTP endpoint or payment provider.
      const provider = (type, fields = {}) =>
        ingestFixture(createStore(), {
          type,
          ...fields,
          mode: 'sandbox',
          dealId: deal.id,
          providerRef,
          idempotencyKey: randomUUID(),
        });
      await provider('PROVIDER_ACCEPTED');
      await provider('PROVIDER_FUNDED', {
        currency: 'GBP',
        amountPence: 30809232,
        payerRegistryId: reg('buyer'),
        cleared: true,
        protected: true,
      });
      await ok('review1', 'RECHECK_HOLDING', {
        dealId: deal.id,
        quantityHalfUnits: 2000,
        reference: 'SIM-RECHECK',
      });
      const evidence = {
        dealId: deal.id,
        registryReference: `SIM-OFFICIAL-${idPrefix}`,
        quantityHalfUnits: 2000,
        schemeYear: '2026/27',
        sellerRegistryId: reg('seller'),
        buyerRegistryId: reg('buyer'),
      };
      await ok('buyer', 'SUBMIT_EVIDENCE', { ...evidence, evidenceRef: 'SIM-BUYER-EVIDENCE' });
      await ok('seller', 'SUBMIT_EVIDENCE', { ...evidence, evidenceRef: 'SIM-SELLER-EVIDENCE' });
      await ok('review1', 'REVIEW_TRANSFER', { dealId: deal.id, reference: 'SIM-REVIEW-A' });
      await ok('review2', 'REVIEW_TRANSFER', { dealId: deal.id, reference: 'SIM-REVIEW-B' });
      await provider('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
      await provider('PROVIDER_SELLER_PAID', {
        currency: 'GBP',
        sellerPaidPence: 29250000,
        sellerRegistryId: reg('seller'),
      });
      const settlement = await provider('PROVIDER_SETTLED', {
        currency: 'GBP',
        commissionReceivedPence: 1500000,
        escrowFeePence: 59232,
        remittanceRef: `SIM-REMIT-${idPrefix}`,
      });
      expect(settlement.status).toBe('SETTLED');
      const final = (await sessions.buyer.get(`${base}/workspace`)).body;
      expect(final.deals.find(d => d.id === deal.id).status).toBe('SETTLED');
      const receipt = final.documents.find(d => d.kind === 'receipt');
      expect(receipt).toBeDefined();
      expect((await sessions.outsider.get(`${base}/documents/${receipt.id}`)).status).toBe(404);
      expect((await sessions.buyer.get(`${base}/documents/${receipt.id}`)).text).toContain(
        '1500000'
      );
      // A new store reading the actual isolated Postgres aggregate sees settlement.
      const persisted = await createStore().read();
      expect(
        persisted.domain.deals[deal.id] ||
          Object.values(persisted.domain.deals).find(d => d.id === deal.id)
      ).toMatchObject({ status: 'SETTLED' });
    } finally {
      for (const who of all) {
        await dbUnified.deleteMany('users', { id: ids[who] }).catch(() => {});
      }
      await db.close();
    }
  },
  120000
);
