'use strict';

const t = process.env.ADMIN_TRADE_DELETION_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../services/catalogCache', () => ({ invalidate: jest.fn(async () => null) }));
jest.mock('../../cache', () => ({ delPattern: jest.fn(async () => null) }));

t(
  'native trade removal confirms associated records and preserves referenced or foreign media',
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
    const database = require('../../db-unified');
    const db = require('../../db');
    const { deleteTrade, bulkDeleteTrades } = require('../../services/adminTradeDeletion.service');
    const prefix = `qa-trade-delete-${randomUUID()}`;
    const staff = `${prefix}-staff`;
    const owner = `${prefix}-owner`;
    const other = `${prefix}-other`;
    const ids = [`${prefix}-trade1`, `${prefix}-trade2`, `${prefix}-rollback`];
    const serviceIds = [`${prefix}-svc1`, `${prefix}-svc2`, `${prefix}-svc-rollback`];
    const imageIds = [
      'only-trade',
      'only-service',
      'shared',
      'foreign',
      'rollback',
      'homepage',
      'location',
      'legacy-service',
      'legacy-avatar',
    ].map(suffix => `${prefix}-${suffix}`);
    const addresses = imageIds.map(id => `/api/photos/${id}`);
    const app = express()
      .use(express.json())
      .use((req, _res, next) => {
        req.user = { id: staff, email: `${staff}@example.invalid` };
        next();
      });
    app.delete('/trades/:id', deleteTrade);
    app.post('/bulk', bulkDeleteTrades);
    await database.initializeDatabase();
    try {
      for (let i = 0; i < imageIds.length; i++) {
        await database.insertOne(
          'photos',
          {
            _id: imageIds[i],
            id: imageIds[i],
            ownerUserId: i === 3 ? other : i === 4 ? `${prefix}-rollback-owner` : owner,
            contentType: 'image/jpeg',
            data: Buffer.from('synthetic only'),
          },
          { throwOnError: true }
        );
      }
      for (let i = 0; i < ids.length; i++) {
        await database.insertOne(
          'suppliers',
          {
            id: ids[i],
            name: 'Fixture Trade',
            ownerUserId: i === 1 ? other : i === 2 ? `${prefix}-rollback-owner` : owner,
            photosGallery:
              i === 0
                ? [0, 2, 3, 5, 6, 7, 8].map(index => ({ url: addresses[index] }))
                : i === 2
                  ? [{ url: addresses[4] }]
                  : [],
          },
          { throwOnError: true }
        );
        await database.insertOne(
          'packages',
          {
            id: serviceIds[i],
            supplierId: ids[i],
            image: addresses[i === 0 ? 1 : i === 1 ? 2 : 4],
            ...(i === 1 ? { images: [{ imageUrl: addresses[7] }] } : {}),
          },
          { throwOnError: true }
        );
      }
      await database.insertOne(
        'content',
        { id: `${prefix}-content`, homepage: { heroImage: addresses[5] } },
        { throwOnError: true }
      );
      await database.insertOne(
        'location_pages',
        {
          id: `${prefix}-location`,
          slug: `${prefix}-location`,
          content: { heroImageUrl: `https://fixture.example.invalid${addresses[6]}` },
        },
        { throwOnError: true }
      );
      await database.insertOne(
        'users',
        {
          id: `${prefix}-avatar`,
          email: `${prefix}-avatar@example.invalid`,
          profile: { photoUrl: addresses[8] },
        },
        { throwOnError: true }
      );
      const response = await request(app)
        .post('/bulk')
        .send({ supplierIds: [ids[0], ids[0], `${prefix}-missing`] })
        .expect(200);
      expect(response.body).toMatchObject({
        deletedCount: 1,
        skippedCount: 1,
        failedCount: 0,
        cleanupPending: 0,
      });
      expect(response.body.results[0]).toMatchObject({
        deletedServices: 1,
        media: { cleared: 2, preserved: 6, unconfirmed: 0 },
      });
      expect(await database.findOne('suppliers', { id: ids[0] })).toBeNull();
      expect(await database.findOne('packages', { id: serviceIds[0] })).toBeNull();
      expect(await database.findOne('photos', { _id: imageIds[0] })).toBeNull();
      expect(await database.findOne('photos', { _id: imageIds[1] })).toBeNull();
      expect(await database.findOne('photos', { _id: imageIds[2] })).not.toBeNull();
      expect(await database.findOne('photos', { _id: imageIds[3] })).not.toBeNull();
      for (const index of [5, 6, 7, 8])
        expect(
          await database.findOne('photos', { _id: imageIds[index] }, { throwOnError: true })
        ).not.toBeNull();
      expect(await database.findOne('packages', { id: serviceIds[1] })).not.toBeNull();
      expect(
        await database.count(
          'audit_logs',
          { adminId: staff, targetId: ids[0] },
          { throwOnError: true }
        )
      ).toBe(1);
      const failedService = jest.spyOn(database, 'deleteMany').mockResolvedValueOnce(0);
      try {
        await request(app).delete(`/trades/${ids[2]}`).expect(409);
      } finally {
        failedService.mockRestore();
      }
      expect(await database.findOne('suppliers', { id: ids[2] })).not.toBeNull();
      expect(await database.findOne('packages', { id: serviceIds[2] })).not.toBeNull();
      expect(await database.findOne('photos', { _id: imageIds[4] })).not.toBeNull();
      expect(
        await database.count(
          'audit_logs',
          { adminId: staff, targetId: ids[2] },
          { throwOnError: true }
        )
      ).toBe(0);
    } finally {
      await database.deleteMany('content', { id: `${prefix}-content` }, { throwOnError: true });
      await database.deleteMany(
        'location_pages',
        { id: `${prefix}-location` },
        { throwOnError: true }
      );
      await database.deleteMany('users', { id: `${prefix}-avatar` }, { throwOnError: true });
      await database.deleteMany('audit_logs', { adminId: staff }, { throwOnError: true });
      await database.deleteMany('packages', { id: { $in: serviceIds } }, { throwOnError: true });
      await database.deleteMany('suppliers', { id: { $in: ids } }, { throwOnError: true });
      await database.deleteMany('photos', { _id: { $in: imageIds } }, { throwOnError: true });
      await db.close();
    }
  },
  60000
);
