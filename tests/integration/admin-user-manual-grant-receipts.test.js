/**
 * Local manual grant receipt contract; all writes are synthetic fixtures.
 */

'use strict';

const request = require('supertest');
const express = require('express');

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'admin-1', email: 'admin@example.com', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));

jest.mock('../../middleware/csrf', () => ({
  csrfProtection: (_req, _res, next) => next(),
}));

const mockAuditLog = jest.fn().mockResolvedValue({ id: 'fixture-audit' });
jest.mock('../../middleware/audit', () => ({
  auditLog: (...args) => mockAuditLog(...args),
  auditMiddleware: () => (_req, _res, next) => next(),
  AUDIT_ACTIONS: {
    USER_CREATED: 'USER_CREATED',
    USER_UPDATED: 'USER_UPDATED',
  },
}));

jest.mock('../../middleware/domain-admin', () => ({
  isOwnerEmail: email => email === 'owner@example.com',
  isOwnerAccount: () => false,
}));

jest.mock('../../db-unified', () => ({
  withTransaction: jest.fn(work => work()),
  read: jest.fn(),
  find: jest.fn(async () => []),
  findOne: jest.fn(async () => null),
  write: jest.fn(),
  updateOne: jest.fn(),
  deleteOne: jest.fn(),
  insertOne: jest.fn(),
}));

const dbUnified = require('../../db-unified');
const adminUserManagementRoutes = require('../../routes/admin-user-management');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminUserManagementRoutes);
  return app;
}

describe('Local manual grant receipts', () => {
  let row;
  let initial;
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    row = {
      id: 'fixture-user',
      email: 'fixture@example.invalid',
      role: 'customer',
      subscription: { tier: 'pro', status: 'active', grantedBy: 'fixture-admin' },
      subscriptionHistory: [{ tier: 'pro', action: 'granted', reason: 'Previous fixture' }],
      updatedAt: '2026-12-01T00:00:00.000Z',
      marketingOptIn: false,
      notify_marketing: false,
      emailUnsubscribed: true,
      subscriptionTier: 'pro_plus',
      proExpiresAt: '2099-01-01T00:00:00Z',
    };
    initial = structuredClone(row);
    app = createApp();
    mockAuditLog.mockResolvedValue({ id: 'fixture-audit' });
    dbUnified.withTransaction.mockImplementation(async work => {
      const snapshot = structuredClone(row);
      try {
        return await work();
      } catch (error) {
        row = snapshot;
        throw error;
      }
    });
    dbUnified.findOne.mockImplementation(async (collection, filter) =>
      collection === 'users' && filter.id === row.id ? structuredClone(row) : null
    );
    dbUnified.read.mockImplementation(async collection =>
      collection === 'users' ? [structuredClone(row)] : []
    );
    dbUnified.updateOne.mockImplementation(async (collection, filter, update) => {
      if (collection !== 'users' || filter.id !== row.id) {
        return false;
      }
      Object.assign(row, structuredClone(update.$set));
      if (update.$push?.subscriptionHistory) {
        row.subscriptionHistory.push(structuredClone(update.$push.subscriptionHistory));
      }
      return true;
    });
  });

  const path = '/api/admin/users/fixture-user/subscription';
  const grant = (application, reason = '  Reviewed fixture reason  ') =>
    request(application).post(path).send({ tier: 'pro_plus', duration: '30d', reason });

  test('grant returns the confirmed persisted receipt and one audit with the reviewed reason', async () => {
    const response = await grant(app);
    expect(response.status).toBe(200);
    const { receipt, subscription, userId } = response.body;
    expect(userId).toBe(row.id);
    expect(receipt).toMatchObject({
      action: 'upgraded',
      tier: 'pro_plus',
      reason: 'Reviewed fixture reason',
    });
    expect(subscription.receiptId).toBe(receipt.id);
    expect(row.subscriptionHistory.at(-1)).toMatchObject({
      receiptId: receipt.id,
      reason: receipt.reason,
    });
    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ receiptId: receipt.id, reason: receipt.reason }),
      })
    );
    expect(dbUnified.updateOne.mock.calls.map(([collection]) => collection)).toEqual(['users']);
    expect(row).toMatchObject({
      marketingOptIn: false,
      notify_marketing: false,
      emailUnsubscribed: true,
      subscriptionTier: 'pro_plus',
      proExpiresAt: '2099-01-01T00:00:00Z',
    });
  });

  test.each([
    ['', 'Manual admin removal'],
    ['  Reviewed removal  ', 'Reviewed removal'],
  ])(
    'removal stores a truthful reason and only edits the local record',
    async (reason, expected) => {
      const response = await request(app).delete(path).send({ reason });
      expect(response.status).toBe(200);
      expect(response.body.receipt).toMatchObject({
        action: 'cancelled',
        tier: 'free',
        reason: expected,
      });
      expect(row.subscriptionHistory.at(-1).reason).toBe(expected);
      expect(dbUnified.updateOne.mock.calls.map(([collection]) => collection)).toEqual(['users']);
      expect(row).toMatchObject({
        marketingOptIn: false,
        notify_marketing: false,
        emailUnsubscribed: true,
        subscriptionTier: 'pro_plus',
        proExpiresAt: '2099-01-01T00:00:00Z',
      });
      const history = await request(app).get(`${path}-history`);
      expect(history.status).toBe(200);
      expect(history.body.history[0].receiptId).toBe(response.body.receipt.id);
    }
  );

  test.each(['pro_plus', 'unsupported-fixture'])(
    'a lower or unknown prior local %s tier is never classified as upgraded',
    async previous => {
      row.subscription.tier = previous;
      const response = await request(app)
        .post(path)
        .send({ tier: 'pro', duration: '30d', reason: 'Reviewed local record' });
      expect(response.status).toBe(200);
      expect(response.body.receipt.action).toBe(previous === 'pro_plus' ? 'downgraded' : 'updated');
      expect(row.subscriptionHistory.at(-1)).toMatchObject({
        action: response.body.receipt.action,
        previousTier: previous,
        tier: 'pro',
      });
      expect(row).toMatchObject({
        marketingOptIn: false,
        notify_marketing: false,
        emailUnsubscribed: true,
        subscriptionTier: 'pro_plus',
        proExpiresAt: '2099-01-01T00:00:00Z',
      });
      expect(dbUnified.updateOne.mock.calls.map(([name]) => name)).toEqual(['users']);
    }
  );

  test('legacy detail GET reads the same confirmed subscription evidence and preserves consent', async () => {
    row.role = 'supplier';
    row.marketingOptIn = true;
    dbUnified.read.mockImplementation(async (collection, options) => {
      if (collection === 'suppliers') {
        expect(options).toEqual({ throwOnError: true, requireCurrent: true });
        throw new Error('Synthetic trade source unavailable');
      }
      return collection === 'users' ? [structuredClone(row)] : [];
    });
    dbUnified.find.mockImplementation(async collection =>
      collection === 'subscriptions'
        ? [
            {
              userId: row.id,
              status: 'active',
              plan: 'pro_plus',
              currentPeriodEnd: '2099-01-01T00:00:00Z',
              stripeSubscriptionId: 'inert-fixture',
            },
          ]
        : []
    );
    const response = await request(app).get('/api/admin/users/fixture-user');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      id: row.id,
      marketingOptIn: false,
      supplierProfile: null,
      subscriptionView: {
        account: { tier: 'pro_plus', source: 'billing' },
        tradeGrantStatus: 'unavailable',
        tradeGrant: null,
      },
    });
    expect(response.body.accountIssues).not.toContain('supplier_profile_missing');
    expect(dbUnified.updateOne).not.toHaveBeenCalled();
  });

  test('a refused write does not report a successful receipt or audit', async () => {
    dbUnified.updateOne.mockResolvedValueOnce(false);
    const response = await grant(app);
    expect(response.status).toBe(409);
    expect(row).toEqual(initial);
    expect(mockAuditLog).not.toHaveBeenCalled();
  });

  test('an audit refusal rolls the fixture update back', async () => {
    mockAuditLog.mockResolvedValueOnce(null);
    const response = await grant(app);
    expect(response.status).toBe(503);
    expect(row).toEqual(initial);
  });

  test('an unconfirmed record receipt rolls the fixture update back', async () => {
    dbUnified.findOne.mockResolvedValueOnce(initial).mockResolvedValueOnce(initial);
    const response = await grant(app);
    expect(response.status).toBe(503);
    expect(row).toEqual(initial);
    expect(mockAuditLog).not.toHaveBeenCalled();
  });

  test.each(['status', 'endDate', 'action'])(
    'unconfirmed partial %s receipt rolls back',
    async key => {
      dbUnified.updateOne.mockImplementationOnce(async (_collection, _filter, update) => {
        Object.assign(row, structuredClone(update.$set));
        row.subscriptionHistory.push(structuredClone(update.$push.subscriptionHistory));
        if (key === 'action') row.subscriptionHistory.at(-1).action = 'unconfirmed';
        else row.subscription[key] = 'unconfirmed';
        return true;
      });
      const response = await grant(app);
      expect(response.status).toBe(503);
      expect(row).toEqual(initial);
      expect(mockAuditLog).not.toHaveBeenCalled();
    }
  );

  test.each([123, 'a'.repeat(501)])('invalid reason changes no record', async reason => {
    const response = await grant(app, reason);
    expect(response.status).toBe(400);
    expect(row).toEqual(initial);
    expect(dbUnified.updateOne).not.toHaveBeenCalled();
  });
});
