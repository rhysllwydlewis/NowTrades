'use strict';

/**
 * Admin Partners: the list is built from a handful of reads (not one per partner), a points
 * adjustment is capped and cannot leave a negative balance, and every status, payout and
 * credit change is written to the audit log.
 */

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, res, next) => {
    req.user = { id: 'admin-1', email: 'admin@example.com', role: 'admin' };
    next();
  },
  roleRequired: () => (req, res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (req, res, next) => next() }));
jest.mock('../../middleware/audit', () => ({
  auditLog: jest.fn().mockResolvedValue({}),
}));
jest.mock('../../db-unified', () => ({
  read: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn(),
  insertOne: jest.fn(),
  updateOne: jest.fn(),
  withTransaction: jest.fn(async work => work()),
}));
jest.mock('../../store', () => ({ uid: jest.fn(prefix => `${prefix}_new`) }));
jest.mock('../../utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('../../services/partnerService', () => {
  const actual = jest.requireActual('../../services/partnerService');
  return {
    ...actual,
    listPartners: jest.fn(),
    getPartnerById: jest.fn(),
    getBalance: jest.fn(),
    setPartnerStatus: jest.fn(),
    applyAdminAdjustment: jest.fn(),
  };
});

const express = require('express');
const request = require('supertest');
const dbUnified = require('../../db-unified');
const { auditLog } = require('../../middleware/audit');
const partnerService = require('../../services/partnerService');
const { AUDIT_ACTIONS } = require('../../middleware/audit-actions');

const router = require('../../routes/admin-partner');

const app = express();
app.use(express.json());
app.use('/api/admin/partners', router);

const HOUR = 3600000;
const long = (hours = 24 * 60) => new Date(Date.now() - hours * HOUR).toISOString();

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /api/admin/partners', () => {
  const partners = [
    { id: 'p1', userId: 'u1', refCode: 'AAA', status: 'active', createdAt: long() },
    { id: 'p2', userId: 'u2', refCode: 'BBB', status: 'active', createdAt: long() },
    { id: 'p3', userId: 'gone', refCode: 'CCC', status: 'active', createdAt: long() },
    { id: 'p4', userId: 'u1', refCode: 'DDD', status: 'deleted', createdAt: long() },
  ];
  const users = [
    { id: 'u1', name: 'Ada', email: 'ada@example.com' },
    { id: 'u2', name: 'Bo', email: 'bo@example.com', company: 'Bo Roofing' },
  ];
  const transactions = [
    { partnerId: 'p1', type: 'PACKAGE_BONUS', amount: 100, createdAt: long() },
    { partnerId: 'p1', type: 'ADJUSTMENT', amount: -30, createdAt: long() },
    { partnerId: 'p2', type: 'SUBSCRIPTION_BONUS', amount: 50, createdAt: long() },
    {
      partnerId: 'p1',
      type: 'REFERRAL_SIGNUP_BONUS',
      amount: 500,
      reversedAt: long(),
      reversalMode: 'void_pending',
      createdAt: long(),
    },
  ];
  const referrals = [
    { partnerId: 'p1', packageQualified: true },
    { partnerId: 'p1', packageQualified: false, subscriptionQualified: false },
    { partnerId: 'p2', subscriptionQualified: true },
  ];

  beforeEach(() => {
    partnerService.listPartners.mockResolvedValue(partners);
    dbUnified.read.mockImplementation(async collection => {
      const data = {
        users,
        partner_credit_transactions: transactions,
        partner_referrals: referrals,
      };
      return data[collection] || [];
    });
  });

  it('reads each collection once however many partners there are', async () => {
    await request(app).get('/api/admin/partners').expect(200);
    const collections = dbUnified.read.mock.calls.map(call => call[0]).sort();
    expect(collections).toEqual(['partner_credit_transactions', 'partner_referrals', 'users']);
    // strict, so a database outage is an error and not an empty (or stale) balance
    for (const [, options] of dbUnified.read.mock.calls) {
      expect(options).toEqual({ throwOnError: true, requireCurrent: true });
    }
    expect(dbUnified.find).not.toHaveBeenCalled();
    expect(partnerService.getBalance).not.toHaveBeenCalled();
  });

  it('gives each partner their own balance and referral counts', async () => {
    const res = await request(app).get('/api/admin/partners').expect(200);
    const byId = Object.fromEntries(res.body.items.map(item => [item.id, item]));
    expect(byId.p1.credits.balance).toBe(70);
    expect(byId.p1.credits.packageBonusTotal).toBe(100);
    expect(byId.p1.credits.totalEarned).toBe(100);
    expect(byId.p1.referralCount).toBe(2);
    expect(byId.p1.qualifiedCount).toBe(1);
    expect(byId.p2.credits.balance).toBe(50);
    expect(byId.p2.credits.subscriptionBonusTotal).toBe(50);
    expect(byId.p2.qualifiedCount).toBe(1);
  });

  it('reports the same effective balance and earned totals in both list and detail from the same ledger', async () => {
    const actual = jest.requireActual('../../services/partnerService');
    partnerService.getPartnerById.mockResolvedValue(partners[0]);
    dbUnified.find.mockImplementation(async collection =>
      collection === 'partner_credit_transactions'
        ? transactions.filter(row => row.partnerId === 'p1')
        : []
    );
    partnerService.getBalance.mockImplementation(partnerId => actual.getBalance(partnerId));
    try {
      const listing = await request(app).get('/api/admin/partners').expect(200);
      const detail = await request(app).get('/api/admin/partners/p1').expect(200);
      expect(detail.body.credits).toMatchObject(
        listing.body.items.find(row => row.id === 'p1').credits
      );
      expect(detail.body.credits).toMatchObject({
        balance: 70,
        availableBalance: 70,
        maturingBalance: 0,
        totalEarned: 100,
        packageBonusTotal: 100,
        voidedPendingPoints: 500,
      });
    } finally {
      partnerService.getBalance.mockReset();
      dbUnified.find.mockReset();
    }
  });

  it('leaves out deleted partners and partners whose user is gone', async () => {
    const res = await request(app).get('/api/admin/partners').expect(200);
    expect(res.body.items.map(item => item.id).sort()).toEqual(['p1', 'p2']);
  });

  it('lists legacy records without inventing or repairing an ID or attributing unlinked credits', async () => {
    partnerService.listPartners.mockResolvedValue([
      { userId: 'u1', refCode: 'LEGACY', status: 'active' },
      ...partners,
    ]);
    const response = await request(app).get('/api/admin/partners').expect(200);
    const legacy = response.body.items.find(item => item.refCode === 'LEGACY');
    expect(legacy).toMatchObject({
      id: null,
      identityAvailable: false,
      credits: null,
      referralCount: null,
      qualifiedCount: null,
    });
    expect(dbUnified.updateOne).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
    expect(partnerService.listPartners).toHaveBeenCalledWith(
      { status: undefined },
      { throwOnError: true, requireCurrent: true }
    );
  });

  it.each(['Bo', ' BO ', 'bo@', 'roof', 'Bo Roofing', 'BBB', 'p2'])(
    'searches the joined partner record by %p without prefiltering on ref code',
    async search => {
      partnerService.listPartners.mockImplementation(async ({ status }) =>
        partners.filter(partner => !status || partner.status === status)
      );
      const res = await request(app)
        .get('/api/admin/partners')
        .query({ search, status: 'active' })
        .expect(200);
      expect(res.body.items.map(item => item.id)).toEqual(['p2']);
      expect(partnerService.listPartners).toHaveBeenCalledWith(
        { status: 'active' },
        { throwOnError: true, requireCurrent: true }
      );
      const excluded = await request(app)
        .get('/api/admin/partners')
        .query({ search, status: 'disabled' })
        .expect(200);
      expect(excluded.body.items).toEqual([]);
    }
  );
});

describe('GET /api/admin/partners/campaign-report', () => {
  it('filters the complete referral data before totals and keeps all three page scopes consistent', async () => {
    const referrals = Array.from({ length: 205 }, (_, index) => ({
      id: `fixture-${String(index).padStart(3, '0')}`,
      partnerId: `p${index % 30}`,
      supplierUserId: `s${index}`,
      source: 'fixture',
      campaign: `Campaign ${index % 30}`,
      supplierCreatedAt: new Date(Date.UTC(2027, 0, 1, 0, 0, 205 - index)).toISOString(),
    }));
    const partners = Array.from({ length: 30 }, (_, index) => ({
      id: `p${index}`,
      userId: `u${index}`,
      refCode: `CODE-${index}`,
    }));
    const users = [
      ...partners.map(partner => ({ id: partner.userId, name: partner.userId })),
      ...referrals.map((row, index) => ({
        id: row.supplierUserId,
        name: `Supplier ${index}`,
        company: index === 204 ? 'Oldest fixture trade' : 'Other trade',
      })),
    ];
    const data = { partner_referrals: referrals, partners, users, partner_credit_transactions: [] };
    dbUnified.read.mockImplementation(async collection => data[collection] || []);
    const first = await request(app).get('/api/admin/partners/campaign-report').expect(200);
    expect(first.body.totals).toMatchObject({
      referrals: 205,
      campaignCount: 30,
      partnerCount: 30,
    });
    expect(first.body.items).toHaveLength(25);
    expect(first.body.pagination).toMatchObject({
      referrals: { page: 1, total: 205, totalPages: 9 },
      campaigns: { page: 1, total: 30, totalPages: 2 },
      partners: { page: 1, total: 30, totalPages: 2 },
    });
    const ninth = await request(app)
      .get('/api/admin/partners/campaign-report?page=9&campaignPage=2&partnerPage=2')
      .expect(200);
    expect(ninth.body.items.at(-1).id).toBe('fixture-204');
    expect(ninth.body.items).toHaveLength(5);
    expect(ninth.body.campaignSummary).toHaveLength(5);
    expect(ninth.body.partnerSummary).toHaveLength(5);
    const found = await request(app)
      .get('/api/admin/partners/campaign-report')
      .query({ search: ' OLDEST FIXTURE ', page: 9 })
      .expect(200);
    expect(found.body.totals).toMatchObject({ referrals: 1, campaignCount: 1, partnerCount: 1 });
    expect(found.body.items.map(item => item.id)).toEqual(['fixture-204']);
    expect(found.body.pagination.referrals).toMatchObject({ page: 1, total: 1, totalPages: 1 });
    expect(found.body.campaignSummary[0].referrals).toBe(1);
    expect(found.body.partnerSummary[0].referrals).toBe(1);
    expect(
      dbUnified.read.mock.calls.every(
        ([, options]) => options?.throwOnError && options?.requireCurrent
      )
    ).toBe(true);
    dbUnified.read.mockRejectedValueOnce(new Error('unavailable'));
    await request(app).get('/api/admin/partners/campaign-report').expect(500);
  });
});

describe('POST /api/admin/partners/:id/credits', () => {
  const requestId = '44444444-4444-4444-8444-444444444444';
  const otherId = '55555555-5555-4555-8555-555555555555';
  const post = body =>
    request(app)
      .post('/api/admin/partners/p1/credits')
      .send({ requestId, ...body });
  let fixtures;
  let tail;
  const strict = { throwOnError: true, requireCurrent: true };

  beforeEach(() => {
    fixtures = {
      partners: [{ id: 'p1', refCode: 'AAA', status: 'active' }],
      partner_credit_transactions: [
        { id: 'seed', partnerId: 'p1', type: 'ADJUSTMENT', amount: 100 },
      ],
      audit_logs: [],
    };
    tail = Promise.resolve();
    dbUnified.find.mockImplementation(async (collection, filter, options) => {
      expect(options).toEqual(strict);
      return structuredClone(
        (fixtures[collection] || []).filter(row =>
          Object.entries(filter).every(([key, value]) => row[key] === value)
        )
      );
    });
    dbUnified.findOne.mockImplementation(
      async (collection, filter, options) =>
        (await dbUnified.find(collection, filter, options))[0] || null
    );
    dbUnified.insertOne.mockImplementation(async (collection, row, options) => {
      expect(options).toEqual(strict);
      fixtures[collection].push(structuredClone(row));
      return row;
    });
    dbUnified.withTransaction.mockImplementation((work, options) => {
      expect(options).toEqual({
        requireRollback: true,
        lockCollections: ['audit_logs', 'partner_credit_transactions', 'partners'],
      });
      const run = tail.then(async () => {
        const snapshot = structuredClone(fixtures);
        try {
          return await work();
        } catch (error) {
          fixtures = snapshot;
          throw error;
        }
      });
      tail = run.catch(() => {});
      return run;
    });
  });

  afterEach(() => {
    dbUnified.withTransaction.mockImplementation(async work => work());
  });

  it('applies one exact adjustment and records the attributable audit with balances', async () => {
    const res = await post({ amount: 50, notes: ' Goodwill ' }).expect(200);
    expect(res.body).toMatchObject({
      ok: true,
      requestId,
      partnerId: 'p1',
      balanceBefore: 100,
      balanceAfter: 150,
      replayed: false,
      transaction: { type: 'ADJUSTMENT', amount: 50 },
    });
    expect(fixtures.partner_credit_transactions).toHaveLength(2);
    expect(fixtures.audit_logs).toHaveLength(1);
    expect(fixtures.audit_logs[0]).toMatchObject({
      adminId: 'admin-1',
      action: AUDIT_ACTIONS.PARTNER_CREDITS_ADJUSTED,
      targetType: 'partner',
      targetId: 'p1',
      details: {
        amount: 50,
        balanceBefore: 100,
        balanceAfter: 150,
        notes: 'Goodwill',
        transactionId: res.body.transaction.id,
      },
    });
    expect(partnerService.getBalance).not.toHaveBeenCalled();
  });

  it.each([10001, -10001])('refuses %i because it is over the limit', async amount => {
    const res = await post({ amount, notes: 'Typo' }).expect(400);
    expect(res.body.error).toMatch(/cannot be more than 10,000/);
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
  });

  it('accepts exactly the limit without coercion', async () => {
    const res = await post({ amount: 10000, notes: 'Campaign prize' }).expect(200);
    expect(res.body.transaction.amount).toBe(10000);
  });

  it('rejects a deduction below zero and leaves no audit or ledger receipt', async () => {
    const res = await post({ amount: -101, notes: 'Clawback' }).expect(400);
    expect(res.body.error).toMatch(/below zero \(current balance 100 points\)/);
    expect(res.body.notApplied).toBe(true);
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
  });

  it('allows positive corrections to an already negative balance, and refuses further deductions', async () => {
    fixtures.partner_credit_transactions[0].amount = -100;
    const res = await post({ amount: 50, notes: 'Repay clawback' }).expect(200);
    expect(res.body.balanceAfter).toBe(-50);
    await post({ requestId: otherId, amount: -1, notes: 'More' }).expect(400);
  });

  it('allows a deduction to zero and counts a voided pending reward correctly', async () => {
    fixtures.partner_credit_transactions.push({
      id: 'void',
      partnerId: 'p1',
      type: 'PACKAGE_BONUS',
      amount: 500,
      reversedAt: '2026-01-01',
      reversalMode: 'void_pending',
    });
    const result = await post({ amount: -100, notes: 'Clawback' }).expect(200);
    expect(result.body.balanceBefore).toBe(100);
    expect(result.body.balanceAfter).toBe(0);
  });

  it.each([
    { amount: 0, notes: 'None' },
    { amount: '50', notes: 'None' },
    { amount: '1e3', notes: 'None' },
    { amount: 1.5, notes: 'None' },
    { amount: [5], notes: 'None' },
    { amount: true, notes: 'None' },
    { amount: null, notes: 'None' },
    { notes: 'None' },
    { amount: 5, notes: ' x ' },
    { amount: 5, notes: { text: 'fake' } },
    { amount: 5, notes: 'x'.repeat(501) },
    { requestId: 'invalid', amount: 5, notes: 'valid' },
  ])('refuses %j without coercion or any write', async body => {
    await post(body).expect(400);
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
  });

  it('404s for a partner that does not exist and refuses deleted records', async () => {
    fixtures.partners = [];
    await post({ amount: 5, notes: 'Hello' }).expect(404);
    fixtures.partners = [{ id: 'p1', status: 'deleted' }];
    await post({ amount: 5, notes: 'Hello' }).expect(400);
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
  });

  it('serializes concurrent deductions against persisted balance, not the previous UI balance', async () => {
    const results = await Promise.all([
      post({ amount: -70, notes: 'First adjustment' }),
      post({ requestId: otherId, amount: -70, notes: 'Other adjustment' }),
    ]);
    expect(results.map(row => row.status).sort()).toEqual([200, 400]);
    expect(fixtures.partner_credit_transactions).toHaveLength(2);
    expect(fixtures.audit_logs).toHaveLength(1);
    expect(results.find(row => row.status === 200).body.balanceAfter).toBe(30);
  });

  it('replays an identical request as the same receipt and refuses a conflicting request identity', async () => {
    const results = await Promise.all([
      post({ amount: 10, notes: 'Goodwill' }),
      post({ amount: 10, notes: 'Goodwill' }),
    ]);
    expect(results.map(row => row.status)).toEqual([200, 200]);
    expect(results.map(row => row.body.replayed).sort()).toEqual([false, true]);
    expect(results[0].body.transaction.id).toBe(results[1].body.transaction.id);
    await post({ amount: 11, notes: 'Goodwill' }).expect(409);
    await post({ amount: 10, notes: 'Different note' }).expect(409);
    expect(fixtures.partner_credit_transactions).toHaveLength(2);
    expect(fixtures.audit_logs).toHaveLength(1);
  });

  it('rolls back a missing audit receipt and retries the same request once', async () => {
    dbUnified.insertOne
      .mockImplementationOnce(async (collection, row) => {
        fixtures[collection].push(structuredClone(row));
        return row;
      })
      .mockResolvedValueOnce(null);
    const failed = await post({ amount: 10, notes: 'Goodwill' }).expect(503);
    expect(failed.body.notApplied).toBe(false);
    expect(fixtures.partner_credit_transactions).toHaveLength(1);
    expect(fixtures.audit_logs).toHaveLength(0);
    await post({ amount: 10, notes: 'Goodwill' }).expect(200);
    expect(fixtures.partner_credit_transactions).toHaveLength(2);
    expect(fixtures.audit_logs).toHaveLength(1);
  });
});

describe('PATCH /api/admin/partners/:id/status', () => {
  const patch = body => request(app).patch('/api/admin/partners/p1/status').send(body);

  const current = {
    id: 'p1',
    refCode: 'AAA',
    status: 'active',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const saved = { ...current, status: 'disabled', updatedAt: '2026-01-02T00:00:00.000Z' };
  beforeEach(() => {
    partnerService.getPartnerById.mockResolvedValue(current);
    partnerService.setPartnerStatus.mockResolvedValue(saved);
    auditLog.mockResolvedValue({});
  });

  it('records disabling a partner only after confirmed storage in a rollback transaction', async () => {
    const response = await patch({
      status: 'disabled',
      expectedStatus: 'active',
      expectedUpdatedAt: current.updatedAt,
    }).expect(200);
    expect(response.body).toMatchObject({
      ok: true,
      partnerId: 'p1',
      changed: true,
      status: 'disabled',
      updatedAt: saved.updatedAt,
    });
    expect(partnerService.setPartnerStatus).toHaveBeenCalledWith('p1', 'disabled', current);
    expect(dbUnified.withTransaction).toHaveBeenCalledWith(expect.any(Function), {
      requireRollback: true,
      lockCollections: ['partners', 'audit_logs'],
    });
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AUDIT_ACTIONS.PARTNER_STATUS_CHANGED,
        targetId: 'p1',
        details: { refCode: 'AAA', from: 'active', to: 'disabled' },
      })
    );
  });

  it('does not audit failed writes, mismatched confirmation or stale screen state', async () => {
    partnerService.setPartnerStatus.mockResolvedValueOnce(false).mockResolvedValueOnce(current);
    await patch({ status: 'disabled' }).expect(409);
    await patch({ status: 'disabled' }).expect(409);
    await patch({ status: 'disabled', expectedStatus: 'disabled' }).expect(409);
    expect(partnerService.setPartnerStatus).toHaveBeenCalledTimes(2);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('reports audit failure as unconfirmed rather than successful', async () => {
    auditLog.mockResolvedValueOnce(null);
    await patch({ status: 'disabled' }).expect(503);
  });

  it('same status is a no-op rather than an additional successful history entry', async () => {
    const response = await patch({ status: 'active' }).expect(200);
    expect(response.body).toMatchObject({ ok: true, changed: false, status: 'active' });
    expect(partnerService.setPartnerStatus).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('will not revive a deleted partner', async () => {
    partnerService.getPartnerById.mockResolvedValue({ id: 'p1', status: 'deleted' });
    await patch({ status: 'active' }).expect(400);
    expect(partnerService.setPartnerStatus).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('rejects a status that is not active or disabled', async () => {
    await patch({ status: 'banana' }).expect(400);
  });
});

describe('PATCH /api/admin/partners/payout-requests/:ticketId/status', () => {
  const patch = body =>
    request(app).patch('/api/admin/partners/payout-requests/t1/status').send(body);
  const ticket = {
    id: 't1',
    category: 'partner_payout',
    status: 'open',
    partnerId: 'p1',
    payoutPoints: 500,
    payoutValueGbp: '£5.00',
  };

  beforeEach(() => {
    dbUnified.read.mockResolvedValue([ticket]);
    dbUnified.updateOne.mockResolvedValue(true);
  });

  it('saves the status and records the change', async () => {
    const res = await patch({ status: 'resolved' }).expect(200);
    expect(res.body).toEqual({ ok: true, status: 'resolved' });
    expect(dbUnified.updateOne).toHaveBeenCalledWith(
      'tickets',
      { id: 't1' },
      { $set: expect.objectContaining({ status: 'resolved' }) },
      { throwOnError: true }
    );
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AUDIT_ACTIONS.PARTNER_PAYOUT_STATUS_CHANGED,
        targetId: 't1',
        details: expect.objectContaining({ from: 'open', to: 'resolved', partnerId: 'p1' }),
      })
    );
  });

  it('says so, and does not log a change, when the save did not happen', async () => {
    dbUnified.updateOne.mockResolvedValue(false);
    const res = await patch({ status: 'resolved' }).expect(500);
    expect(res.body.error).toMatch(/could not be saved/);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('404s for a ticket that is not a payout request', async () => {
    dbUnified.read.mockResolvedValue([{ ...ticket, category: 'support' }]);
    await patch({ status: 'closed' }).expect(404);
    expect(dbUnified.updateOne).not.toHaveBeenCalled();
  });

  it('rejects an unknown status', async () => {
    await patch({ status: 'paid' }).expect(400);
    expect(dbUnified.updateOne).not.toHaveBeenCalled();
  });
});

describe('summariseBalance', () => {
  it('uses one effective projection for mature, fresh, extended and voided rewards, prior debit and true zero', () => {
    const { projectPartnerLedger } = require('../../services/partnerLedgerBalance');
    const { currentBalance } = require('../../services/adminPartnerCreditAdjustment.service');
    const now = Date.UTC(2026, 10, 1);
    const mature = '2026-08-01T00:00:00Z';
    const fresh = '2026-10-20T00:00:00Z';
    const future = '2026-12-01T00:00:00Z';
    const reversedAt = '2026-10-31T00:00:00Z';
    const reward = (amount, createdAt, extra = {}) => ({
      type: 'PACKAGE_BONUS',
      amount,
      createdAt,
      ...extra,
    });
    const rows = [
      reward(100, mature),
      reward(30, mature, { reversedAt, reversalMode: 'void_pending' }),
      reward(40, fresh, { reversedAt, reversalMode: 'void_pending' }),
      reward(50, mature, { maturesAt: future, reversedAt, reversalMode: 'void_pending' }),
      reward(60, fresh),
      reward(70, mature, { maturesAt: future }),
      { type: 'ADJUSTMENT', amount: 20, createdAt: fresh },
      { type: 'ADJUSTMENT', amount: -40, createdAt: fresh },
      {
        type: 'FIRST_REVIEW_BONUS',
        amount: 15,
        createdAt: mature,
        reversedAt,
        reversalMode: 'debit_matured',
      },
      { type: 'REDEEM', amount: -15, createdAt: fresh },
    ];
    const view = projectPartnerLedger(rows, { now });
    expect(view).toMatchObject({
      balance: 210,
      availableBalance: 80,
      maturingBalance: 130,
      totalEarned: 250,
      packageBonusTotal: 230,
      reviewBonusTotal: 0,
      adjustmentTotal: -20,
      voidedPendingPoints: 120,
      clawedBackPoints: 15,
    });
    expect(view.transactions).toHaveLength(rows.length);
    expect(currentBalance(rows)).toBe(view.balance);
    const zero = [
      reward(50, mature, { reversedAt, reversalMode: 'void_pending' }),
      { type: 'ADJUSTMENT', amount: 20 },
      { type: 'ADJUSTMENT', amount: -20 },
    ];
    expect(projectPartnerLedger(zero, { now })).toMatchObject({
      balance: 0,
      availableBalance: 0,
      maturingBalance: 0,
      packageBonusTotal: 0,
    });
    expect(currentBalance(zero)).toBe(0);
    expect(
      projectPartnerLedger(
        [
          reward(100, fresh),
          { type: 'ADJUSTMENT', amount: 20 },
          { type: 'ADJUSTMENT', amount: -30 },
        ],
        { now }
      )
    ).toMatchObject({ balance: 90, availableBalance: 0, maturingBalance: 90 });
  });

  it('matches what getBalance reports for the same transactions', async () => {
    const txns = [
      { type: 'PACKAGE_BONUS', amount: 100, createdAt: long() },
      { type: 'ADJUSTMENT', amount: -40, createdAt: long() },
    ];
    dbUnified.find.mockResolvedValue(txns);
    const actual = jest.requireActual('../../services/partnerService');
    const viaGetBalance = await actual.getBalance('p1');
    expect(actual.summariseBalance(txns)).toEqual(viaGetBalance);
    expect(viaGetBalance.balance).toBe(60);
  });
});

describe('Partners page script', () => {
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(
    path.join(__dirname, '../../public/assets/js/pages/admin-partners-init.js'),
    'utf8'
  );

  it('calls AdminShared.api(url, method, body) for payout status, not an options object', () => {
    expect(source).toMatch(
      /payout-requests\/\$\{encodeURIComponent\(ticketId\)\}\/status`,\s*'PATCH',\s*\{ status: newStatus \}/
    );
    expect(source).not.toMatch(/payout-requests\/[^`]*`,\s*\{\s*method: 'PATCH'/);
  });

  it('asks before adjusting points and before ending a payout request', () => {
    expect(source).toMatch(/title: amount > 0 \? 'Add points\?' : 'Deduct points\?'/);
    expect(source).toMatch(/FINAL_PAYOUT_STATUSES = \['resolved', 'closed'\]/);
  });

  it('uses the same adjustment limit as the server', () => {
    expect(source).toMatch(/MAX_ADJUSTMENT_POINTS = 10000;/);
  });
});

describe('GET /api/admin/partners/:id referral link', () => {
  const original = process.env.BASE_URL;

  beforeEach(() => {
    partnerService.getPartnerById.mockResolvedValue({ id: 'p1', userId: 'u1', refCode: 'AAA' });
    partnerService.getBalance.mockResolvedValue({ balance: 10 });
    partnerService.listReferralsByPartnerId = jest.fn().mockResolvedValue([]);
    dbUnified.read.mockResolvedValue([{ id: 'u1', name: 'Ann', email: 'ann@example.com' }]);
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.BASE_URL;
    } else {
      process.env.BASE_URL = original;
    }
  });

  it('builds the supplier sign-up link on nowtrades.com when BASE_URL is not set', async () => {
    delete process.env.BASE_URL;
    const res = await request(app).get('/api/admin/partners/p1').expect(200);
    expect(res.body.partner.refLink).toBe('https://nowtrades.com/auth?ref=AAA&role=supplier');
  });

  it('pages the selected ledger and referrals independently with full balance and stable equal-time order', async () => {
    const transactions = Array.from({ length: 22 }, (_, n) => ({
      id: `txn-${String(21 - n).padStart(2, '0')}`,
      createdAt: '2027-01-01T00:00:00Z',
      amount: 10,
    }));
    const referrals = transactions.map((_, n) => ({
      id: `ref-${String(21 - n).padStart(2, '0')}`,
      supplierUserId: 'u1',
      supplierCreatedAt: '2027-01-01T00:00:00Z',
    }));
    partnerService.getBalance.mockResolvedValue({ balance: 220, transactions });
    partnerService.listReferralsByPartnerId.mockResolvedValue(referrals);
    const first = await request(app).get('/api/admin/partners/p1').expect(200);
    expect(first.body.credits.balance).toBe(220);
    expect(first.body.credits.transactions).toHaveLength(20);
    expect(first.body.credits.transactions.at(-1).id).toBe('txn-19');
    expect(first.body.referrals.at(-1).id).toBe('ref-19');
    const second = await request(app)
      .get('/api/admin/partners/p1?transactionPage=2&referralPage=1')
      .expect(200);
    expect(second.body.credits.transactions.map(row => row.id)).toEqual(['txn-20', 'txn-21']);
    expect(second.body.credits.balance).toBe(220);
    expect(second.body.referrals).toEqual(first.body.referrals);
    expect(second.body.pagination).toMatchObject({
      transactions: { page: 2, total: 22, totalPages: 2 },
      referrals: { page: 1, total: 22, totalPages: 2 },
    });
    const other = await request(app)
      .get('/api/admin/partners/p1?transactionPage=2&referralPage=99')
      .expect(200);
    expect(other.body.referrals.map(row => row.id)).toEqual(['ref-20', 'ref-21']);
    expect(other.body.pagination.referrals.page).toBe(2);
    expect(partnerService.listReferralsByPartnerId).toHaveBeenCalledWith('p1', {
      throwOnError: true,
      requireCurrent: true,
    });
  });

  it('uses BASE_URL when it is set', async () => {
    process.env.BASE_URL = 'https://staging.example.com';
    const res = await request(app).get('/api/admin/partners/p1').expect(200);
    expect(res.body.partner.refLink).toBe('https://staging.example.com/auth?ref=AAA&role=supplier');
  });
});
