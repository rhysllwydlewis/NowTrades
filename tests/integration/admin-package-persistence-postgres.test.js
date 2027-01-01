'use strict';

const t = process.env.ADMIN_PACKAGE_PERSISTENCE_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'fixture-staff', email: 'staff@example.invalid', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../routes/suppliers', () => ({ invalidatePackageCaches: jest.fn() }));

t(
  'native disposable PostgreSQL confirms create/edit/flag receipts, bounded history and atomic rollback',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(process.env.NODE_ENV).toBe('test');
    expect(process.env.CI).toBe('true');
    expect(process.env.NOWTRADES_LOCAL_ACCEPTANCE).toBe('true');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { randomUUID } = require('node:crypto');
    const express = require('express');
    const request = require('supertest');
    const db = require('../../db-unified');
    const adapter = require('../../db');
    const key = `qa-service-${randomUUID()}`;
    const strict = { throwOnError: true, requireCurrent: true };
    const ids = [];
    const pass = (_req, _res, next) => next();
    const packageRoutes = require('../../routes/packages');
    const mockImageUrl = `/api/photos/${key}-fixture`;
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
        processAndSaveImage: async () => ({ optimized: mockImageUrl }),
      },
      uploadValidation: {},
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      uid: db.uid,
    });
    const app = express()
      .use(express.json())
      .use('/admin', require('../../routes/admin'))
      .use('/admin', require('../../routes/admin-user-management'))
      .use('/', packageRoutes);
    const create = title =>
      request(app)
        .post('/admin/packages')
        .send({ supplierId: key, title, price_display: '£150', approved: false, featured: false });
    await db.initializeDatabase();
    try {
      await db.insertOne(
        'suppliers',
        { id: key, name: 'Synthetic trade', email: `${key}@example.invalid` },
        strict
      );
      const created = await create(key);
      expect(created.status).toBe(201);
      const id = created.body.package.id;
      ids.push(id);
      const saved = await db.findOne('packages', { id }, strict);
      expect(saved).toMatchObject({
        id,
        supplierId: key,
        title: key,
        price_display: '£150',
        approved: false,
      });
      const approve = () =>
        request(app).post(`/admin/packages/${id}/approve`).send({ approved: true });
      const outcomes = await Promise.all([approve(), approve()]);
      expect(outcomes.map(res => res.status)).toEqual([200, 200]);
      expect(outcomes.map(res => res.body.outcome).sort()).toEqual(['changed', 'skipped']);
      expect(
        await db.count('audit_logs', { targetId: id, action: 'package_approved' }, strict)
      ).toBe(1);
      const update = title => request(app).put(`/admin/packages/${id}`).send({ title });
      for (let i = 1; i <= 22; i++) {
        expect((await update(`${key}-${i}`)).status).toBe(200);
      }
      const before = await db.findOne('packages', { id }, strict);
      expect(before.versionHistory).toHaveLength(20);
      expect(
        before.versionHistory.every(entry => !Object.hasOwn(entry.previousState, 'versionHistory'))
      ).toBe(true);
      const savedAudits = await db.count('audit_logs', { targetId: id }, strict);
      const insert = db.insertOne;
      const failAudit = jest
        .spyOn(db, 'insertOne')
        .mockImplementation((collection, doc, options) =>
          collection === 'audit_logs' && doc.targetId === id
            ? Promise.resolve(null)
            : insert(collection, doc, options)
        );
      try {
        expect((await update(`${key}-refused`)).status).toBe(503);
        expect(await db.findOne('packages', { id }, strict)).toEqual(before);
        expect(await db.count('audit_logs', { targetId: id }, strict)).toBe(savedAudits);
      } finally {
        failAudit.mockRestore();
      }
      const attach = () => request(app).post(`/admin/packages/${id}/image`).send({});
      // Force an unconfirmed read-back after the native write; attached metadata
      // and its history must roll back, not merely suppress the receipt.
      const originalFind = db.findOne;
      let reads = 0;
      const failReadback = jest
        .spyOn(db, 'findOne')
        .mockImplementation((collection, filter, options) => {
          if (collection === 'packages' && filter.id === id && ++reads === 3) {
            return Promise.resolve(null);
          }
          return originalFind(collection, filter, options);
        });
      try {
        expect((await attach()).status).toBe(503);
        expect(await db.findOne('packages', { id }, strict)).toEqual(before);
        expect(await db.count('audit_logs', { targetId: id }, strict)).toBe(savedAudits);
      } finally {
        failReadback.mockRestore();
      }
      const attached = await attach();
      expect(attached.body).toMatchObject({
        ok: true,
        success: true,
        changed: true,
        outcome: 'changed',
        imageUrl: mockImageUrl,
      });
      const afterImage = await db.findOne('packages', { id }, strict);
      expect(afterImage.image).toBe(mockImageUrl);
      expect(afterImage.versionHistory).toHaveLength(20);
      expect(afterImage.versionHistory.at(-1).previousState.image).toBe(before.image);
      expect(afterImage.versionHistory.at(-1).previousState).not.toHaveProperty('versionHistory');
      expect(await db.count('audit_logs', { targetId: id }, strict)).toBe(savedAudits + 1);
      expect((await attach()).body).toMatchObject({ changed: false, outcome: 'skipped' });
      expect(await db.findOne('packages', { id }, strict)).toEqual(afterImage);
      expect(await db.count('audit_logs', { targetId: id }, strict)).toBe(savedAudits + 1);
      const duplicate = await request(app).post(`/admin/packages/${id}/duplicate`);
      expect(duplicate.status).toBe(201);
      ids.push(duplicate.body.package.id);
      expect(await db.findOne('packages', { id: ids[1] }, strict)).toMatchObject({
        approved: false,
        featured: false,
        duplicatedFrom: id,
      });
    } finally {
      await db.deleteMany('audit_logs', { targetId: { $in: ids } }, strict);
      await db.deleteMany('packages', { supplierId: key }, strict);
      await db.deleteMany('suppliers', { id: key }, strict);
      await adapter.close();
    }
  },
  60000
);
