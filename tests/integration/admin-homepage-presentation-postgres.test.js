'use strict';

const acceptance = process.env.ADMIN_HOMEPAGE_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, res, next) => {
    req.user = { id: 'fixture-admin', email: 'admin@example.invalid' };
    next();
  },
  roleRequired: () => (req, res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (req, res, next) => next() }));
jest.mock('../../services/homepageCollageCatalog', () => ({
  ...jest.requireActual('../../services/homepageCollageCatalog'),
  listCollageMedia: jest.fn(async () => [{ filename: 'test.jpg' }]),
}));
jest.mock('../../middleware/audit', () => ({ auditLog: jest.fn() }));
jest.mock('../../middleware/rateLimits', () => ({
  adminHomepageLimiter: (req, res, next) => next(),
}));

acceptance(
  'real settings transaction drives version-specific previews and published homepage; false receipts roll back',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { Client } = require('pg');
    const schema = `home_${require('crypto').randomUUID().replaceAll('-', '')}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    const previous = process.env.PGOPTIONS;
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const db = require('../../db-unified');
    const express = require('express');
    const req = require('supertest');
    const { templateMiddleware } = require('../../utils/template-renderer');
    const app = express()
      .use(express.json())
      .use('/manager', require('../../routes/admin-homepage-manager'))
      .use(templateMiddleware());
    const src = '/uploads/homepage-collage/test.jpg';
    try {
      await db.initializeDatabase();
      const reviewedSettings = (await req(app).get('/manager')).body.manager.versions.v2.settings;
      const edit = await req(app)
        .put('/manager/version/v2')
        .send({
          reviewedSettings,
          settings: {
            mediaLibrary: {
              mode: 'uploads',
              selectedUploads: [{ id: 'a', url: src, assignedTargets: ['hero'] }],
              hero: { order: ['a'], selectedMediaId: 'a' },
            },
          },
        });
      expect(edit.status).toBe(200);
      const saved = await req(app)
        .put('/manager/version/v2/category/plumbing')
        .send({ visible: false });
      expect(saved.status).toBe(200);
      const preview = await req(app).get('/home-v2-preview');
      expect(preview.headers['x-robots-tag']).toMatch(/noindex/);
      expect(preview.text).toContain(`src="${src}"`);
      expect(preview.text).not.toContain('data-trade-category="Plumbing"');
      expect((await req(app).get('/')).text).not.toContain(src);
      const pub = await req(app).post('/manager/publish/v2');
      expect(pub.status).toBe(200);
      const live = await req(app).get('/');
      expect(live.text).toContain(src);
      expect(live.text).not.toContain('data-trade-category="Plumbing"');
      const v1 = await req(app).get('/home-v1-preview');
      expect(v1.headers['x-robots-tag']).toMatch(/noindex/);
      expect(v1.text).not.toContain(src);
      expect(v1.text).toContain('data-trade-category="Plumbing"');
      const write = db.writeAndVerify.bind(db);
      const fail = jest.spyOn(db, 'writeAndVerify').mockImplementationOnce(async (...args) => {
        await write(...args);
        return { success: true, verified: true, data: {} };
      });
      try {
        expect(
          (await req(app).put('/manager/version/v2/category/plumbing').send({ visible: true }))
            .status
        ).toBe(503);
      } finally {
        fail.mockRestore();
      }
      expect((await req(app).get('/')).text).not.toContain('data-trade-category="Plumbing"');
    } finally {
      await require('../../db').close();
      try {
        await client.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await client.end();
      }
      if (previous === undefined) {
        delete process.env.PGOPTIONS;
      } else {
        process.env.PGOPTIONS = previous;
      }
    }
  },
  60000
);
