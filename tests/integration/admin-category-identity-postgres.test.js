'use strict';

const acceptance = process.env.ADMIN_CATEGORY_IDENTITY_TEST_POSTGRES === '1' ? test : test.skip;
acceptance(
  'category retirement preserves linked catalogue records on isolated PostgreSQL',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { Client } = require('pg');
    const schema = `cat_${require('node:crypto').randomUUID().replaceAll('-', '')}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    const previous = process.env.PGOPTIONS;
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const db = require('../../db-unified');
    const adminRouter = require('../../routes/admin-config');
    const publicRouter = require('../../routes/categories');
    const express = require('express');
    const request = require('supertest');
    const pass = (_req, _res, next) => next();
    adminRouter.initializeDependencies({
      dbUnified: db,
      photoUpload: {},
      authRequired: pass,
      roleRequired: () => pass,
      csrfProtection: pass,
      uploadValidation: {},
      uid: () => 'category-fixture',
      logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
    });
    publicRouter.initializeDependencies({ dbUnified: db });
    const app = express()
      .use(express.json())
      .use('/admin', adminRouter)
      .use('/categories', publicRouter);
    const category = {
      id: 'category-fixture',
      name: 'Unique fixture',
      slug: 'unique-fixture',
      visible: true,
    };
    const pkg = { id: 'service-fixture', approved: true, categories: [category.slug] };
    const strict = { requireCurrent: true, throwOnError: true };
    try {
      await db.initializeDatabase();
      expect(await db.insertOne('categories', category, strict)).toBeTruthy();
      expect(await db.insertOne('packages', pkg, strict)).toBeTruthy();
      const endpoint = '/admin/categories/category-fixture';
      await request(app).put(endpoint).send({ slug: 'renamed' }).expect(409);
      await request(app).put(endpoint).send({ name: 'New fixture name' }).expect(409);
      await request(app).delete(endpoint).expect(200);
      const hidden = await request(app).get('/categories/unique-fixture').expect(200);
      expect(hidden.body.category).toMatchObject({
        id: category.id,
        name: category.name,
        slug: category.slug,
        visible: false,
      });
      expect(hidden.body.packages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: pkg.id, approved: true, categories: [category.slug] }),
        ])
      );
      await request(app).put(`${endpoint}/visibility`).send({ visible: true }).expect(200);
      expect((await db.findOne('categories', { id: category.id }, strict)).visible).toBe(true);
      expect(await db.findOne('packages', { id: pkg.id }, strict)).toMatchObject({
        id: pkg.id,
        approved: true,
        categories: [category.slug],
      });
      expect(
        await db.insertOne(
          'categories',
          { id: 'unused-fixture', name: 'Unused fixture', slug: 'unused-fixture' },
          strict
        )
      ).toBeTruthy();
      await request(app)
        .put('/admin/categories/unused-fixture')
        .send({ name: 'Revised unused fixture' })
        .expect(200);
      expect(
        (await request(app).get('/categories/unused-fixture').expect(200)).body.category.name
      ).toBe('Revised unused fixture');
      const mismatched = { id: 'mismatch-fixture', name: 'Electrical', slug: 'plumbing' };
      const alias = { id: 'alias-fixture', name: 'Heating and Gas', slug: 'heating-and-gas' };
      expect(await db.insertOne('categories', mismatched, strict)).toBeTruthy();
      expect(await db.insertOne('categories', alias, strict)).toBeTruthy();
      expect(
        await db.insertOne(
          'suppliers',
          { id: 'alias-trade-fixture', category: 'Heating & Gas' },
          strict
        )
      ).toBeTruthy();
      await request(app)
        .put('/admin/categories/mismatch-fixture')
        .send({ name: 'Plumbing' })
        .expect(409);
      await request(app)
        .put('/admin/categories/alias-fixture')
        .send({ name: 'Heating & Gas' })
        .expect(409);
      expect(await db.findOne('categories', { id: mismatched.id }, strict)).toMatchObject(
        mismatched
      );
      expect(await db.findOne('categories', { id: alias.id }, strict)).toMatchObject(alias);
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
