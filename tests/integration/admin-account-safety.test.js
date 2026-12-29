/** @jest-environment node */
'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const mockRows = new Map();
const mockAudit = jest.fn(async () => ({ id: 'audit-fixture' }));
const mockDrop = jest.fn();
const mockMatch = (record, filter) =>
  record &&
  Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === 'object' && '$exists' in value) {
      return (record[key] !== undefined) === value.$exists;
    }
    return record[key] === value;
  });
jest.mock('../../db-unified', () => ({
  withTransaction: jest.fn(work => work()),
  findOne: jest.fn(async (collection, query) =>
    collection === 'users'
      ? [...mockRows.values()].find(row => mockMatch(row, query)) || null
      : null
  ),
  read: jest.fn(async collection => (collection === 'users' ? [...mockRows.values()] : [])),
  updateOne: jest.fn(async (collection, query, update) => {
    const row =
      collection === 'users' && [...mockRows.values()].find(item => mockMatch(item, query));
    if (!row) {
      return false;
    }
    Object.assign(row, update.$set || {});
    for (const key of Object.keys(update.$unset || {})) {
      delete row[key];
    }
    return true;
  }),
  uid: jest.fn(prefix => `${prefix}-fixture`),
}));
jest.mock('../../middleware/audit', () => ({
  ...jest.requireActual('../../middleware/audit'),
  auditLog: mockAudit,
  auditMiddleware: () => (_req, _res, next) => next(),
}));
jest.mock('../../utils/accountRestriction', () => ({
  ...jest.requireActual('../../utils/accountRestriction'),
  dropLiveSessions: mockDrop,
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));

const db = require('../../db-unified');
const { JWT_SECRET } = require('../../middleware/auth');
const router = require('../../routes/admin-user-management');
const legacy = require('../../routes/admin');

const secretFields = {
  passwordHash: 'synthetic-sensitive-hash',
  resetToken: 'synthetic-reset-token',
  twoFactorSecret: 'synthetic-authenticator-secret',
  twoFactorBackupCodes: ['synthetic-recovery-hash'],
};
const fixture = (id, role, extra = {}) => ({
  id,
  email: `${id}@example.invalid`,
  role,
  verified: true,
  ...extra,
});
let app;
beforeEach(() => {
  mockRows.clear();
  [
    fixture('actor', 'admin'),
    fixture('owner', 'admin', { isOwner: true }),
    fixture('peer', 'admin'),
    fixture('target', 'customer', {
      ...secretFields,
      suspendedUntil: '2026-01-01T00:00:00.000Z',
      suspendedReason: 'old reason',
    }),
  ].forEach(row => mockRows.set(row.id, row));
  jest.clearAllMocks();
  app = express().use(express.json()).use(cookieParser()).use('/api/admin', router);
});
function post(path, actor = 'actor') {
  return request(app)
    .post(`/api/admin/users${path}`)
    .set('Cookie', `token=${jwt.sign({ id: actor, role: 'admin' }, JWT_SECRET)}`);
}

test('all restriction handlers deny protected owner, self and peer admins, and check current role', async () => {
  for (const operation of ['suspend', 'unsuspend', 'disable', 'ban', 'verify']) {
    for (const id of ['owner', 'actor', 'peer']) {
      await post(`/${id}/${operation}`)
        .send({ suspended: true, banned: true })
        .expect(id === 'actor' ? 400 : 403);
    }
    // The claims say admin, but the persisted current target actor is a customer.
    await post(`/peer/${operation}`, 'target').send({ suspended: true, banned: true }).expect(403);
  }
  expect(db.updateOne).not.toHaveBeenCalled();
  expect(mockDrop).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('canonical and legacy endpoints return only safe restriction fields, not credential records', async () => {
  const disabled = await post('/target/disable')
    .send({ reason: 'Synthetic policy breach' })
    .expect(200);
  expect(disabled.body.user).toEqual(
    expect.objectContaining({
      id: 'target',
      suspended: true,
      suspensionReason: 'Synthetic policy breach',
      suspensionExpiresAt: null,
    })
  );
  for (const secret of Object.values(secretFields).flat()) {
    expect(JSON.stringify(disabled.body)).not.toContain(secret);
  }
  expect(mockRows.get('target').suspendedUntil).toBeNull();
  expect(mockRows.get('target').suspendedReason).toBeNull();
  expect(mockDrop).toHaveBeenCalledWith('target');
  const restored = await post('/target/unsuspend').expect(200);
  expect(restored.body.user.suspended).toBe(false);
  expect(restored.body.user.suspensionReason).toBeNull();
  expect(JSON.stringify(restored.body)).not.toMatch(/passwordHash|resetToken|twoFactor/);
  await post('/target/suspend').send({ suspended: true, duration: '7d' }).expect(200);
  const banned = await post('/target/ban').send({ banned: true, reason: 'Fixture' }).expect(200);
  expect(banned.body.user.banned).toBe(true);
  expect(mockAudit).toHaveBeenCalledTimes(4);
});

test('missing flag, invalid duration/reason and failed storage cannot claim a restriction succeeded', async () => {
  await post('/target/suspend').send({ suspended: 'false' }).expect(400);
  await post('/target/suspend').send({ suspended: true, duration: 'unknown' }).expect(400);
  await post('/target/ban')
    .send({ banned: true, reason: { invalid: true } })
    .expect(400);
  await post('/missing/disable').expect(404);
  expect(db.updateOne).not.toHaveBeenCalled();
  for (const operation of ['disable', 'unsuspend', 'ban', 'suspend']) {
    db.updateOne.mockResolvedValueOnce(false);
    await post(`/target/${operation}`).send({ banned: true, suspended: true }).expect(409);
  }
  expect(mockDrop).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('a target promoted to administrator during a restriction write is not modified', async () => {
  const original = db.updateOne.getMockImplementation();
  db.updateOne.mockImplementationOnce((...args) => {
    mockRows.get('target').role = 'admin';
    return original(...args);
  });
  await post('/target/disable').expect(409);
  expect(mockRows.get('target').suspended).toBeUndefined();
  expect(mockDrop).not.toHaveBeenCalled();
});

test('obsolete impersonation routes return an explicit protected 410 and never mint cookies', async () => {
  for (const path of ['/target/impersonate', '/stop-impersonate']) {
    const response = await post(path).expect(410);
    expect(response.body.code).toBe('IMPERSONATION_UNAVAILABLE');
    expect(response.headers['set-cookie']).toBeUndefined();
    await post(path, 'target').expect(403);
  }
  expect(db.updateOne).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

describe.each(['legacy first', 'current first'])('bulk suspension with %s', order => {
  beforeEach(() => {
    mockRows.set('another', fixture('another', 'supplier'));
    const routes = order === 'legacy first' ? [legacy, router] : [router, legacy];
    app = express().use(express.json()).use(cookieParser());
    for (const route of routes) {
      app.use('/api/admin', route);
    }
  });

  test('rejects every protected account, deduplicates IDs and counts only writes that persist', async () => {
    db.updateOne.mockResolvedValueOnce(false);
    const response = await post('/bulk-suspend')
      .send({
        userIds: ['owner', 'actor', 'peer', 'target', 'target', 'another', 'missing'],
        suspended: true,
        duration: '2 days',
        reason: 'Synthetic bulk action',
      })
      .expect(207);
    expect(response.body).toMatchObject({
      success: false,
      updated: 1,
      count: 1,
      updatedCount: 1,
      failed: 1,
      skippedProtected: 3,
      notFound: 1,
      totalRequested: 6,
    });
    expect(mockRows.get('target').suspended).toBeUndefined();
    expect(mockRows.get('another').suspended).toBe(true);
    expect(mockRows.get('another').suspensionReason).toBe('Synthetic bulk action');
    expect(mockRows.get('another').suspensionExpiresAt).toBe(
      mockRows.get('another').suspendedUntil
    );
    expect(mockDrop).toHaveBeenCalledTimes(1);
    expect(mockDrop).toHaveBeenCalledWith('another');
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ count: 1, failed: 1 }),
      })
    );
  });

  test('failed storage does not report success or disconnect a user; supports safe unsuspension', async () => {
    db.updateOne.mockResolvedValueOnce(false);
    await post('/bulk-suspend')
      .send({ userIds: ['target'] })
      .expect(409);
    expect(mockDrop).not.toHaveBeenCalled();
    await post('/bulk-suspend')
      .send({ userIds: ['target'], duration: 'bad value' })
      .expect(400);
    mockRows.get('target').suspended = true;
    await post('/bulk-suspend')
      .send({ userIds: ['target'], suspended: false })
      .expect(200);
    expect(mockRows.get('target').suspended).toBe(false);
    expect(mockRows.get('target').suspendedUntil).toBeNull();
  });
});

describe.each(['legacy first', 'current first'])('bulk verification with %s', order => {
  beforeEach(() => {
    mockRows.get('target').verified = false;
    mockRows.get('target').emailVerified = false;
    mockRows.set(
      'another',
      fixture('another', 'supplier', { verified: false, passwordHash: 'fake-hash' })
    );
    mockRows.set(
      'social',
      fixture('social', 'customer', { verified: false, signupMethod: 'google' })
    );
    const routes = order === 'legacy first' ? [legacy, router] : [router, legacy];
    app = express().use(express.json()).use(cookieParser());
    for (const route of routes) {
      app.use('/api/admin', route);
    }
  });

  test('only persisted eligible nonprotected accounts become manually verified', async () => {
    db.updateOne.mockResolvedValueOnce(false);
    const response = await post('/bulk-verify')
      .send({
        userIds: ['owner', 'actor', 'peer', 'social', 'target', 'target', 'another', 'missing'],
      })
      .expect(207);
    expect(response.body).toMatchObject({
      success: false,
      verifiedCount: 1,
      updated: 1,
      failed: 1,
      skippedProtected: 3,
      ineligible: 1,
      notFound: 1,
      totalRequested: 7,
    });
    expect(mockRows.get('target').verified).toBe(false);
    expect(mockRows.get('social').verified).toBe(false);
    expect(mockRows.get('another')).toMatchObject({
      verified: true,
      emailVerified: true,
      verificationMethod: 'manual_admin',
      verifiedBy: { type: 'admin', userId: 'actor', reason: 'Bulk manually verified by admin' },
    });
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ verifiedCount: 1, failed: 1 }),
      })
    );
    expect(mockDrop).not.toHaveBeenCalled();
  });

  test('single manual verification checks CAS and records provenance without changing a social account', async () => {
    await post('/social/verify').expect(400);
    db.updateOne.mockResolvedValueOnce(false);
    await post('/target/verify').expect(409);
    expect(mockRows.get('target').verified).toBe(false);
    await post('/target/verify').expect(200);
    expect(mockRows.get('target').verificationMethod).toBe('manual_admin');
    expect(mockRows.get('target').verificationToken).toBeNull();
  });
});
