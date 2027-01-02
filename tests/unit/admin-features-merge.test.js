'use strict';

/**
 * Regression test for the PUT /api/admin/settings/features overwrite bug.
 *
 * Several admin pages (Reviews, Photos, Suppliers) each PUT only their own
 * single feature flag to this endpoint — e.g. admin-reviews-init.js sends
 * only { autoApproveReviews }. The Admin Settings page's "Save Feature
 * Flags" button sends only the 11 flags it renders, omitting
 * photoAutoApprove / autoApproveReviews / autoApproveSupplierVerification.
 *
 * Before the fix, the handler built `newFeatures` purely from the request
 * body and assigned it wholesale to `settings.features`, so any partial
 * save silently reset every flag it didn't mention back to hardcoded
 * defaults. This test exercises the real route handler end-to-end and
 * asserts a partial update preserves unrelated flags.
 */

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, res, next) => {
    req.user = { id: 'admin-1', email: 'admin@example.com', role: 'admin' };
    return next();
  },
  roleRequired: () => (req, res, next) => next(),
}));

jest.mock('../../middleware/csrf', () => ({
  csrfProtection: (req, res, next) => next(),
}));

jest.mock('../../middleware/rateLimits', () => {
  const passthrough = (_req, _res, next) => next();
  return new Proxy(
    {},
    {
      get: () => passthrough,
    }
  );
});

jest.mock('../../middleware/audit', () => ({
  auditLog: jest.fn(),
  AUDIT_ACTIONS: {},
}));

let mockStoredSettings = {};

const mockFind = jest.fn(async () => []);
const mockUpdateOne = jest.fn(async () => true);
const mockFindOne = jest.fn(async () => null);

jest.mock('../../db-unified', () => ({
  read: jest.fn(async collection => (collection === 'settings' ? mockStoredSettings : {})),
  writeAndVerify: jest.fn(async (collection, data) => {
    if (collection === 'settings') {
      mockStoredSettings = data;
    }
    return { success: true, verified: true, data };
  }),
  write: jest.fn(async () => true),
  find: (...args) => mockFind(...args),
  findOne: (...args) => mockFindOne(...args),
  updateOne: (...args) => mockUpdateOne(...args),
  getDatabaseStatus: jest.fn(() => ({ state: 'completed', type: 'local', connected: true })),
  getQueryMetrics: jest.fn(() => ({ totalQueries: 0, avgQueryTime: 0, slowQueries: 0 })),
}));

const express = require('express');
const request = require('supertest');

function buildApp() {
  const adminRoutes = require('../../routes/admin');
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);
  return app;
}

describe('PUT /api/admin/settings/features — partial-update merge behavior', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFind.mockReset().mockResolvedValue([]);
    mockUpdateOne.mockReset().mockResolvedValue(true);
    mockFindOne.mockReset().mockResolvedValue(null);
    mockStoredSettings = {
      features: {
        registration: false, // stale legacy data should be repaired on the next save
        supplierApplications: true,
        reviews: true,
        photoUploads: true,
        supportTickets: true,
        pexelsCollage: false,
        requirePackageApproval: true, // also deliberately enabled
        requirePublicCalendarApproval: false,
        photoAutoApprove: false, // deliberately turned off from the Photos page
        autoApproveReviews: false, // deliberately turned off from the Reviews page
        autoApproveSupplierVerification: true, // deliberately turned on from the Suppliers page
        marketplaceAvailability: false,
        quoteBooking: false,
        bookingPayments: false,
      },
    };
  });

  it('does not reset flags omitted by a single-flag save from another admin page', async () => {
    const app = buildApp();

    // Simulates admin-reviews-init.js: PUT only the one flag it owns.
    const res = await request(app)
      .put('/api/admin/settings/features')
      .send({ autoApproveReviews: true });

    expect(res.status).toBe(200);
    const saved = mockStoredSettings.features;

    // The flag that was actually sent should change.
    expect(saved.autoApproveReviews).toBe(true);

    // Everything else — set by other pages/admins — must survive untouched.
    expect(saved.registration).toBe(true);
    expect(saved.requirePackageApproval).toBe(true);
    expect(saved.photoAutoApprove).toBe(false);
    expect(saved.autoApproveSupplierVerification).toBe(true);
  });

  it.each([
    ['photoAutoApprove', { autoApproveReviews: true }],
    ['autoApproveReviews', { photoAutoApprove: true }],
    ['photoAutoApprove', { pexelsCollage: true }],
  ])('does not implicitly enable malformed omitted policy %s', async (field, change) => {
    const app = buildApp();
    mockStoredSettings.features[field] = 'unknown';
    const before = structuredClone(mockStoredSettings);
    expect((await request(app).get('/api/admin/settings/features')).status).toBe(500);
    const res = await request(app).put('/api/admin/settings/features').send(change);
    expect(res.status).toBe(409);
    expect(res.body.fields).toEqual([field]);
    expect(mockStoredSettings).toEqual(before);
    expect(require('../../db-unified').writeAndVerify).not.toHaveBeenCalled();
  });

  it('permits an explicit validated repair without resetting known peer policy', async () => {
    const app = buildApp();
    mockStoredSettings.features.photoAutoApprove = 'unknown';
    const res = await request(app)
      .put('/api/admin/settings/features')
      .send({ photoAutoApprove: false });
    expect(res.status).toBe(200);
    expect(mockStoredSettings.features.photoAutoApprove).toBe(false);
    expect(mockStoredSettings.features.autoApproveReviews).toBe(false);
    expect((await request(app).get('/api/admin/settings/features')).body).toMatchObject({
      photoAutoApprove: false,
      autoApproveReviews: false,
    });
  });

  it('does not interpret an invalid stored feature container as default ON', async () => {
    const app = buildApp();
    mockStoredSettings.features = 'unknown';
    expect((await request(app).get('/api/admin/settings/features')).status).toBe(500);
    expect(
      (await request(app).put('/api/admin/settings/features').send({ autoApproveReviews: true }))
        .status
    ).toBe(500);
    expect(mockStoredSettings.features).toBe('unknown');
    expect(require('../../db-unified').writeAndVerify).not.toHaveBeenCalled();
  });

  it('rejects attempts to disable core platform features', async () => {
    const app = buildApp();

    const res = await request(app)
      .put('/api/admin/settings/features')
      .send({ registration: false, reviews: false });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'Core platform features are permanently enabled',
      code: 'CORE_FEATURE_LOCKED_ON',
      fields: ['registration', 'reviews'],
    });
  });

  it('does not reset photoAutoApprove/autoApproveReviews/autoApproveSupplierVerification when Admin Settings saves its own 11 flags', async () => {
    const app = buildApp();

    // Simulates the Save Feature Flags button on /admin-settings, which
    // never sends these three cross-page-owned flags.
    const res = await request(app).put('/api/admin/settings/features').send({
      registration: true,
      supplierApplications: true,
      reviews: true,
      photoUploads: true,
      supportTickets: true,
      pexelsCollage: false,
      requirePackageApproval: true,
      requirePublicCalendarApproval: false,
      marketplaceAvailability: false,
      quoteBooking: false,
      bookingPayments: false,
    });

    expect(res.status).toBe(200);
    const saved = mockStoredSettings.features;

    expect(saved.registration).toBe(true);
    // These three must retain their previously-stored values, not fall back
    // to hardcoded defaults just because this request didn't mention them.
    expect(saved.photoAutoApprove).toBe(false);
    expect(saved.autoApproveReviews).toBe(false);
    expect(saved.autoApproveSupplierVerification).toBe(true);
  });

  it('only runs the bulk supplier auto-approve migration on the false→true transition, not on every save that merely preserves an already-true flag', async () => {
    const app = buildApp();

    // autoApproveSupplierVerification is already true in stored settings
    // (see beforeEach) and this request doesn't touch it — merge() will
    // keep it true, but that must not be treated as a fresh "enable".
    await request(app).put('/api/admin/settings/features').send({ registration: true });
    expect(mockFind).not.toHaveBeenCalled();

    // A real transition (false → true) should still trigger the migration.
    mockStoredSettings.features.autoApproveSupplierVerification = false;
    await request(app)
      .put('/api/admin/settings/features')
      .send({ autoApproveSupplierVerification: true });
    expect(mockFind).toHaveBeenCalledWith('suppliers', expect.any(Object), {
      requireCurrent: true,
    });
  });

  it('keeps the existing approval scope and counts only unique acknowledged current receipts', async () => {
    mockStoredSettings.features.autoApproveSupplierVerification = false;
    const records = [
      { id: 'waiting', approved: false, verificationStatus: 'pending_review' },
      { id: 'listed', approved: true, verificationStatus: 'pending_review' },
      { id: 'fresh', approved: false, verificationStatus: 'unverified' },
      { id: 'already', approved: true, verificationStatus: 'approved' },
      { id: 'rejected', approved: false, verificationStatus: 'rejected' },
      { id: 'changes', approved: false, verificationStatus: 'needs_changes' },
      { id: 'suspended', approved: false, verificationStatus: 'suspended' },
      { id: 'quarantined', approved: false, seoQuarantined: true },
    ];
    mockFind.mockResolvedValue(records);
    const persisted = new Map();
    mockUpdateOne.mockImplementation(async (_collection, { id }, { $set }) => {
      persisted.set(id, { id, ...$set });
      return true;
    });
    mockFindOne.mockImplementation(async (_collection, { id }) => persisted.get(id));
    const res = await request(buildApp())
      .put('/api/admin/settings/features')
      .send({ autoApproveSupplierVerification: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      features: { autoApproveSupplierVerification: true },
      bulkAutoApproved: 3,
      bulkAutoApproval: {
        status: 'complete',
        scanComplete: true,
        attempted: 3,
        confirmed: 3,
        unconfirmedAttempts: 0,
      },
    });
    expect(mockUpdateOne.mock.calls.map(call => call[1])).toEqual([
      { id: 'waiting' },
      { id: 'listed' },
      { id: 'fresh' },
    ]);
    for (const id of ['waiting', 'listed', 'fresh']) {
      expect(mockUpdateOne).toHaveBeenCalledWith(
        'suppliers',
        { id },
        {
          $set: {
            approved: true,
            approvedAt: expect.any(String),
            approvedBy: 'system',
            verified: true,
            verificationStatus: 'approved',
            updatedAt: expect.any(String),
          },
        }
      );
      expect(mockFindOne).toHaveBeenCalledWith('suppliers', { id }, { requireCurrent: true });
    }
    expect(require('../../middleware/audit').auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SUPPLIERS_BULK_AUTO_APPROVED',
        details: { count: 3, triggeredBy: 'autoApproveSupplierVerification' },
      })
    );
  });

  it('reports false, malformed, mismatching and unreadable receipts as unconfirmed without retry', async () => {
    mockStoredSettings.features.autoApproveSupplierVerification = false;
    const ids = ['false-ack', 'malformed-ack', 'missing', 'mismatch', 'unreadable', 'confirmed'];
    mockFind.mockResolvedValue(ids.map(id => ({ id, approved: false })));
    const persisted = new Map();
    mockUpdateOne.mockImplementation(async (_collection, { id }, { $set }) => {
      persisted.set(id, { id, ...$set });
      if (id === 'false-ack') {return false;}
      if (id === 'malformed-ack') {return { success: true };}
      return true;
    });
    mockFindOne.mockImplementation(async (_collection, { id }) => {
      if (id === 'unreadable') {throw new Error('synthetic unavailable read');}
      if (id === 'missing') {return null;}
      if (id === 'mismatch') {return { ...persisted.get(id), approvedBy: 'other' };}
      return persisted.get(id);
    });
    const app = buildApp();
    const res = await request(app)
      .put('/api/admin/settings/features')
      .send({ autoApproveSupplierVerification: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      features: { autoApproveSupplierVerification: true },
      bulkAutoApproved: 1,
      bulkAutoApproval: {
        status: 'partial',
        scanComplete: true,
        attempted: 6,
        confirmed: 1,
        unconfirmedAttempts: 5,
      },
    });
    expect(mockUpdateOne.mock.calls.map(call => call[1].id)).toEqual(ids);
    expect(mockFindOne.mock.calls.map(call => call[1].id)).toEqual(ids.slice(2));
    expect(require('../../middleware/audit').auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SUPPLIERS_BULK_AUTO_APPROVED',
        details: { count: 1, triggeredBy: 'autoApproveSupplierVerification' },
      })
    );
    const again = await request(app)
      .put('/api/admin/settings/features')
      .send({ autoApproveSupplierVerification: true });
    expect(again.body.bulkAutoApproval).toEqual({
      status: 'not_run',
      scanComplete: false,
      attempted: 0,
      confirmed: 0,
      unconfirmedAttempts: 0,
    });
    expect(mockUpdateOne).toHaveBeenCalledTimes(ids.length);
  });

  it('distinguishes an unavailable candidate scan from a complete empty scan', async () => {
    mockStoredSettings.features.autoApproveSupplierVerification = false;
    mockFind.mockRejectedValueOnce(new Error('synthetic strict read failure'));
    const app = buildApp();
    const failed = await request(app)
      .put('/api/admin/settings/features')
      .send({ autoApproveSupplierVerification: true });
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({
      success: true,
      features: { autoApproveSupplierVerification: true },
      bulkAutoApproved: 0,
      bulkAutoApproval: {
        status: 'unconfirmed',
        scanComplete: false,
        attempted: 0,
        confirmed: 0,
        unconfirmedAttempts: 0,
      },
    });
    expect(mockUpdateOne).not.toHaveBeenCalled();
    mockStoredSettings.features.autoApproveSupplierVerification = false;
    const empty = await request(app)
      .put('/api/admin/settings/features')
      .send({ autoApproveSupplierVerification: true });
    expect(empty.body.bulkAutoApproval).toEqual({
      status: 'complete',
      scanComplete: true,
      attempted: 0,
      confirmed: 0,
      unconfirmedAttempts: 0,
    });
  });

  it('retains a verified lower bound when the existing migration aborts on a thrown write', async () => {
    mockStoredSettings.features.autoApproveSupplierVerification = false;
    mockFind.mockResolvedValue(['first', 'interrupted', 'not-attempted'].map(id => ({ id })));
    let first;
    mockUpdateOne.mockImplementation(async (_collection, { id }, { $set }) => {
      if (id === 'interrupted') {throw new Error('synthetic interrupted write');}
      first = { id, ...$set };
      return true;
    });
    mockFindOne.mockImplementation(async () => first);
    const res = await request(buildApp())
      .put('/api/admin/settings/features')
      .send({ autoApproveSupplierVerification: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      bulkAutoApproved: 1,
      bulkAutoApproval: {
        status: 'unconfirmed',
        scanComplete: false,
        attempted: 2,
        confirmed: 1,
        unconfirmedAttempts: 1,
      },
    });
    expect(mockUpdateOne.mock.calls.map(call => call[1].id)).toEqual(['first', 'interrupted']);
    expect(mockFindOne).toHaveBeenCalledTimes(1);
  });

  it('does not count a repeated identity twice even when its receipt is acknowledged', async () => {
    mockStoredSettings.features.autoApproveSupplierVerification = false;
    mockFind.mockResolvedValue([{ id: 'same' }, { id: 'same' }]);
    let current;
    mockUpdateOne.mockImplementation(async (_collection, { id }, { $set }) => {
      current = { id, ...$set };
      return true;
    });
    mockFindOne.mockImplementation(async () => current);
    const res = await request(buildApp())
      .put('/api/admin/settings/features')
      .send({ autoApproveSupplierVerification: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      bulkAutoApproved: 1,
      bulkAutoApproval: {
        status: 'partial',
        scanComplete: true,
        attempted: 2,
        confirmed: 1,
        unconfirmedAttempts: 1,
      },
    });
    expect(mockUpdateOne).toHaveBeenCalledTimes(2);
  });
});

describe('GET /api/admin/db-status — real query metrics instead of a fake "now" timestamp', () => {
  it('returns real query performance metrics from db-unified', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/admin/db-status');

    expect(res.status).toBe(200);
    expect(res.body.dbType).toBe('local');
    expect(res.body.queryMetrics).toEqual({
      totalQueries: 0,
      avgQueryTimeMs: 0,
      slowQueries: 0,
    });
  });
});

describe('GET /api/admin/settings/system-info — real version instead of a hardcoded stale string', () => {
  it('reads the version from package.json and the live DB backend type', async () => {
    const app = buildApp();
    const res = await request(app).get('/api/admin/settings/system-info');

    const { version: pkgVersion } = require('../../package.json');
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(`v${pkgVersion}`);
    expect(res.body.database).toBe('Local File Store');
  });
});

describe('PUT /api/admin/settings/email-automation — cron expression validation', () => {
  it('rejects an unparseable cron expression with a 400', async () => {
    const app = buildApp();
    const res = await request(app)
      .put('/api/admin/settings/email-automation')
      .send({ cron: 'not a real cron expression' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid cron expression/);
    // Nothing should have been persisted.
    expect(mockStoredSettings.emailAutomation).toBeUndefined();
  });

  it('accepts a valid cron expression', async () => {
    const app = buildApp();
    const res = await request(app)
      .put('/api/admin/settings/email-automation')
      .send({ cron: '0 9 * * *', enabled: true });

    expect(res.status).toBe(200);
    expect(mockStoredSettings.emailAutomation.actionPrompts.cron).toBe('0 9 * * *');
  });
});
