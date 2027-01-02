'use strict';

const acceptance = process.env.ADMIN_COMMUNITY_DECISIONS_TEST_POSTGRES === '1' ? test : test.skip;

jest.mock('../../middleware/auth', () => ({
  authRequired: (_req, _res, next) => next(),
  userExtractionMiddleware: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/community', () => ({
  ...jest.requireActual('../../middleware/community'),
  attachViewer: (req, _res, next) => {
    req.viewer = { user: req.user };
    next();
  },
}));
jest.mock('../../middleware/csrf', () => ({
  csrfProtection: (req, res, next) =>
    req.get('x-fixture-csrf') === 'fixture'
      ? next()
      : res.status(403).json({ error: 'Fixture CSRF required' }),
}));
jest.mock('../../middleware/rateLimits', () => ({
  apiLimiter: (_req, _res, next) => next(),
  writeLimiter: (_req, _res, next) => next(),
}));

acceptance(
  'isolated PostgreSQL category receipts require the existing senior guard, reviewed revision and committed category plus audit',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(process.env.NODE_ENV).toBe('test');
    expect(process.env.CI).toBe('true');
    expect(process.env.NOWTRADES_LOCAL_ACCEPTANCE).toBe('true');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { randomUUID } = require('node:crypto');
    const { Client } = require('pg');
    const schema = `category_decision_${randomUUID().replaceAll('-', '')}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    const previous = process.env.PGOPTIONS;
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const express = require('express');
    const request = require('supertest');
    const db = require('../../db-unified');
    const adapter = require('../../db');
    const C = require('../../models/CommunityContent').COLLECTIONS;
    const strict = { requireCurrent: true, throwOnError: true };
    const prefix = `synthetic-category-${randomUUID()}`;
    const actor = 'fixture-senior';
    const app = express()
      .use(express.json())
      .use((req, _res, next) => {
        req.user =
          req.get('x-fixture-role') === 'moderator'
            ? { id: 'fixture-moderator', role: 'customer', communityRole: 'moderator' }
            : { id: actor, role: 'admin' };
        next();
      })
      .use('/admin', require('../../routes/admin-community'));
    const create = slug =>
      request(app)
        .post('/admin/categories')
        .set('x-fixture-csrf', 'fixture')
        .send({ name: 'Synthetic category', slug });
    const edit = (id, body) =>
      request(app).patch(`/admin/categories/${id}`).set('x-fixture-csrf', 'fixture').send(body);
    try {
      await db.initializeDatabase();
      await request(app)
        .post('/admin/categories')
        .set('x-fixture-role', 'moderator')
        .set('x-fixture-csrf', 'fixture')
        .send({ name: 'Synthetic denied', slug: `${prefix}-denied` })
        .expect(403);
      await request(app)
        .post('/admin/categories')
        .send({ name: 'Synthetic CSRF', slug: `${prefix}-csrf` })
        .expect(403);
      expect(await db.findOne(C.categories, { slug: `${prefix}-denied` }, strict)).toBeNull();
      expect(await db.findOne(C.categories, { slug: `${prefix}-csrf` }, strict)).toBeNull();
      const [one, two] = await Promise.all([create(prefix), create(prefix)]);
      expect([one.status, two.status].sort()).toEqual([201, 409]);
      const createReceipt = (one.status === 201 ? one : two).body;
      const created = createReceipt.category;
      expect(typeof createReceipt.auditId).toBe('string');
      expect(
        await db.findOne(C.moderationActions, { id: createReceipt.auditId }, strict)
      ).toMatchObject({
        action: 'approve',
        targetType: 'category',
        targetId: created.id,
        moderatorId: actor,
      });
      expect(created).toMatchObject({ slug: prefix, name: 'Synthetic category', visible: true });
      expect(await db.findOne(C.categories, { id: created.id }, strict)).toMatchObject(created);
      expect(await db.count(C.categories, { slug: prefix }, strict)).toBe(1);
      expect(
        await db.count(
          C.moderationActions,
          { targetId: created.id, action: 'approve', moderatorId: actor },
          strict
        )
      ).toBe(1);
      await request(app)
        .patch(`/admin/categories/${created.id}`)
        .set('x-fixture-role', 'moderator')
        .set('x-fixture-csrf', 'fixture')
        .send({ expectedUpdatedAt: created.updatedAt, name: 'Denied edit' })
        .expect(403);
      await edit(created.id, { name: 'No revision' }).expect(409);
      await edit(created.id, {
        expectedUpdatedAt: '2000-01-01T00:00:00.000Z',
        name: 'Stale edit',
      }).expect(409);
      expect(await db.findOne(C.categories, { id: created.id }, strict)).toMatchObject(created);
      const editReceipt = (
        await edit(created.id, {
          expectedUpdatedAt: created.updatedAt,
          name: 'Reviewed fixture',
          visible: false,
        }).expect(200)
      ).body;
      const amended = editReceipt.category;
      expect(typeof editReceipt.auditId).toBe('string');
      expect(
        await db.findOne(C.moderationActions, { id: editReceipt.auditId }, strict)
      ).toMatchObject({
        action: 'move',
        targetType: 'category',
        targetId: amended.id,
        moderatorId: actor,
      });
      expect(amended).toMatchObject({ id: created.id, name: 'Reviewed fixture', visible: false });
      expect(Date.parse(amended.updatedAt)).toBeGreaterThan(Date.parse(created.updatedAt));
      expect(await db.findOne(C.categories, { id: created.id }, strict)).toMatchObject(amended);
      expect(await db.count(C.moderationActions, { targetId: created.id }, strict)).toBe(2);
      await edit(created.id, {
        expectedUpdatedAt: created.updatedAt,
        name: 'Outdated fixture',
      }).expect(409);
      const insert = db.insertOne;
      const insertFailure = jest
        .spyOn(db, 'insertOne')
        .mockImplementation(async (collection, ...args) =>
          collection === C.moderationActions ? null : insert(collection, ...args)
        );
      try {
        await create(`${prefix}-failed-audit`).expect(500);
      } finally {
        insertFailure.mockRestore();
      }
      expect(await db.findOne(C.categories, { slug: `${prefix}-failed-audit` }, strict)).toBeNull();
      const community = require('../../services/community.service');
      for (const [label, malformed] of [
        ['null', null],
        ['malformed', 42],
      ]) {
        const malformedAudit = jest
          .spyOn(community, 'recordModerationAction')
          .mockResolvedValueOnce(malformed);
        try {
          await create(`${prefix}-${label}-audit-id`).expect(500);
        } finally {
          malformedAudit.mockRestore();
        }
        expect(
          await db.findOne(C.categories, { slug: `${prefix}-${label}-audit-id` }, strict)
        ).toBeNull();
      }
      const find = db.findOne;
      const auditReadFailure = jest
        .spyOn(db, 'findOne')
        .mockImplementation(async (collection, ...args) =>
          collection === C.moderationActions ? null : find(collection, ...args)
        );
      try {
        await edit(created.id, {
          expectedUpdatedAt: amended.updatedAt,
          name: 'Unconfirmed audit fixture',
        }).expect(500);
      } finally {
        auditReadFailure.mockRestore();
      }
      expect(await db.findOne(C.categories, { id: created.id }, strict)).toMatchObject(amended);
      expect(await db.count(C.moderationActions, { targetId: created.id }, strict)).toBe(2);
      const updateFailure = jest.spyOn(db, 'updateOne').mockResolvedValueOnce(false);
      try {
        await edit(created.id, {
          expectedUpdatedAt: amended.updatedAt,
          name: 'Unconfirmed write fixture',
        }).expect(409);
      } finally {
        updateFailure.mockRestore();
      }
      expect(await db.findOne(C.categories, { id: created.id }, strict)).toMatchObject(amended);
      expect(await db.count(C.moderationActions, { targetId: created.id }, strict)).toBe(2);
    } finally {
      await adapter.close();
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
  120000
);
