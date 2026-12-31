'use strict';

// All account data, issuance strings and delivery results are inert fixtures.
// The provider helper is mocked before the route is loaded; no link is built.
jest.mock('../../middleware/auth', () => ({
  authRequired(req, _res, next) {
    req.user = { id: 'fixture-staff', email: 'staff@example.invalid', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({
  apiLimiter: (_req, _res, next) => next(),
  writeLimiter: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/audit', () => ({
  ...jest.requireActual('../../middleware/audit'),
  auditLog: jest.fn(),
  auditMiddleware: () => (_req, _res, next) => next(),
}));
jest.mock('../../utils/postmark', () => ({ sendPasswordResetEmail: jest.fn() }));
jest.mock('../../store', () => ({
  ...jest.requireActual('../../store'),
  uid: jest.fn(() => 'synthetic-placeholder-not-a-credential'),
}));
jest.mock('../../db-unified', () => ({
  findOne: jest.fn(),
  find: jest.fn(),
  updateOne: jest.fn(),
  insertIfAbsent: jest.fn(),
  withTransaction: jest.fn(),
  getDatabaseType: jest.fn(() => 'local'),
}));
const express = require('express');
const request = require('supertest');
const db = require('../../db-unified');
const postmark = require('../../utils/postmark');
const { auditLog } = require('../../middleware/audit');
const router = require('../../routes/admin-user-management');
const app = express();
app.use(express.json());
app.use('/api/admin', router);
const endpoint = '/api/admin/users/fixture-user/reset-password';
const forcedEndpoint = '/api/admin/users/fixture-user/force-reset';
const requestId = '123e4567-e89b-42d3-a456-426614174000';
const anotherId = '123e4567-e89b-42d3-a456-426614174001';
const collection = 'admin_password_reset_receipts';
let rows;
let failUserWrite;
let failReceiptAudit;
let failIssueAudit;
const matches = (row, query) =>
  Object.entries(query).every(([key, expected]) => {
    if (expected && typeof expected === 'object' && '$exists' in expected) {
      return Object.hasOwn(row, key) === expected.$exists;
    }
    if (expected && typeof expected === 'object' && '$in' in expected) {
      return expected.$in.includes(row[key]);
    }
    return row[key] === expected;
  });
beforeEach(() => {
  jest.clearAllMocks();
  rows = {
    users: [
      {
        id: 'fixture-user',
        email: 'fixture@example.invalid',
        name: 'Fixture account',
        role: 'customer',
      },
    ],
    [collection]: [],
  };
  failUserWrite = false;
  failReceiptAudit = false;
  failIssueAudit = false;
  db.withTransaction.mockImplementation(async work => {
    const snapshot = structuredClone(rows);
    try {
      return await work();
    } catch (error) {
      rows = snapshot;
      throw error;
    }
  });
  db.findOne.mockImplementation(async (name, filter) =>
    structuredClone((rows[name] || []).find(row => matches(row, filter)) || null)
  );
  db.find.mockImplementation(async (name, filter) =>
    structuredClone((rows[name] || []).filter(row => matches(row, filter)))
  );
  db.updateOne.mockImplementation(async (name, filter, change) => {
    const row = (rows[name] || []).find(item => matches(item, filter));
    if (!row || (name === 'users' && failUserWrite)) {
      return false;
    }
    Object.assign(row, change.$set || {});
    for (const key of Object.keys(change.$unset || {})) {
      delete row[key];
    }
    return true;
  });
  db.insertIfAbsent.mockImplementation(async (name, filter, document) => {
    const existing = rows[name].find(row => matches(row, filter));
    if (existing) {
      return { inserted: false, document: existing };
    }
    rows[name].push(structuredClone(document));
    return { inserted: true, document };
  });
  auditLog.mockImplementation(async ({ action }) => {
    if (failIssueAudit && action === 'user_password_reset') {
      return null;
    }
    if (failReceiptAudit && action === 'USER_PASSWORD_RESET_DELIVERY_RECEIPT') {
      return null;
    }
    return { id: 'synthetic-audit' };
  });
  postmark.sendPasswordResetEmail.mockImplementation(async (_user, token, options) => {
    expect(rows.users[0].resetToken).toBe(token);
    expect(rows[collection][0].deliveryStatus).toBe('dispatching');
    expect(options).toEqual({ retryOnFailure: false });
    return { provider: 'postmark', PostmarkMessageID: 'synthetic-provider-receipt' };
  });
});

test('requires explicit reset identity and confirms storage before provider acceptance', async () => {
  await request(app).post(endpoint).send({}).expect(400);
  expect(postmark.sendPasswordResetEmail).not.toHaveBeenCalled();
  const first = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(first.body).toMatchObject({
    success: true,
    issuanceRecorded: true,
    issuanceCurrent: true,
    receiptRecorded: true,
    emailStatus: 'accepted',
  });
  expect(first.body.message).toContain('Delivery is not confirmed');
  expect(JSON.stringify(first.body)).not.toContain('synthetic-placeholder');
  expect(JSON.stringify(rows[collection])).not.toContain('synthetic-placeholder');
  const retry = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(retry.body).toMatchObject({ duplicate: true, emailStatus: 'accepted' });
  expect(postmark.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
  expect(auditLog).toHaveBeenCalledWith(
    expect.objectContaining({
      details: expect.objectContaining({
        emailStatus: 'accepted',
        emailAccepted: true,
        issuanceCurrent: true,
      }),
    })
  );
  delete rows.users[0].resetToken;
  const redeemed = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(redeemed.body).toMatchObject({ duplicate: true, success: false, issuanceCurrent: false });
  expect(postmark.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
});

test('failed issuance or initial audit never attempts provider delivery', async () => {
  failUserWrite = true;
  await request(app).post(endpoint).send({ requestId }).expect(503);
  expect(rows[collection]).toHaveLength(0);
  expect(postmark.sendPasswordResetEmail).not.toHaveBeenCalled();
  failUserWrite = false;
  failIssueAudit = true;
  await request(app).post(endpoint).send({ requestId }).expect(503);
  expect(rows.users[0].resetToken).toBeUndefined();
  expect(postmark.sendPasswordResetEmail).not.toHaveBeenCalled();
});

test.each([
  [{ provider: 'outbox', outboxSaved: true }, 'outbox'],
  [{ provider: 'outbox', outboxSaved: false }, 'failed'],
  [{ previewSuppressed: true }, 'suppressed'],
])(
  'preview or outbox response %j does not claim a usable mailed reset',
  async (providerResult, emailStatus) => {
    postmark.sendPasswordResetEmail.mockResolvedValueOnce(providerResult);
    const response = await request(app).post(endpoint).send({ requestId }).expect(200);
    expect(response.body).toMatchObject({
      success: false,
      issuanceRecorded: true,
      issuanceCurrent: false,
      receiptRecorded: true,
      emailStatus,
    });
    expect(rows.users[0].resetToken).toBeUndefined();
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ emailStatus, emailAccepted: false }),
      })
    );
  }
);

test('ambiguous handoff retains original issuance, rejects replacement and never dispatches again', async () => {
  postmark.sendPasswordResetEmail.mockRejectedValueOnce(
    new Error('Synthetic lost acknowledgement')
  );
  const first = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(first.body).toMatchObject({
    success: false,
    issuanceCurrent: true,
    emailStatus: 'unknown',
    receiptRecorded: true,
  });
  await request(app).post(endpoint).send({ requestId: anotherId }).expect(409);
  const retry = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(retry.body).toMatchObject({ duplicate: true, emailStatus: 'unknown' });
  expect(postmark.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
});

test('unconfirmed final receipt never claims accepted provider and same operation never dispatches again', async () => {
  failReceiptAudit = true;
  const response = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(response.body).toMatchObject({
    success: false,
    issuanceCurrent: null,
    emailStatus: 'unknown',
    receiptRecorded: false,
  });
  expect(rows[collection][0].deliveryStatus).toBe('dispatching');
  const retry = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(retry.body).toMatchObject({
    duplicate: true,
    emailStatus: 'unknown',
    receiptRecorded: false,
  });
  expect(postmark.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
});

test('forced mode only changes required status after confirmed provider acceptance', async () => {
  const random = jest
    .spyOn(require('crypto'), 'randomBytes')
    .mockImplementation(size => Buffer.alloc(size, 0x5a));
  try {
    postmark.sendPasswordResetEmail.mockResolvedValueOnce({ previewSuppressed: true });
    await request(app).post(forcedEndpoint).send({ requestId }).expect(200);
    expect(rows.users[0].passwordResetRequired).toBeUndefined();
    postmark.sendPasswordResetEmail.mockImplementationOnce(async () => {
      expect(rows.users[0].passwordResetRequired).toBeUndefined();
      return { provider: 'postmark', PostmarkMessageID: 'synthetic-forced-accepted' };
    });
    const accepted = await request(app)
      .post(forcedEndpoint)
      .send({ requestId: anotherId })
      .expect(200);
    expect(accepted.body.success).toBe(true);
    expect(rows.users[0].passwordResetRequired).toBe(true);
  } finally {
    random.mockRestore();
  }
});

test('known-unsent replacement conditionally restores preceding still-valid issuance without putting its material in receipt/audit', async () => {
  const prior = {
    resetToken: 'fixture-prior-placeholder',
    resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  };
  Object.assign(rows.users[0], prior);
  postmark.sendPasswordResetEmail.mockResolvedValueOnce({ previewSuppressed: true });
  const response = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(response.body).toMatchObject({
    success: false,
    issuanceCurrent: false,
    emailStatus: 'suppressed',
    previousIssuanceDisposition: 'restored',
  });
  expect(response.body.message).toContain('previous valid issuance was restored');
  expect(rows.users[0]).toMatchObject(prior);
  expect(JSON.stringify(rows[collection])).not.toContain(prior.resetToken);
  expect(JSON.stringify(auditLog.mock.calls)).not.toContain(prior.resetToken);
  expect(JSON.stringify(response.body)).not.toContain(prior.resetToken);
});

test('a recipient change cannot make a stale provider acceptance look like a usable reset', async () => {
  postmark.sendPasswordResetEmail.mockImplementationOnce(async () => {
    rows.users[0].email = 'changed@example.invalid';
    delete rows.users[0].resetToken;
    delete rows.users[0].resetTokenExpiresAt;
    return { provider: 'postmark', PostmarkMessageID: 'fixture-accepted' };
  });
  const response = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(response.body).toMatchObject({
    success: false,
    issuanceCurrent: false,
    emailStatus: 'accepted',
  });
  expect(response.body.message).toContain('no longer current');
});

test('an intervening account or recipient change never resurrects a previous issuance', async () => {
  const prior = {
    resetToken: 'fixture-old-placeholder',
    resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  };
  Object.assign(rows.users[0], prior);
  postmark.sendPasswordResetEmail.mockImplementationOnce(async () => {
    rows.users[0].passwordChangedAt = '2026-12-31T00:00:00.000Z';
    return { provider: 'outbox', outboxSaved: true };
  });
  const response = await request(app).post(endpoint).send({ requestId }).expect(200);
  expect(response.body).toMatchObject({
    success: false,
    issuanceCurrent: false,
    previousIssuanceDisposition: 'not_restored',
  });
  expect(response.body.message).toContain('could not safely be restored');
  expect(rows.users[0].resetToken).toBeUndefined();
  expect(JSON.stringify(rows[collection])).not.toContain(prior.resetToken);
});
