'use strict';

const { randomUUID } = require('node:crypto');
const express = require('express');
const request = require('supertest');
const local = process.env.CUSTOMER_PROJECT_TEST_POSTGRES === '1' ? test : test.skip;

local(
  'legacy add and remove cannot touch named or ambiguous account projects; duplicate saves converge on actual PostgreSQL',
  async () => {
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const db = require('../../db');
    const unified = require('../../db-unified');
    const legacy = require('../../routes/plans-legacy');
    const userId = `legacy-qa-${randomUUID()}`;
    const anotherId = `${userId}-other`;
    const tradeId = `${userId}-trade`;
    let actor = userId;
    legacy.initializeDependencies({
      dbUnified: unified,
      authRequired: (req, _res, next) => {
        req.user = { id: actor, role: 'customer' };
        next();
      },
      csrfProtection: (_req, _res, next) => next(),
      roleRequired: () => (_req, _res, next) => next(),
      uid: () => `legacy-test-${randomUUID()}`,
    });
    const app = express().use(express.json()).use('/api/v1', legacy);
    const named = {
      id: `${userId}-project`,
      userId,
      supplierId: tradeId,
      name: 'Kitchen project',
      eventType: 'Plumbing',
    };
    const ambiguous = {
      id: `${userId}-ambiguous`,
      userId,
      supplierId: tradeId,
      budget: '500',
      notes: 'Actual project data',
    };
    const oldRows = [1, 2].map(index => ({
      id: `${userId}-old-${index}`,
      userId,
      supplierId: tradeId,
    }));
    const otherRow = { id: `${userId}-other-old`, userId: anotherId, supplierId: tradeId };
    try {
      for (const record of [named, ambiguous, ...oldRows, otherRow]) {
        await unified.insertOne('plans', record, { throwOnError: true });
      }
      await unified.insertOne(
        'suppliers',
        { id: tradeId, name: 'Synthetic legacy fixture', category: 'Plumbing', approved: true },
        { throwOnError: true }
      );
      // Wrong account must not mutate even if the target exists for the new account.
      actor = anotherId;
      await request(app)
        .delete(`/api/v1/plan/${tradeId}`)
        .set('X-Project-Account', userId)
        .expect(409);
      actor = userId;
      const removed = await request(app)
        .delete(`/api/v1/plan/${tradeId}`)
        .set('X-Project-Account', userId)
        .expect(200);
      expect(removed.body.removed).toBe(2);
      const own = await require('../../services/customerProjects').ownedProjects(unified, userId);
      expect(own.map(row => row.id).sort()).toEqual([named.id, ambiguous.id].sort());
      expect(await unified.findOne('plans', { id: otherRow.id })).toBeTruthy();

      // The named project has the same supplier ID; it must not suppress an actual old-list add.
      const saves = await Promise.all(
        Array.from({ length: 4 }, () =>
          request(app)
            .post('/api/v1/plan')
            .set('X-Project-Account', userId)
            .send({ supplierId: tradeId })
        )
      );
      expect(saves.map(result => result.status)).toEqual([200, 200, 200, 200]);
      const rows = await unified.find(
        'plans',
        { userId, supplierId: tradeId },
        { throwOnError: true }
      );
      expect(rows).toHaveLength(3);
      expect(
        rows.filter(require('../../services/customerProjects').isLegacyShortlistRow)
      ).toHaveLength(1);
      const read = await request(app)
        .get('/api/v1/plan')
        .set('X-Project-Account', userId)
        .expect(200);
      expect(read.body.items).toHaveLength(1);
      expect(read.body.items[0].id).toBe(tradeId);
      const final = await request(app)
        .delete(`/api/v1/plan/${tradeId}`)
        .set('X-Project-Account', userId)
        .expect(200);
      expect(final.body.removed).toBe(1);
      expect(
        (await unified.find('plans', { userId }, { throwOnError: true })).map(row => row.id).sort()
      ).toEqual([named.id, ambiguous.id].sort());
    } finally {
      await unified.deleteMany('plans', { userId }, { throwOnError: true });
      await unified.deleteMany('plans', { userId: anotherId }, { throwOnError: true });
      await unified.deleteMany('suppliers', { id: tradeId }, { throwOnError: true });
      await db.close();
    }
  },
  60000
);
