'use strict';

const acceptance = process.env.ADMIN_LOCATION_REVISION_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../middleware/auth', () => ({
  userExtractionMiddleware: (req, res, next) => next(),
  authRequired: (req, res, next) => {
    req.user = { id: 'location-fixture-admin', email: 'admin@example.invalid' };
    next();
  },
  roleRequired: () => (req, res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (req, res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({
  apiLimiter: (req, res, next) => next(),
  writeLimiter: (req, res, next) => next(),
  publicReadLimiter: (req, res, next) => next(),
}));

acceptance(
  'one editor wins each initial and subsequent location revision on isolated PostgreSQL',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { Client } = require('pg');
    const schema = `loc_${require('node:crypto').randomUUID().replaceAll('-', '')}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    const previous = process.env.PGOPTIONS;
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const db = require('../../db-unified');
    const express = require('express');
    const request = require('supertest');
    const app = express()
      .use(express.json())
      .use('/location', require('../../routes/admin-locations'));
    const endpoint = '/location/cardiff';
    const submit = (revision, intro) =>
      request(app).patch(endpoint).send({
        expectedUpdatedAt: revision,
        content: { intro },
      });
    const strict = { requireCurrent: true, throwOnError: true };
    try {
      await db.initializeDatabase();
      const initial = await request(app).get(endpoint).expect(200);
      expect(initial.body.data.updatedAt).toBeNull();
      const initialRace = await Promise.all([
        submit(null, 'First draft'),
        submit(null, 'Second draft'),
      ]);
      expect(initialRace.map(result => result.status).sort()).toEqual([200, 409]);
      const first = (await request(app).get(endpoint).expect(200)).body.data;
      expect(first.content.intro).toBe(
        initialRace.find(result => result.status === 200).body.data.content.intro
      );
      expect(first.updatedAt).toBeTruthy();
      const secondRace = await Promise.all([
        submit(first.updatedAt, 'First update'),
        submit(first.updatedAt, 'Second update'),
      ]);
      expect(secondRace.map(result => result.status).sort()).toEqual([200, 409]);
      const after = (await request(app).get(endpoint).expect(200)).body.data;
      expect(after.content.intro).toBe(
        secondRace.find(result => result.status === 200).body.data.content.intro
      );
      expect(after.updatedAt).not.toBe(first.updatedAt);
      const rows = await db.read('location_pages', strict);
      expect(rows.filter(row => row.locationSlug === 'cardiff')).toHaveLength(1);
      const categoryEndpoint = `${endpoint}/categories/plumbing`;
      const categorySubmit = (revision, intro) =>
        request(app).patch(categoryEndpoint).send({
          expectedUpdatedAt: revision,
          content: { intro },
        });
      await request(app)
        .patch(categoryEndpoint)
        .send({ expectedUpdatedAt: null, status: 'published' })
        .expect(409);
      await request(app)
        .patch(endpoint)
        .send({ expectedUpdatedAt: after.updatedAt, status: 'pilot' })
        .expect(200);
      const categoryRace = await Promise.all([
        categorySubmit(null, 'First trade draft'),
        categorySubmit(null, 'Second trade draft'),
      ]);
      expect(categoryRace.map(result => result.status).sort()).toEqual([200, 409]);
      const category = (await request(app).get(categoryEndpoint).expect(200)).body.data;
      expect(category.parentVisible).toBe(true);
      expect(category.content.intro).toBe(
        categoryRace.find(result => result.status === 200).body.data.content.intro
      );
      const reviewedRace = await Promise.all([
        categorySubmit(category.updatedAt, 'First trade update'),
        categorySubmit(category.updatedAt, 'Second trade update'),
      ]);
      expect(reviewedRace.map(result => result.status).sort()).toEqual([200, 409]);
      expect(
        (await db.read('location_category_pages', strict)).filter(
          row => row.locationSlug === 'cardiff' && row.categorySlug === 'plumbing'
        )
      ).toHaveLength(1);
      const audits = await db.read('audit_logs', strict);
      expect(audits.filter(row => row.action === 'location_page_updated')).toHaveLength(3);
      expect(audits.filter(row => row.action === 'location_category_page_updated')).toHaveLength(2);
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
