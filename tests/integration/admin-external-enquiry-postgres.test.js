'use strict';

const t = process.env.ADMIN_EXTERNAL_ENQUIRY_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../services/notifyAdmins.service', () => ({
  notifyAdmins: jest.fn(async () => undefined),
}));
jest.mock('../../middleware/rateLimits', () => ({
  writeLimiter: (_req, _res, next) => next(),
  notificationLimiter: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/auth', () => ({
  authRequired: (_req, _res, next) => next(),
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));

t(
  'native isolated PostgreSQL returns one retrievable enquiry receipt, distinct queues, and no alert after rollback',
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
    const schema = `enquiry_${randomUUID().replaceAll('-', '')}`;
    const schemaClient = new Client({ connectionString: process.env.DATABASE_URL });
    const previousPgOptions = process.env.PGOPTIONS;
    await schemaClient.connect();
    await schemaClient.query(`CREATE SCHEMA ${schema}`);
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const express = require('express');
    const request = require('supertest');
    const db = require('../../db-unified');
    const adapter = require('../../db');
    const { notifyAdmins } = require('../../services/notifyAdmins.service');
    const { getAdminQueueNotifications } = require('../../routes/admin-notification-work-queue');
    const key = `qa-enquiry-${randomUUID()}`;
    const address = `${key}@example.invalid`;
    const strict = { throwOnError: true, requireCurrent: true };
    const secret = `${key}-fixture-secret`;
    const previousSecret = process.env.EXTERNAL_CONTACTS_INGEST_SECRET;
    const previousSources = process.env.EXTERNAL_CONTACTS_ALLOWED_SOURCES;
    process.env.EXTERNAL_CONTACTS_INGEST_SECRET = secret;
    process.env.EXTERNAL_CONTACTS_ALLOWED_SOURCES = 'vexi,chlo';
    const app = express().use(express.json());
    app.use('/ingest', require('../../routes/integrations-external-contacts'));
    app.use('/admin/external', require('../../routes/admin-external-contacts'));
    const send = message =>
      request(app)
        .post('/ingest')
        .set('X-EventFlow-Integration-Secret', secret)
        .set('X-EventFlow-Source', 'vexi')
        .send({ name: 'Synthetic partner visitor', email: address, message });
    const at = new Date().toISOString();
    await db.initializeDatabase();
    try {
      await db.insertOne(
        'contact_enquiries',
        {
          id: key,
          senderName: 'Synthetic site visitor',
          senderType: 'external',
          status: 'new',
          createdAt: at,
        },
        strict
      );
      const expected = 'Synthetic enquiry body.';
      const results = await Promise.all([send(expected), send(expected)]);
      expect(results.map(res => res.status).sort()).toEqual([200, 201]);
      expect(results[0].body.id).toBe(results[1].body.id);
      const id = results[0].body.id;
      expect(await db.count('external_contacts', { email: address }, strict)).toBe(1);
      expect(notifyAdmins).toHaveBeenCalledTimes(1);
      expect(notifyAdmins.mock.calls[0][0].actionUrl).toBe(`/admin-tickets?tab=external&id=${id}`);
      const detail = await request(app).get(`/admin/external/${id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.contact).toMatchObject({
        id,
        email: address,
        message: expected,
        status: 'new',
      });
      expect(detail.body.contact.readAt).toBeTruthy();
      const queues = await getAdminQueueNotifications();
      expect(queues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            title: '1 new contact form enquiry',
            actionUrl: '/admin-tickets?tab=contacts',
          }),
          expect.objectContaining({
            title: '1 new external enquiry',
            actionUrl: '/admin-tickets?tab=external',
          }),
        ])
      );
      const original = db.findOne;
      const unavailableReadBack = jest
        .spyOn(db, 'findOne')
        .mockImplementation((collection, filter, options) => {
          if (collection === 'external_contacts' && filter.id) {
            return Promise.resolve(null);
          }
          return original(collection, filter, options);
        });
      try {
        const failed = await send('Synthetic retry fixture.');
        expect(failed.status).toBe(500);
        expect(failed.body.id).toBeUndefined();
        expect(await db.count('external_contacts', { email: address }, strict)).toBe(1);
        expect(notifyAdmins).toHaveBeenCalledTimes(1);
      } finally {
        unavailableReadBack.mockRestore();
      }
      const retried = await send('Synthetic retry fixture.');
      expect(retried.status).toBe(201);
      expect(await db.count('external_contacts', { email: address }, strict)).toBe(2);
      expect(notifyAdmins).toHaveBeenCalledTimes(2);
    } finally {
      await db.deleteMany('external_contacts', { email: address }, strict);
      await db.deleteMany('contact_enquiries', { id: key }, strict);
      if (previousSecret === undefined) {
        delete process.env.EXTERNAL_CONTACTS_INGEST_SECRET;
      } else {
        process.env.EXTERNAL_CONTACTS_INGEST_SECRET = previousSecret;
      }
      if (previousSources === undefined) {
        delete process.env.EXTERNAL_CONTACTS_ALLOWED_SOURCES;
      } else {
        process.env.EXTERNAL_CONTACTS_ALLOWED_SOURCES = previousSources;
      }
      await adapter.close();
      try {
        await schemaClient.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await schemaClient.end();
        if (previousPgOptions === undefined) {
          delete process.env.PGOPTIONS;
        } else {
          process.env.PGOPTIONS = previousPgOptions;
        }
      }
    }
  },
  60000
);
