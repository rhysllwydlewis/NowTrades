'use strict';

const express = require('express');
const request = require('supertest');
const fixtureDb = require('../../db-unified');
const vendor = require('../../utils/postmark');
const cache = require('../../services/catalogCache');

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
jest.mock('../../utils/postmark', () => ({
  sendMail: jest.fn(async () => ({ MessageID: 'synthetic' })),
}));
jest.mock('../../services/catalogCache', () => ({ invalidate: jest.fn(async () => null) }));
jest.mock('../../middleware/rateLimits', () => ({
  writeLimiter: (_req, _res, next) => next(),
  apiLimiter: (_req, _res, next) => next(),
}));

jest.mock('../../db-unified', () => {
  const db = require('../helpers/fake-db-unified');
  return {
    ...db,
    uid: jest.fn(() => 'audit-synthetic'),
    updateOne: jest.fn((name, filter, update, options) => {
      // Adapt absent-field equality for the smaller test double; PostgreSQL
      // and the local implementation support $exists in the real filter.
      const match = Object.fromEntries(
        Object.entries(filter).map(([key, value]) => [
          key,
          value?.$exists === false ? { $in: [undefined] } : value,
        ])
      );
      return db.updateOne(name, match, update, options);
    }),
    withTransaction: async work => {
      const snapshot = structuredClone(db.__store());
      try {
        return await work();
      } catch (err) {
        Object.assign(db.__store(), snapshot);
        throw err;
      }
    },
  };
});

const pass = (_req, _res, next) => next();
const admin = { id: 'admin-1', email: 'admin@example.test', role: 'admin' };
const fixtureAdmin = (req, _res, next) => {
  req.user = admin;
  next();
};
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'admin-1', email: 'admin@example.test', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({
  csrfProtection: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/permissions', () => ({
  PERMISSIONS: {},
  requirePermission: () => (_req, _res, next) => next(),
}));

const supplierRoutes = require('../../routes/supplier-admin');
const reviewRoutes = require('../../routes/admin-v2');
supplierRoutes.initializeDependencies({
  dbUnified: fixtureDb,
  authRequired: fixtureAdmin,
  roleRequired: () => pass,
  csrfProtection: pass,
  supplierIsProActive: () => false,
  AI_ENABLED: false,
});

const app = express()
  .use(express.json())
  .use('/trade', supplierRoutes)
  .use('/review', reviewRoutes);
const stored = name => fixtureDb.__store()[name];

beforeEach(() => {
  fixtureDb.__reset({
    suppliers: [
      {
        id: 'trade-1',
        name: 'Synthetic Joinery',
        approved: false,
        verified: false,
        verificationStatus: 'pending_review',
      },
    ],
    reviews: [
      { id: 'old-1', status: 'pending', approved: false, flagged: true },
      { _id: 'new-1', moderation: { state: 'pending' }, flagged: false },
      { _id: 'new-2', moderation: { state: 'rejected' }, flagged: true },
    ],
    audit_logs: [],
  });
  jest.clearAllMocks();
});

test('trade approval checks the previous state, persists one audit, and retries read-only', async () => {
  const endpoint = '/trade/suppliers/trade-1/approve';
  const approval = await request(app).post(endpoint).send({ notes: 'Verified' }).expect(200);
  expect(approval.body.supplier.verificationStatus).toBe('approved');
  expect(stored('suppliers')[0]).toMatchObject({
    approved: true,
    verified: true,
    verifiedBy: admin.id,
  });
  expect(stored('audit_logs')).toHaveLength(1);
  expect(stored('audit_logs')[0]).toMatchObject({
    targetId: 'trade-1',
    action: 'supplier_approved',
  });
  const repeat = await request(app).post(endpoint).send({ notes: 'Verified' }).expect(200);
  expect(repeat.body.unchanged).toBe(true);
  expect(stored('audit_logs')).toHaveLength(1);
  expect(cache.invalidate).toHaveBeenCalledTimes(1);
  expect(vendor.sendMail).not.toHaveBeenCalled();
});

test('lost trade state match does not audit or notify', async () => {
  fixtureDb.updateOne.mockResolvedValueOnce(false);
  await request(app).post('/trade/suppliers/trade-1/approve').send({}).expect(409);
  expect(stored('suppliers')[0].verificationStatus).toBe('pending_review');
  expect(stored('audit_logs')).toEqual([]);
  expect(cache.invalidate).not.toHaveBeenCalled();
  expect(vendor.sendMail).not.toHaveBeenCalled();
});

test('a failed audit rolls back a trade rejection', async () => {
  fixtureDb.insertOne.mockResolvedValueOnce(null);
  await request(app)
    .post('/trade/suppliers/trade-1/reject')
    .send({ notes: 'Incomplete documentation' })
    .expect(500);
  expect(stored('suppliers')[0].verificationStatus).toBe('pending_review');
  expect(stored('audit_logs')).toEqual([]);
  expect(cache.invalidate).not.toHaveBeenCalled();
});

test('moderation queue shows both schemas and approving a reported review removes it', async () => {
  const pending = async () =>
    (await request(app).get('/review/reviews/pending').expect(200)).body.data;
  expect((await pending()).map(row => row.id || row._id)).toEqual(['old-1', 'new-1']);
  const endpoint = '/review/reviews/old-1/approve';
  await request(app).post(endpoint).send({}).expect(200);
  expect(stored('reviews')[0]).toMatchObject({
    status: 'approved',
    flagged: false,
    approved: true,
  });
  expect((await pending()).map(row => row.id || row._id)).toEqual(['new-1']);
  const repeat = await request(app).post(endpoint).send({}).expect(200);
  expect(repeat.body.unchanged).toBe(true);
  expect(stored('audit_logs')).toHaveLength(1);
  expect(stored('audit_logs')[0]).toMatchObject({
    action: 'REVIEW_APPROVED',
    resource: { id: 'old-1' },
  });
});

test('a review decision with no matching current state leaves the queue unchanged', async () => {
  fixtureDb.updateOne.mockResolvedValueOnce(false);
  await request(app)
    .post('/review/reviews/new-1/reject')
    .send({ reason: 'Not relevant to the job' })
    .expect(409);
  expect(stored('reviews')[1].moderation.state).toBe('pending');
  expect(stored('audit_logs')).toEqual([]);
});

test('a failed strict review audit rolls back the review decision', async () => {
  fixtureDb.insertOne.mockResolvedValueOnce(null);
  await request(app)
    .post('/review/reviews/new-1/reject')
    .send({ reason: 'Not relevant to the job' })
    .expect(500);
  expect(stored('reviews')[1].moderation.state).toBe('pending');
  expect(stored('audit_logs')).toEqual([]);
});
