'use strict';
const express = require('express'),
  request = require('supertest'),
  cookieParser = require('cookie-parser');
const { randomUUID } = require('crypto');
const { createStore, createMemoryStore } = require('../../services/exchange/store');
const { createExchangeRouter, getMode } = require('../../routes/exchange');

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
const fixed = '2026-12-27T20:00:00.000Z';
const ids = ['buyer', 'seller', 'outsider', 'signer', 'observer', 'sellerSigner'];
const admins = ['review1', 'review2', 'support'];
function setup() {
  let clock = fixed;
  const modifiedInvitees = new Map();
  const app = express(),
    store = createMemoryStore();
  const options = {
    getMode: () => 'sandbox',
    now: () => clock,
    store,
    memberUserIds: ids,
    adminUserIds: admins,
    lookupInvitee: async id => ({
      id,
      email: `${id.toLowerCase()}@example.invalid`,
      role: 'customer',
      verified: true,
      twoFactorEnabled: true,
      ...modifiedInvitees.get(id),
    }),
    adminScopes: { review1: scopes, review2: scopes, support: ['support'] },
    // Isolated harness only. No test header is recognised by the production router.
    authenticate: (req, res, next) => {
      const id = req.get('x-fixture-id');
      if (!id) {
        return res.sendStatus(401);
      }
      req.user = {
        id,
        email: `${id}@example.invalid`,
        role: admins.includes(id) ? 'admin' : 'customer',
      };
      req.exchangeMfa = req.get('x-fixture-mfa') !== 'no';
      next();
    },
  };
  app.use(cookieParser());
  app.use('/api/exchange/v1', createExchangeRouter(options));
  const base = '/api/exchange/v1';
  const get = (id, path = '/workspace') =>
    request(app)
      .get(base + path)
      .set('x-fixture-id', id);
  const token = '4'.repeat(64);
  const write = (id, type, payload = {}, requestId = randomUUID()) =>
    request(app)
      .post(`${base}/commands`)
      .set({
        'x-fixture-id': id,
        Cookie: `csrf=${token}`,
        'X-CSRF-Token': token,
      })
      .send({ type, payload, requestId });
  const ok = async (...args) => {
    const r = await write(...args);
    if (r.status !== 200) {
      throw Error(JSON.stringify(r.body));
    }
    return r.body;
  };
  const apply = async (id, eligibility = 'participant') =>
    (
      await ok(id, 'APPLY_ORG', {
        legalName: `Synthetic ${id}`,
        registryId: `SIM-${id}`,
        eligibility,
        privacyConsent: true,
      })
    ).result.id;
  const review = async orgId => {
    await ok('review1', 'SUBMIT_ORG_REVIEW', {
      orgId,
      reference: 'SIM-REVIEW',
      notes: 'Synthetic checked against fixture.',
      legalChecked: true,
      eligibilityChecked: true,
      authorityChecked: true,
    });
    await ok('review2', 'VERIFY_ORG', { orgId, approved: true, reference: 'SIM-DECISION' });
  };
  return {
    app,
    base,
    write,
    ok,
    get,
    apply,
    review,
    store,
    options,
    modifyInvitee: (id, patch) => modifiedInvitees.set(id, patch),
    setClock: value => {
      clock = value;
    },
  };
}
describe('Exchange sandbox API', () => {
  test('feature disabled by default and cannot be enabled with production environment', async () => {
    const save = [process.env.EXCHANGE_MODE, process.env.NODE_ENV];
    try {
      process.env.EXCHANGE_MODE = 'sandbox';
      process.env.NODE_ENV = 'production';
      expect(getMode()).toBe('disabled');
      delete process.env.EXCHANGE_MODE;
      process.env.NODE_ENV = 'development';
      expect(getMode()).toBe('disabled');
    } finally {
      for (const [i, k] of ['EXCHANGE_MODE', 'NODE_ENV'].entries()) {
        if (save[i] === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = save[i];
        }
      }
    }
    const app = express().use(createExchangeRouter({ getMode: () => 'disabled' }));
    expect((await request(app).get('/session')).body.mode).toBe('disabled');
    expect((await request(app).post('/commands')).status).toBe(503);
  });
  test('unadmitted accounts, missing MFA, foreign origin, missing CSRF, malformed bodies and live commands refused', async () => {
    const s = setup();
    expect((await s.get('not-allowed')).status).toBe(403);
    expect((await s.get('buyer').set('x-fixture-mfa', 'no')).body.code).toBe('MFA_REQUIRED');
    expect((await s.get('buyer', '/session')).body.csrfToken).toMatch(/^[0-9a-f]{64}$/);
    expect(
      (await s.write('buyer', 'UPDATE_PREFERENCES', { emailUpdates: true }).unset('X-CSRF-Token'))
        .body.code
    ).toBe('CSRF_REQUIRED');
    expect(
      (
        await s
          .write('buyer', 'UPDATE_PREFERENCES', { emailUpdates: true })
          .set('Origin', 'https://elsewhere.invalid')
      ).body.code
    ).toBe('INVALID_ORIGIN');
    expect((await s.write('buyer', 'APPLY_ORG', { role: 'admin' })).body.code).toBe(
      'INVALID_FIELDS'
    );
    expect((await s.write('review1', 'PROVIDER_SETTLED', {})).body.code).toBe('UNKNOWN_COMMAND');
    expect((await s.write('buyer', 'SUBMIT_ORG_REVIEW', {})).status).toBe(403);
    expect((await s.get('buyer')).body.deals).toEqual([]);
    expect((await s.get('buyer')).headers['cache-control']).toContain('no-store');
  });
  test('reviewer separation, organisation ownership, private documents and evidence is not public', async () => {
    const s = setup();
    const orgId = await s.apply('buyer');
    expect(
      (await s.write('review1', 'VERIFY_ORG', { orgId, approved: true, reference: 'SIM-v' })).body
        .code
    ).toBe('REVIEW_REQUIRED');
    await s.ok('review1', 'SUBMIT_ORG_REVIEW', {
      orgId,
      reference: 'SIM-A',
      notes: 'synthetic',
      legalChecked: true,
      eligibilityChecked: true,
      authorityChecked: true,
    });
    expect(
      (await s.write('review1', 'VERIFY_ORG', { orgId, approved: true, reference: 'SIM-B' })).status
    ).toBe(403);
    await s.ok('review2', 'VERIFY_ORG', { orgId, approved: true, reference: 'SIM-B' });
    const w = (await s.get('buyer')).body;
    expect(w.organisation.status).toBe('VERIFIED');
    expect((await s.get('outsider')).body.organisations).toEqual([]);
    expect((await s.get('support')).body.profiles).toBeUndefined();
    const url = `/documents/${w.documents[0].id}`;
    expect((await s.get('buyer', url)).text).toContain('Synthetic buyer');
    expect((await s.get('outsider', url)).status).toBe(404);
    expect((await s.get('support', url)).status).toBe(404);
  });
  test('idempotent replay is per actor, does not accept changes; cases private; docs immutable references', async () => {
    const s = setup();
    const cmd = { subject: 'Fixture enquiry', message: 'Synthetic note only.' },
      key = 'case-example';
    const first = await s.ok('buyer', 'OPEN_CASE', cmd, key),
      id = first.result.id;
    expect((await s.ok('buyer', 'OPEN_CASE', cmd, key)).result.id).toBe(id);
    expect((await s.write('buyer', 'OPEN_CASE', { ...cmd, subject: 'Other' }, key)).body.code).toBe(
      'IDEMPOTENCY_CONFLICT'
    );
    expect((await s.get('seller')).body.cases).toEqual([]);
    expect((await s.write('seller', 'REPLY_CASE', { caseId: id, message: 'test' })).status).toBe(
      404
    );
    await s.ok('support', 'REPLY_CASE', { caseId: id, message: 'Fixture reply' });
    await s.ok('support', 'CLOSE_CASE', { caseId: id, resolution: 'Answered.' });
    expect((await s.get('buyer')).body.cases[0].messages).toHaveLength(2);
    expect((await s.write('buyer', 'REPLY_CASE', { caseId: id, message: 'test' })).body.code).toBe(
      'CASE_CLOSED'
    );
  });
  test('applications, match, per-party counter/consent, separate signatory and no simulated release endpoint', async () => {
    const s = setup(),
      buyer = await s.apply('buyer'),
      seller = await s.apply('seller', 'certificateHolder');
    await s.review(buyer);
    await s.review(seller);
    const invite = await s.ok('buyer', 'INVITE_MEMBER', {
      email: 'signer@example.invalid',
      role: 'signatory',
    });
    expect(
      (await s.write('outsider', 'ACCEPT_INVITE', { inviteId: invite.result.id })).status
    ).toBe(404);
    await s.ok('signer', 'ACCEPT_INVITE', { inviteId: invite.result.id });
    expect((await s.get('signer')).body.actor.canSign).toBe(false);
    await s.ok('review2', 'APPROVE_MEMBER', {
      inviteId: invite.result.id,
      reference: 'SIM-APPOINTMENT',
    });
    expect((await s.get('signer')).body.actor.canSign).toBe(true);
    const p = { schemeYear: '2026/27', quantityHalfUnits: 2000, unitPricePence: 30000 };
    expect((await s.write('seller', 'CREATE_ORDER', { ...p, side: 'sell' })).status).not.toBe(200);
    await s.ok('review1', 'VERIFY_HOLDING', {
      orgId: seller,
      schemeYear: p.schemeYear,
      quantityHalfUnits: 2000,
      reference: 'SIM-HOLDING',
    });
    const bo = (await s.ok('buyer', 'CREATE_ORDER', { ...p, side: 'buy' })).result.id;
    const so = (await s.ok('seller', 'CREATE_ORDER', { ...p, side: 'sell' })).result.id;
    const matching = {
      buyOrderId: bo,
      sellOrderId: so,
      quantityHalfUnits: 2000,
      unitPricePence: 30000,
      escrowFeePence: 59232,
    };
    const result = await Promise.all([
      s.write('review1', 'MATCH', matching),
      s.write('review2', 'MATCH', matching),
    ]);
    expect(result.filter(r => r.status === 200)).toHaveLength(1);
    const deal = (await s.get('buyer')).body.deals[0],
      dealId = deal.id;
    expect(deal.identities).toBeFalsy();
    expect(deal.quote.buyerTotalPence).toBe(30809232);
    expect((await s.get('outsider')).body.deals).toHaveLength(0);
    const terms = { dealId, termsVersion: deal.termsVersion };
    expect((await s.write('outsider', 'ACCEPT_TERMS', terms)).status).not.toBe(200);
    await s.ok('buyer', 'ACCEPT_TERMS', terms);
    await s.ok('seller', 'ACCEPT_TERMS', terms);
    await s.ok('buyer', 'CONSENT_INTRO', terms);
    expect((await s.get('buyer')).body.deals[0].identities).toBeFalsy();
    const revealed = (await s.ok('seller', 'CONSENT_INTRO', terms)).workspace.deals[0];
    expect(revealed.identities.seller.legalName).toBe('Synthetic seller');
    expect(
      (await s.write('signer', 'SIGN_CONTRACT', { ...terms, contractHash: 'outdated' })).body.code
    ).toBe('STALE_CONTRACT');
    await s.ok('signer', 'SIGN_CONTRACT', {
      ...terms,
      contractHash: revealed.contract.documentHash,
    });
    expect(
      (
        await s.write('buyer', 'SIGN_CONTRACT', {
          ...terms,
          contractHash: revealed.contract.documentHash,
        })
      ).status
    ).toBe(403);
    expect((await s.write('review1', 'PROVIDER_FUNDED', { dealId })).status).toBe(400);
    const inviteSeller = await s.ok('seller', 'INVITE_MEMBER', {
      email: 'sellerSigner@example.invalid',
      role: 'signatory',
    });
    await s.ok('sellerSigner', 'ACCEPT_INVITE', { inviteId: inviteSeller.result.id });
    await s.ok('review2', 'APPROVE_MEMBER', {
      inviteId: inviteSeller.result.id,
      reference: 'SIM-AUTHORITY',
    });
    await s.ok('sellerSigner', 'SIGN_CONTRACT', {
      ...terms,
      contractHash: revealed.contract.documentHash,
    });
    await s.ok('signer', 'ACCEPT_QUOTE', terms);
    await s.ok('sellerSigner', 'ACCEPT_QUOTE', terms);
    const opened = await s.ok('review1', 'OPEN_ESCROW', terms);
    const providerRef = opened.workspace.deals[0].escrow.reference;
    const { ingestFixture } = require('../../services/exchange/sandbox-provider');
    const provider = (type, fields) =>
      ingestFixture(
        s.store,
        { type, ...fields, mode: 'sandbox', dealId, providerRef, idempotencyKey: randomUUID() },
        { now: fixed }
      );
    const prevMode = process.env.EXCHANGE_MODE,
      prevSim = process.env.EXCHANGE_SIMULATOR;
    try {
      process.env.EXCHANGE_MODE = 'sandbox';
      process.env.EXCHANGE_SIMULATOR = 'enabled';
      await provider('PROVIDER_ACCEPTED', {});
      await provider('PROVIDER_FUNDED', {
        currency: 'GBP',
        amountPence: 30809232,
        payerRegistryId: 'SIM-buyer',
        cleared: true,
        protected: true,
      });
      await s.ok('review1', 'RECHECK_HOLDING', {
        dealId,
        quantityHalfUnits: 2000,
        reference: 'SIM-RECHECK',
      });
      const ev = {
        dealId,
        registryReference: 'SIM-OFFICIAL',
        quantityHalfUnits: 2000,
        schemeYear: '2026/27',
        sellerRegistryId: 'SIM-seller',
        buyerRegistryId: 'SIM-buyer',
      };
      await s.ok('buyer', 'SUBMIT_EVIDENCE', { ...ev, evidenceRef: 'SIM-BUYER-EVIDENCE' });
      await s.ok('seller', 'SUBMIT_EVIDENCE', { ...ev, evidenceRef: 'SIM-SELLER-EVIDENCE' });
      await s.ok('review1', 'REVIEW_TRANSFER', { dealId, reference: 'SIM-REVIEW-A' });
      expect(
        (await s.write('review1', 'REVIEW_TRANSFER', { dealId, reference: 'SIM-REVIEW-CLONE' }))
          .status
      ).toBe(403);
      await s.ok('review2', 'REVIEW_TRANSFER', { dealId, reference: 'SIM-REVIEW-B' });
      await provider('PROVIDER_RELEASE_PENDING', { releaseAuthority: 'BOTH_PARTIES' });
      await provider('PROVIDER_SELLER_PAID', {
        currency: 'GBP',
        sellerPaidPence: 29250000,
        sellerRegistryId: 'SIM-seller',
      });
      await provider('PROVIDER_SETTLED', {
        currency: 'GBP',
        commissionReceivedPence: 1500000,
        escrowFeePence: 59232,
        remittanceRef: 'SIM-REMIT',
      });
      const settled = (await s.get('buyer')).body;
      expect(settled.deals[0].status).toBe('SETTLED');
      const receipt = settled.documents.find(d => d.kind === 'receipt');
      expect((await s.get('buyer', `/documents/${receipt.id}`)).text).toContain('1500000');
      expect((await s.get('outsider', `/documents/${receipt.id}`)).status).toBe(404);
    } finally {
      if (prevMode === undefined) {
        delete process.env.EXCHANGE_MODE;
      } else {
        process.env.EXCHANGE_MODE = prevMode;
      }
      if (prevSim === undefined) {
        delete process.env.EXCHANGE_SIMULATOR;
      } else {
        process.env.EXCHANGE_SIMULATOR = prevSim;
      }
    }
  });
  test('only trusted synthetic evidence bytes may be attached, restart or actor cannot widen scope, download audit persists', async () => {
    const s = setup();
    const sample = await s.get('buyer', '/document-samples/evidence.pdf');
    expect(sample.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(sample.body).subarray(0, 5).toString()).toBe('%PDF-');
    const base64 = Buffer.from(sample.body).toString('base64'),
      key = randomUUID();
    const payload = {
      fileName: 'fixture.pdf',
      mimeType: 'application/pdf',
      base64,
      purpose: 'application',
      requestId: key,
    };
    const upload = (id, value) =>
      request(s.app)
        .post(`${s.base}/documents`)
        .set({
          'x-fixture-id': id,
          Cookie: `csrf=${'a'.repeat(64)}`,
          'X-CSRF-Token': 'a'.repeat(64),
        })
        .send(value);
    expect(
      (
        await upload('buyer', {
          ...payload,
          base64: Buffer.from('untrusted content').toString('base64'),
        })
      ).body.code
    ).toBe('SYNTHETIC_FILE_REQUIRED');
    const created = await upload('buyer', payload);
    expect(created.status).toBe(200);
    const id = created.body.result.id;
    expect((await upload('buyer', payload)).body.result.id).toBe(id);
    const path = `/documents/${id}`;
    expect((await s.get('outsider', path)).status).toBe(404);
    expect((await s.get('support', path)).status).toBe(404);
    const own = await s.get('buyer', path);
    expect(Buffer.from(own.body)).toEqual(Buffer.from(sample.body));
    const evidence = await s.get('review1', path);
    expect(evidence.status).toBe(404);
    expect(
      (await s.get('review1')).body.supportAudit.some(
        v => v.type === 'DOCUMENT_DOWNLOADED' && v.resourceId === id
      )
    ).toBe(true);
    const another = await s.get('buyer', '/document-samples/evidence.png');
    expect(another.headers['content-type']).toContain('image/png');
    expect(
      (
        await s.write('outsider', 'APPLY_ORG', {
          legalName: 'Outsider',
          registryId: 'SIM-O',
          eligibility: 'participant',
          privacyConsent: true,
          evidenceRef: id,
        })
      ).status
    ).toBe(404);
    const ok = await s.ok('buyer', 'APPLY_ORG', {
      legalName: 'Applicant',
      registryId: 'SIM-A',
      eligibility: 'participant',
      privacyConsent: true,
      evidenceRef: id,
    });
    expect(ok.workspace.documents.some(d => d.id === id)).toBe(true);
    expect((await s.get('review1', path)).status).toBe(200);
  });
  test('a compliance hold is atomic with re-verification, as are order and export access revocation', async () => {
    const s = setup();
    const seller = await s.apply('seller', 'certificateHolder');
    await s.review(seller);
    await s.ok('review1', 'VERIFY_HOLDING', {
      orgId: seller,
      schemeYear: '2026/27',
      quantityHalfUnits: 10,
      reference: 'SIM-OPEN',
    });
    const doc = (await s.get('seller')).body.documents.find(d => d.kind === 'balance');
    expect((await s.get('seller', `/documents/${doc.id}`)).status).toBe(200);
    await s.ok('review2', 'HOLD_ORG', { orgId: seller, reason: 'Synthetic recheck' });
    expect((await s.get('seller', `/documents/${doc.id}`)).status).toBe(404);
    expect(
      (
        await s.write('seller', 'CREATE_ORDER', {
          side: 'sell',
          schemeYear: '2026/27',
          quantityHalfUnits: 1,
          unitPricePence: 30000,
        })
      ).status
    ).not.toBe(200);
  });
  test('trusted sandbox provider fixture rejects live or untyped events and is not reachable over HTTP', async () => {
    const { ingestFixture } = require('../../services/exchange/sandbox-provider'),
      s = setup(),
      prior = process.env.EXCHANGE_SIMULATOR;
    const mode = process.env.EXCHANGE_MODE;
    try {
      delete process.env.EXCHANGE_SIMULATOR;
      await expect(ingestFixture(s.store, {})).rejects.toThrow('explicitly');
      process.env.EXCHANGE_SIMULATOR = 'enabled';
      process.env.EXCHANGE_MODE = 'sandbox';
      await expect(
        ingestFixture(s.store, { type: 'PROVIDER_ACCEPTED', mode: 'live' })
      ).rejects.toThrow('typed');
      expect((await s.write('review1', 'PROVIDER_SETTLED', {})).body.code).toBe('UNKNOWN_COMMAND');
    } finally {
      if (prior === undefined) {
        delete process.env.EXCHANGE_SIMULATOR;
      } else {
        process.env.EXCHANGE_SIMULATOR = prior;
      }
      if (mode === undefined) {
        delete process.env.EXCHANGE_MODE;
      } else {
        process.env.EXCHANGE_MODE = mode;
      }
    }
  });
  test('sandbox outage controls suspend dependent operations and leave support available', async () => {
    const s = setup(),
      p = 'EXCHANGE_SANDBOX_PROVIDER_PAUSED',
      r = 'EXCHANGE_SANDBOX_REGISTRY_PAUSED',
      before = [process.env[p], process.env[r]];
    try {
      process.env[p] = 'true';
      process.env[r] = 'true';
      const w = (await s.get('review1')).body;
      expect(w.integrationStatus).toEqual({ provider: 'unavailable', registry: 'unavailable' });
      expect(
        (await s.write('review1', 'OPEN_ESCROW', { dealId: 'fixture', termsVersion: 1 })).body.code
      ).toBe('PROVIDER_OUTAGE');
      expect(
        (
          await s.write('review1', 'VERIFY_HOLDING', {
            orgId: 'fixture',
            quantityHalfUnits: 2,
            schemeYear: '2026/27',
            reference: 'SIM',
          })
        ).body.code
      ).toBe('REGISTRY_OUTAGE');
      expect(
        (
          await s.write('buyer', 'OPEN_CASE', {
            subject: 'Temporary delay',
            message: 'Synthetic enquiry',
          })
        ).status
      ).toBe(200);
    } finally {
      for (const [i, k] of [p, r].entries()) {
        if (before[i] === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = before[i];
        }
      }
    }
  });
  test('application drafts persist privately and clear only on applicant discard or submission', async () => {
    const s = setup();
    const first = await s.ok('buyer', 'SAVE_APPLICATION_DRAFT', {
      legalName: 'Synthetic draft',
      contactEmail: 'partial@',
    });
    expect(first.workspace.applicationDraft).toEqual({
      legalName: 'Synthetic draft',
      contactEmail: 'partial@',
    });
    await s.ok('buyer', 'SAVE_APPLICATION_DRAFT', {
      country: 'GB',
      contactEmail: 'simulation@example.invalid',
    });
    expect((await s.get('buyer')).body.applicationDraft).toMatchObject({
      legalName: 'Synthetic draft',
      contactEmail: 'simulation@example.invalid',
      country: 'GB',
    });
    for (const id of ['seller', 'review1', 'support']) {
      expect((await s.get(id)).body.applicationDraft).toBeNull();
    }
    expect((await s.write('buyer', 'SAVE_APPLICATION_DRAFT', { role: 'admin' })).status).toBe(400);
    expect(
      (await s.write('review1', 'SAVE_APPLICATION_DRAFT', { legalName: 'staff draft' })).status
    ).toBe(403);
    await s.ok('buyer', 'DISCARD_APPLICATION_DRAFT', {});
    expect((await s.get('buyer')).body.applicationDraft).toBeNull();
    await s.ok('buyer', 'SAVE_APPLICATION_DRAFT', { legalName: 'A final draft' });
    await s.apply('buyer');
    expect((await s.get('buyer')).body.applicationDraft).toBeNull();
    expect(
      (await s.write('buyer', 'SAVE_APPLICATION_DRAFT', { legalName: 'Second registration' }))
        .status
    ).toBe(403);
  });
  test('seven day invitation expiration and owner withdrawal prevent all late approvals', async () => {
    const s = setup(),
      org = await s.apply('buyer');
    await s.review(org);
    const make = async email =>
      (await s.ok('buyer', 'INVITE_MEMBER', { email, role: 'signatory' })).result.id;
    const one = await make('signer@example.invalid');
    expect((await s.get('buyer')).body.invitations[0].expiresAt).toBe('2027-01-03T20:00:00.000Z');
    expect((await s.write('outsider', 'WITHDRAW_INVITE', { inviteId: one })).status).toBe(403);
    await s.ok('signer', 'ACCEPT_INVITE', { inviteId: one });
    await s.ok('buyer', 'WITHDRAW_INVITE', { inviteId: one });
    expect(
      (await s.write('review2', 'APPROVE_MEMBER', { inviteId: one, reference: 'SIM-APPROVAL' }))
        .status
    ).toBe(404);
    const two = await make('signer@example.invalid');
    await s.ok('signer', 'ACCEPT_INVITE', { inviteId: two });
    const three = await make('observer@example.invalid');
    s.setClock('2027-01-03T20:00:00.000Z');
    expect((await s.get('buyer')).body.invitations.find(v => v.id === two).status).toBe('expired');
    expect(
      (await s.write('review2', 'APPROVE_MEMBER', { inviteId: two, reference: 'SIM-LATE' })).body
        .code
    ).toBe('INVITATION_EXPIRED');
    expect((await s.write('observer', 'ACCEPT_INVITE', { inviteId: three })).body.code).toBe(
      'INVITATION_EXPIRED'
    );
    expect((await s.get('signer')).body.actor.orgId).toBeNull();
    const fresh = await make('signer@example.invalid');
    expect(fresh).not.toBe(two);
    await s.ok('signer', 'ACCEPT_INVITE', { inviteId: fresh });
    s.modifyInvitee('signer', { email: 'new-address@example.invalid' });
    expect(
      (await s.write('review2', 'APPROVE_MEMBER', { inviteId: fresh, reference: 'SIM-STALE' })).body
        .code
    ).toBe('INVITEE_RECHECK_REQUIRED');
    s.modifyInvitee('signer', { suspended: true });
    expect(
      (await s.write('review2', 'APPROVE_MEMBER', { inviteId: fresh, reference: 'SIM-HOLD' })).body
        .code
    ).toBe('INVITEE_RECHECK_REQUIRED');
    s.modifyInvitee('signer', { twoFactorEnabled: false });
    expect(
      (await s.write('review2', 'APPROVE_MEMBER', { inviteId: fresh, reference: 'SIM-MFA' })).body
        .code
    ).toBe('INVITEE_RECHECK_REQUIRED');
    s.modifyInvitee('signer', {});
    await s.ok('review2', 'APPROVE_MEMBER', { inviteId: fresh, reference: 'SIM-FRESH' });
    expect((await s.get('signer')).body.actor.canSign).toBe(true);
    const team = (await s.get('buyer')).body.teamMembers;
    expect(team).toHaveLength(2);
    expect(team.find(v => v.self).role).toBe('owner');
    expect(team.find(v => !v.self)).toMatchObject({ canSign: true, role: 'signatory' });
    expect((await s.get('outsider')).body.teamMembers).toEqual([]);
    expect((await s.write('buyer', 'WITHDRAW_INVITE', { inviteId: fresh })).status).toBe(409);
  });
  test('notification preferences are optional per identity, boolean validated, and cannot disable critical notices', async () => {
    const s = setup(),
      defaults = {
        emailUpdates: false,
        dealUpdates: false,
        supportUpdates: false,
        deadlineUpdates: false,
      };
    expect((await s.get('buyer')).body.preferences).toEqual(defaults);
    await s.ok('buyer', 'UPDATE_PREFERENCES', {
      emailUpdates: true,
      dealUpdates: true,
      supportUpdates: false,
    });
    await s.ok('buyer', 'UPDATE_PREFERENCES', { deadlineUpdates: true });
    expect((await s.get('buyer')).body.preferences).toEqual({
      ...defaults,
      emailUpdates: true,
      dealUpdates: true,
      deadlineUpdates: true,
    });
    expect((await s.get('seller')).body.preferences).toEqual(defaults);
    expect((await s.write('buyer', 'UPDATE_PREFERENCES', { supportUpdates: 'yes' })).status).toBe(
      400
    );
    expect((await s.write('buyer', 'UPDATE_PREFERENCES', { criticalUpdates: false })).status).toBe(
      400
    );
  });
  test('durable store replays transform on CAS conflict, coalesces initialisation, never falls back on failure', async () => {
    let document,
      conflict = true;
    const c = {
      findOne: async () => (document ? structuredClone(document) : null),
      insertIfAbsent: async (_f, v) => ({ document: structuredClone((document ||= v)) }),
      updateOne: async (f, u) => {
        if (conflict) {
          conflict = false;
          document.seq++;
          document.data.extras.concurrent = true;
          return { matchedCount: 0 };
        }
        if (document.seq !== f.seq) {
          return { matchedCount: 0 };
        }
        document = { ...document, seq: document.seq + 1, data: u.$set.data };
        return { matchedCount: 1 };
      },
    };
    const a = createStore(async () => c),
      b = createStore(async () => c);
    let attempts = 0;
    await a.change(data => {
      attempts++;
      return { data: { ...data, extras: { ...data.extras, n: 1 } }, result: 1 };
    });
    expect(attempts).toBe(2);
    expect((await b.read()).extras).toMatchObject({ concurrent: true, n: 1 });
    await expect(
      createStore(async () => {
        throw Error('offline');
      }).read()
    ).rejects.toMatchObject({ status: 503 });
  });
});
