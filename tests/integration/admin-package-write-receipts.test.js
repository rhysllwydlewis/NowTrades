'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db-unified', () => require('../helpers/fake-db-unified'));
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'fixture-staff', email: 'staff@example.invalid', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../routes/suppliers', () => ({ invalidatePackageCaches: jest.fn() }));

const db = require('../../db-unified');
db.uid = prefix => `${prefix}_${require('node:crypto').randomUUID()}`;
const { invalidatePackageCaches } = require('../../routes/suppliers');
const pass = (_req, _res, next) => next();
const packageRoutes = require('../../routes/packages');
const processAndSaveImage = jest.fn(async () => ({ optimized: '/api/photos/new-fixture' }));
packageRoutes.initializeDependencies({
  dbUnified: db,
  authRequired(req, _res, next) {
    req.user = { id: 'fixture-staff', role: 'admin', email: 'staff@example.invalid' };
    next();
  },
  roleRequired: () => pass,
  requireVerifiedUser: pass,
  requireApprovedSupplier: pass,
  csrfProtection: pass,
  featureRequired: () => pass,
  writeLimiter: pass,
  photoUpload: {
    upload: {
      single: () => (req, _res, next) => {
        req.file = {
          buffer: Buffer.from('inert fixture'),
          originalname: 'fixture.jpg',
          size: 13,
          mimetype: 'image/jpeg',
        };
        next();
      },
    },
    processAndSaveImage,
  },
  uploadValidation: {},
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  uid: db.uid,
});
const app = express()
  .use(express.json())
  .use('/api/admin', require('../../routes/admin'))
  .use('/api/admin', require('../../routes/admin-user-management'))
  .use('/api', packageRoutes);
const create = title =>
  request(app).post('/api/admin/packages').send({
    supplierId: 'supplier-fixture',
    title,
    price_display: '£150',
    approved: false,
    featured: false,
  });
const edit = (id, title) =>
  request(app).put(`/api/admin/packages/${id}`).send({ title, price_display: '£200' });
const flag = (id, path, value) =>
  request(app)
    .post(`/api/admin/packages/${id}/${path}`)
    .send(path === 'approve' ? { approved: value } : { featured: value });
const row = id => db.__store().packages.find(item => item.id === id);
const audits = () => db.__store().audit_logs || [];

beforeEach(() => {
  jest.clearAllMocks();
  db.__reset({
    suppliers: [{ id: 'supplier-fixture' }],
    packages: [
      {
        id: 'pkg-fixture-1',
        supplierId: 'supplier-fixture',
        title: 'Garden repair',
        slug: 'garden-repair',
        approved: false,
        featured: false,
        updatedAt: '2026-12-30T00:00:00.000Z',
        versionHistory: [],
      },
      {
        id: 'pkg-fixture-2',
        supplierId: 'supplier-fixture',
        title: 'Roof repair',
        slug: 'roof-repair',
        approved: false,
        featured: true,
        updatedAt: '2026-12-30T00:00:00.000Z',
        versionHistory: [],
      },
    ],
    audit_logs: [],
  });
});

test('unconfirmed create/duplicate store no row or successful audit; confirmed create is retrievable', async () => {
  db.insertOne.mockResolvedValueOnce(null);
  const failed = await create('Synthetic new service');
  expect(failed.status).toBe(503);
  expect(failed.body.package).toBeUndefined();
  expect(db.__store().packages).toHaveLength(2);
  expect(audits()).toHaveLength(0);
  db.insertOne.mockResolvedValueOnce(null);
  const duplicated = await request(app).post('/api/admin/packages/pkg-fixture-1/duplicate');
  expect(duplicated.status).toBe(503);
  expect(db.__store().packages).toHaveLength(2);
  expect(audits()).toHaveLength(0);
  const result = await create('Synthetic new service');
  expect(result.status).toBe(201);
  expect(result.body).toMatchObject({ success: true, changed: true, outcome: 'changed' });
  expect(row(result.body.package.id)).toMatchObject(result.body.package);
  expect(audits()).toEqual([
    expect.objectContaining({ targetId: result.body.package.id, action: 'package_created' }),
  ]);
});

test('failed edit and failed audit roll back and do not invalidate caches or advance history', async () => {
  const original = structuredClone(row('pkg-fixture-1'));
  db.updateOne.mockResolvedValueOnce(false);
  const failed = await edit('pkg-fixture-1', 'Draft replacement');
  expect(failed.status).toBe(409);
  expect(row('pkg-fixture-1')).toEqual(original);
  expect(audits()).toHaveLength(0);
  db.__failOn('audit_logs');
  const badAudit = await edit('pkg-fixture-1', 'Draft replacement');
  expect(badAudit.status).toBe(503);
  expect(row('pkg-fixture-1')).toEqual(original);
  expect(audits()).toHaveLength(0);
  expect(invalidatePackageCaches).not.toHaveBeenCalled();
});

test('repeated changes keep latest prior usable snapshots flat and bounded; no-op does not add an audit or revision', async () => {
  const old = {
    timestamp: '2026-12-28T00:00:00.000Z',
    editedBy: 'old-staff',
    previousState: { title: 'Earlier one' },
  };
  row('pkg-fixture-1').versionHistory = [
    old,
    {
      timestamp: '2026-12-29T00:00:00.000Z',
      editedBy: 'old-staff',
      previousState: { title: 'Earlier two', versionHistory: [old] },
    },
  ];
  expect((await edit('pkg-fixture-1', 'Revised 1')).status).toBe(200);
  expect(row('pkg-fixture-1').versionHistory.map(item => item.previousState.title)).toEqual([
    'Earlier one',
    'Earlier two',
    'Garden repair',
  ]);
  for (let n = 2; n <= 25; n++) {
    const result = await edit('pkg-fixture-1', `Revised ${n}`);
    expect(result.status).toBe(200);
    expect(result.body.outcome).toBe('changed');
  }
  const changed = structuredClone(row('pkg-fixture-1'));
  expect(changed.versionHistory).toHaveLength(20);
  expect(changed.versionHistory.map(item => item.previousState.title)).toEqual(
    Array.from({ length: 20 }, (_, index) => `Revised ${index + 5}`)
  );
  expect(
    changed.versionHistory.every(item => !Object.hasOwn(item.previousState, 'versionHistory'))
  ).toBe(true);
  expect(JSON.stringify(changed.versionHistory).length).toBeLessThan(15000);
  const repeated = await edit('pkg-fixture-1', 'Revised 25');
  expect(repeated.body).toMatchObject({ outcome: 'skipped', changed: false });
  expect(row('pkg-fixture-1')).toEqual(changed);
  expect(audits()).toHaveLength(25);
});

test('single and bulk changes report real outcomes and omit failed/skipped audits', async () => {
  db.updateOne.mockResolvedValueOnce(false);
  expect((await flag('pkg-fixture-1', 'approve', true)).status).toBe(409);
  expect(row('pkg-fixture-1').approved).toBe(false);
  expect(audits()).toHaveLength(0);
  const result = await flag('pkg-fixture-1', 'approve', true);
  expect(result.body).toMatchObject({
    outcome: 'changed',
    changed: true,
    package: { approved: true },
  });
  expect((await flag('pkg-fixture-1', 'approve', true)).body.outcome).toBe('skipped');
  expect(audits()).toHaveLength(1);
  const batch = await request(app)
    .post('/api/admin/packages/bulk-feature')
    .send({
      packageIds: ['pkg-fixture-1', 'pkg-fixture-2', 'pkg-missing', 'pkg-fixture-1'],
      featured: true,
    });
  expect(batch.status).toBe(200);
  expect(batch.body).toMatchObject({
    success: false,
    updatedCount: 1,
    skippedCount: 1,
    failedCount: 1,
    results: [
      { id: 'pkg-fixture-1', outcome: 'changed' },
      { id: 'pkg-fixture-2', outcome: 'skipped' },
      { id: 'pkg-missing', outcome: 'failed' },
    ],
  });
  expect(audits()).toHaveLength(2);
  expect(row('pkg-fixture-1').featured).toBe(true);
});

test('generic v2 package rejections preserve reason and audit only an actual change', async () => {
  const { batchReject } = require('../../services/adminService');
  const actor = { id: 'fixture-staff', email: 'staff@example.invalid', role: 'admin' };
  const first = await batchReject({
    type: 'packages',
    ids: ['pkg-fixture-1'],
    actor,
    reason: 'Synthetic review',
  });
  expect(first.data).toMatchObject({ rejected: 1, skipped: 0, failed: 0 });
  expect(row('pkg-fixture-1')).toMatchObject({
    approved: false,
    rejectionReason: 'Synthetic review',
    rejectedBy: 'fixture-staff',
  });
  const retry = await batchReject({
    type: 'packages',
    ids: ['pkg-fixture-1'],
    actor,
    reason: 'Synthetic review',
  });
  expect(retry.data).toMatchObject({ rejected: 0, skipped: 1, failed: 0 });
  expect(audits()).toHaveLength(1);
});

const attachImage = () => request(app).post('/api/admin/packages/pkg-fixture-1/image').send({});

test('image-only edit and metadata no-op share one verified flat revision and audit', async () => {
  const prior = row('pkg-fixture-1');
  prior.image = '/api/photos/old-fixture';
  prior.gallery = [];
  const result = await attachImage();
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    ok: true,
    success: true,
    changed: true,
    outcome: 'changed',
    imageUrl: '/api/photos/new-fixture',
  });
  const saved = structuredClone(row('pkg-fixture-1'));
  expect(saved.image).toBe(result.body.imageUrl);
  expect(saved.gallery).toEqual([expect.objectContaining({ url: result.body.imageUrl })]);
  expect(saved.versionHistory).toEqual([
    expect.objectContaining({
      previousState: expect.objectContaining({ image: '/api/photos/old-fixture' }),
    }),
  ]);
  expect(saved.versionHistory[0].previousState).not.toHaveProperty('versionHistory');
  expect(audits()).toEqual([
    expect.objectContaining({
      targetId: saved.id,
      action: 'package_edited',
      details: expect.objectContaining({ source: 'image_upload' }),
    }),
  ]);
  expect(invalidatePackageCaches).toHaveBeenCalledTimes(1);
  const retry = await attachImage();
  expect(retry.body).toMatchObject({ ok: true, changed: false, outcome: 'skipped' });
  const editResult = await request(app)
    .put('/api/admin/packages/pkg-fixture-1')
    .send({ image: saved.image });
  expect(editResult.body).toMatchObject({ changed: false, outcome: 'skipped' });
  expect(row(saved.id)).toEqual(saved);
  expect(audits()).toHaveLength(1);
  expect(invalidatePackageCaches).toHaveBeenCalledTimes(1);
});

test.each(['write', 'readback', 'audit'])(
  'image attachment %s failure rolls metadata and audit back',
  async failedStep => {
    const previous = row('pkg-fixture-1');
    previous.image = '/api/photos/old-fixture';
    previous.gallery = [];
    const original = structuredClone(previous);
    const find = db.findOne.getMockImplementation();
    if (failedStep === 'write') {
      db.updateOne.mockResolvedValueOnce(false);
    }
    if (failedStep === 'readback') {
      let packageReads = 0;
      db.findOne.mockImplementation((collection, filter, options) => {
        if (collection === 'packages' && ++packageReads === 3) {
          return Promise.resolve(null);
        }
        return find(collection, filter, options);
      });
    }
    if (failedStep === 'audit') {
      db.__failOn('audit_logs');
    }
    try {
      const refused = await attachImage();
      expect(refused.status).toBe(failedStep === 'write' ? 409 : 503);
      expect(refused.body).toMatchObject({ success: false, outcome: 'failed' });
      expect(refused.body.package).toBeUndefined();
      expect(row(original.id)).toEqual(original);
      expect(audits()).toHaveLength(0);
      expect(invalidatePackageCaches).not.toHaveBeenCalled();
    } finally {
      db.findOne.mockImplementation(find);
      db.__failOn();
    }
    expect((await attachImage()).body).toMatchObject({ changed: true, outcome: 'changed' });
    expect(row(original.id).versionHistory).toHaveLength(1);
    expect(audits()).toHaveLength(1);
  }
);

test('image preparation does not overwrite an intervening ordinary edit', async () => {
  const prior = row('pkg-fixture-1');
  prior.image = '/api/photos/old-fixture';
  processAndSaveImage.mockImplementationOnce(async () => {
    row(prior.id).updatedAt = '2026-12-30T01:00:00.000Z';
    row(prior.id).title = 'Later confirmed edit';
    return { optimized: '/api/photos/new-fixture' };
  });
  const refused = await attachImage();
  expect(refused.status).toBe(409);
  expect(refused.body).toMatchObject({ outcome: 'failed', code: 'PACKAGE_CHANGED' });
  expect(row(prior.id)).toMatchObject({
    image: '/api/photos/old-fixture',
    title: 'Later confirmed edit',
    updatedAt: '2026-12-30T01:00:00.000Z',
  });
  expect(audits()).toHaveLength(0);
});

test('service upload policy is the server-derived supplier image contract', async () => {
  const response = await request(app).get('/api/admin/packages/image-upload-policy').expect(200);
  const expected = require('../../utils/uploadValidation').getSupplierImageUploadPolicy();
  expect(response.body.policy).toEqual(expected);
});

test('ordinary service presentation field validation rejects before persistence or audit', async () => {
  const previous = structuredClone(row('pkg-fixture-1'));
  const response = await request(app).put('/api/admin/packages/pkg-fixture-1').send({ featured: 'yes' });
  expect(response.status).toBe(400);
  expect(response.body).toMatchObject({ error: 'featured must be a boolean', code: 'FIELD_INVALID' });
  expect(db.updateOne).not.toHaveBeenCalled();
  expect(row(previous.id)).toEqual(previous);
  expect(audits()).toHaveLength(0);
  expect(invalidatePackageCaches).not.toHaveBeenCalled();
});

test('price and deliberate title edits preserve each published service permalink', async () => {
  const first = row('pkg-fixture-1');
  const second = row('pkg-fixture-2');
  first.title = second.title = 'Boiler service';
  first.slug = 'boiler-service-fixture-a';
  second.slug = 'boiler-service-fixture-b';
  second.supplierId = 'other-trade';
  for (const service of [first, second]) {
    const result = await edit(service.id, 'Boiler service');
    expect(result.status).toBe(200);
    expect(result.body.package.slug).toBe(service.slug);
  }
  const renamed = await edit(first.id, 'Boiler service fixture b');
  expect(renamed.status).toBe(200);
  expect(renamed.body.package.slug).toBe('boiler-service-fixture-a');
  expect(row(second.id).slug).toBe('boiler-service-fixture-b');
  expect(audits().every(audit => !audit.details?.changes?.slug)).toBe(true);
});

test('admin filtering and edits agree on stored legacy ownership without rewriting it', async () => {
  const legacy = row('pkg-fixture-2');
  delete legacy.supplierId;
  legacy.supplier_id = 'supplier-fixture';
  const list = await request(app).get('/api/admin/packages?supplierId=supplier-fixture');
  expect(list.status).toBe(200);
  expect(list.body.items.map(item => item.id)).toEqual(
    expect.arrayContaining(['pkg-fixture-1', 'pkg-fixture-2'])
  );
  const updated = await request(app).put('/api/admin/packages/pkg-fixture-2').send({
    supplierId: 'supplier-fixture',
    title: legacy.title,
    price_display: '£175',
  });
  expect(updated.status).toBe(200);
  expect(updated.body.package.supplier_id).toBe('supplier-fixture');
  expect(updated.body.package).not.toHaveProperty('supplierId');
  // Canonical ownership takes precedence over an outdated historical alias.
  row('pkg-fixture-1').supplier_id = 'unrelated-trade';
  const unrelated = await request(app).get('/api/admin/packages?supplierId=unrelated-trade');
  expect(unrelated.body.items).toEqual([]);
});
