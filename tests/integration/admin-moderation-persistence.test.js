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
const adminRoutes = require('../../routes/admin');
const legacyRoutes = require('../../routes/admin-user-management');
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
  .use('/review', reviewRoutes)
  .use('/admin', adminRoutes)
  .use('/legacy', legacyRoutes);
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

describe.each(['/admin', '/legacy'])('bulk verification decisions at %s', prefix => {
  const oldEmailSetting = process.env.EMAIL_ENABLED;
  beforeEach(() => {
    process.env.EMAIL_ENABLED = 'true';
  });
  afterEach(() => {
    if (oldEmailSetting === undefined) {delete process.env.EMAIL_ENABLED;}
    else {process.env.EMAIL_ENABLED = oldEmailSetting;}
  });
  const endpoint = action => `${prefix}/suppliers/bulk-${action}`;

  test('approval saves the same verified fields and attributable audit as an individual decision', async () => {
    const baseline = { ...stored('suppliers')[0], id: 'trade-2' };
    stored('suppliers').push(baseline);
    const single = await request(app)
      .post('/trade/suppliers/trade-1/approve')
      .send({ notes: 'Reviewed' })
      .expect(200);
    const bulk = await request(app)
      .post(endpoint('approve'))
      .send({ supplierIds: ['trade-2', 'trade-2', 'missing'], notes: 'Reviewed' })
      .expect(200);
    expect(bulk.body).toMatchObject({
      count: 1,
      unchangedCount: 0,
      failedCount: 1,
      success: false,
    });
    expect(bulk.body.results).toEqual([
      { id: 'trade-2', name: baseline.name, decision: 'saved', notification: 'no_address' },
      {
        id: 'missing',
        decision: 'failed',
        notification: 'not_attempted',
        error: 'Trade business not found',
      },
    ]);
    const fields = [
      'approved',
      'verified',
      'verifiedBy',
      'verificationStatus',
      'verificationNotes',
    ];
    for (const field of fields) {
      expect(stored('suppliers')[1][field]).toEqual(single.body.supplier[field]);
    }
    expect(stored('suppliers')[1].verifiedAt).toBeTruthy();
    expect(stored('audit_logs').map(log => [log.targetId, log.adminId, log.action])).toEqual([
      ['trade-1', admin.id, 'supplier_approved'],
      ['trade-2', admin.id, 'supplier_approved'],
    ]);
    const replay = await request(app)
      .post(endpoint('approve'))
      .send({ supplierIds: ['trade-2'] })
      .expect(200);
    expect(replay.body.results[0]).toMatchObject({
      decision: 'unchanged',
      notification: 'not_repeated',
    });
    expect(stored('audit_logs')).toHaveLength(2);
  });

  test('rejection reports saved decisions separately from provider acceptance, suppression, missing address and failure; retry changes nothing', async () => {
    const rows = stored('suppliers');
    rows[0].verificationRejectionCount = 2;
    rows[0].email = 'one@example.invalid';
    rows.push(
      { ...rows[0], id: 'trade-2', email: 'two@example.invalid' },
      { ...rows[0], id: 'trade-3', email: 'three@example.invalid' },
      { ...rows[0], id: 'trade-4', email: null },
      { ...rows[0], id: 'trade-5', email: 'five@example.invalid' }
    );
    vendor.sendMail.mockImplementation(async ({ to }) => {
      if (to === 'one@example.invalid') {
        return { provider: 'postmark', PostmarkMessageID: 'fixture', emailLogStatus: 'sent' };
      }
      if (to === 'two@example.invalid') {
        return { provider: 'outbox', status: 'disabled' };
      }
      if (to === 'three@example.invalid') {
        throw new Error('Synthetic provider unavailable');
      }
      return { MessageID: 'unknown-shape' };
    });
    const ids = rows.map(row => row.id);
    const payload = {
      supplierIds: [...ids, ids[0]],
      notes: ' <b>Incomplete</b> ',
      revisions: ids.map(id => ({ id, updatedAt: null })),
    };
    const result = await request(app).post(endpoint('reject')).send(payload).expect(200);
    expect(result.body).toMatchObject({ count: 5, unchangedCount: 0, failedCount: 0 });
    expect(result.body.results.map(row => row.notification)).toEqual([
      'accepted',
      'not_sent',
      'unconfirmed',
      'no_address',
      'unconfirmed',
    ]);
    for (const row of stored('suppliers')) {
      expect(row).toMatchObject({
        approved: false,
        verified: false,
        verifiedAt: null,
        verifiedBy: null,
        verificationStatus: 'rejected',
        verificationNotes: 'Incomplete',
        verificationRejectionCount: 3,
        rejectedBy: admin.id,
      });
    }
    expect(stored('audit_logs')).toHaveLength(5);
    expect(
      stored('audit_logs').every(
        log =>
          log.adminId === admin.id &&
          log.action === 'supplier_rejected' &&
          log.details.reason === 'Incomplete'
      )
    ).toBe(true);
    expect(vendor.sendMail).toHaveBeenCalledTimes(4);
    expect(vendor.sendMail.mock.calls[0][0].templateData.notesSection).toContain('Incomplete');
    const before = structuredClone(stored('suppliers'));
    const replay = await request(app).post(endpoint('reject')).send(payload).expect(200);
    expect(replay.body).toMatchObject({ count: 0, unchangedCount: 5, failedCount: 0 });
    expect(replay.body.results.every(row => row.notification === 'not_repeated')).toBe(true);
    expect(stored('suppliers')).toEqual(before);
    expect(stored('audit_logs')).toHaveLength(5);
    expect(vendor.sendMail).toHaveBeenCalledTimes(4);
    // A retry of the old displayed revision must not reject a newly resubmitted application.
    const row = stored('suppliers')[0];
    row.verificationStatus = 'pending_review';
    row.updatedAt = '2026-12-31T20:00:00.000Z';
    const stale = await request(app).post(endpoint('reject')).send(payload).expect(200);
    expect(stale.body.results[0]).toMatchObject({
      decision: 'failed',
      notification: 'not_attempted',
    });
    expect(row.verificationRejectionCount).toBe(3);
  });

  test('repairs contradictory legacy approval flags without repeating an existing decision or its notification', async () => {
    const supplier = stored('suppliers')[0];
    Object.assign(supplier, {
      approved: false,
      rejected: true,
      verified: true,
      verificationStatus: 'approved',
      verificationRejectionCount: 2,
      verifiedAt: '2026-12-30T12:00:00.000Z',
      verifiedBy: 'old-admin',
      verificationNotes: 'Historic decision',
      email: 'fixture@example.invalid',
    });
    const payload = { supplierIds: ['trade-1'], notes: 'New notes' };
    const receipt = await request(app).post(endpoint('approve')).send(payload).expect(200);
    expect(receipt.body.results[0]).toMatchObject({
      decision: 'saved',
      repaired: true,
      notification: 'not_repeated',
    });
    expect(stored('suppliers')[0]).toMatchObject({
      approved: true,
      rejected: false,
      verified: true,
      verificationStatus: 'approved',
      verificationRejectionCount: 2,
      verifiedAt: '2026-12-30T12:00:00.000Z',
      verifiedBy: 'old-admin',
      verificationNotes: 'Historic decision',
    });
    expect(stored('audit_logs')[0].details.repairedLegacyFlags).toBe(true);
    expect(vendor.sendMail).not.toHaveBeenCalled();
    const replay = await request(app).post(endpoint('approve')).send(payload).expect(200);
    expect(replay.body.results[0].decision).toBe('unchanged');
    expect(stored('audit_logs')).toHaveLength(1);
  });

  test('new approval clears old rejection flag and disabled email cannot reach the provider', async () => {
    process.env.EMAIL_ENABLED = 'false';
    Object.assign(stored('suppliers')[0], {
      approved: false,
      rejected: true,
      verified: false,
      verificationStatus: 'rejected',
      verificationRejectionCount: 3,
      email: 'fixture@example.invalid',
    });
    const response = await request(app)
      .post(endpoint('approve'))
      .send({ supplierIds: ['trade-1'] })
      .expect(200);
    expect(response.body.results[0]).toMatchObject({ decision: 'saved', notification: 'not_sent' });
    expect(stored('suppliers')[0]).toMatchObject({
      approved: true,
      rejected: false,
      verified: true,
      verificationStatus: 'approved',
      verificationRejectionCount: 3,
    });
    expect(vendor.sendMail).not.toHaveBeenCalled();
  });

  test('blank rejection and disallowed transitions or failed audits cannot become success receipts', async () => {
    await request(app)
      .post(endpoint('reject'))
      .send({ supplierIds: ['trade-1'], notes: '<b></b>' })
      .expect(400);
    await request(app)
      .post(endpoint('approve'))
      .send({ supplierIds: ['trade-1'], approved: false })
      .expect(400);
    stored('suppliers').push({ id: 'needs', verificationStatus: 'needs_changes', verified: false });
    fixtureDb.insertOne.mockResolvedValueOnce(null);
    const response = await request(app)
      .post(endpoint('approve'))
      .send({ supplierIds: ['trade-1', 'needs'] })
      .expect(200);
    expect(response.body).toMatchObject({
      count: 0,
      failedCount: 2,
      unchangedCount: 0,
      success: false,
    });
    expect(
      response.body.results.every(
        row => row.decision === 'failed' && row.notification === 'not_attempted'
      )
    ).toBe(true);
    expect(stored('suppliers')[0].verificationStatus).toBe('pending_review');
    expect(stored('audit_logs')).toEqual([]);
    expect(vendor.sendMail).not.toHaveBeenCalled();
    expect(cache.invalidate).not.toHaveBeenCalled();
  });
});
