'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

jest.mock('../../middleware/rateLimits', () => ({
  writeLimiter: (_req, _res, next) => next(),
}));

jest.mock('../../services/notifyAdmins.service', () => ({
  notifyAdmins: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../db-unified', () => ({
  withTransaction: jest.fn(),
  findOne: jest.fn(),
  insertOne: jest.fn(),
}));

const dbUnified = require('../../db-unified');
const logger = require('../../utils/logger');
const { notifyAdmins } = require('../../services/notifyAdmins.service');
const route = require('../../routes/integrations-external-contacts');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/integrations/external-contacts', route);
  return app;
}

const validPayload = {
  name: 'Pat Person',
  email: 'pat@example.com',
  subject: 'Question',
  message: 'Can you help?',
  source: 'attacker-controlled',
  pageUrl: 'https://vexi.co.uk/contact',
};

describe('External contacts ingestion behaviour', () => {
  let originalSecret;
  let originalSources;
  let app;
  let rows;
  let transactionTail;
  let committed;
  let alertsBeforeCommit;

  beforeAll(() => {
    originalSecret = process.env.EXTERNAL_CONTACTS_INGEST_SECRET;
    originalSources = process.env.EXTERNAL_CONTACTS_ALLOWED_SOURCES;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.EXTERNAL_CONTACTS_INGEST_SECRET = 'test-secret';
    process.env.EXTERNAL_CONTACTS_ALLOWED_SOURCES = 'vexi,chlo';
    rows = [];
    committed = false;
    alertsBeforeCommit = 0;
    transactionTail = Promise.resolve();
    dbUnified.withTransaction.mockImplementation(work => {
      const result = transactionTail.then(async () => {
        const before = structuredClone(rows);
        committed = false;
        try {
          const receipt = await work();
          committed = true;
          return receipt;
        } catch (error) {
          rows = before;
          throw error;
        }
      });
      transactionTail = result.catch(() => {});
      return result;
    });
    dbUnified.findOne.mockImplementation(async (collection, filter) => {
      expect(collection).toBe('external_contacts');
      return (
        rows.find(row =>
          Object.entries(filter).every(([key, value]) =>
            value?.$gte ? row[key] >= value.$gte : row[key] === value
          )
        ) || null
      );
    });
    dbUnified.insertOne.mockImplementation(async (_collection, doc) => {
      rows.push(structuredClone(doc));
      return doc;
    });
    notifyAdmins.mockImplementation(async () => {
      if (!committed) {
        alertsBeforeCommit += 1;
      }
    });
    app = buildApp();
  });

  afterAll(() => {
    if (originalSecret === undefined) {
      delete process.env.EXTERNAL_CONTACTS_INGEST_SECRET;
    } else {
      process.env.EXTERNAL_CONTACTS_INGEST_SECRET = originalSecret;
    }
    if (originalSources === undefined) {
      delete process.env.EXTERNAL_CONTACTS_ALLOWED_SOURCES;
    } else {
      process.env.EXTERNAL_CONTACTS_ALLOWED_SOURCES = originalSources;
    }
  });

  test('stores the verified source header and ignores any source in the body', async () => {
    const res = await request(app)
      .post('/api/v1/integrations/external-contacts')
      .set('X-EventFlow-Integration-Secret', 'test-secret')
      .set('X-EventFlow-Source', 'ChLo')
      .set('X-Forwarded-For', '203.0.113.42')
      .send(validPayload);

    expect(res.status).toBe(201);
    expect(dbUnified.insertOne).toHaveBeenCalledTimes(1);
    const [, record] = dbUnified.insertOne.mock.calls[0];
    expect(record).toEqual(
      expect.objectContaining({
        source: 'chlo',
        sourceLabel: 'Chlo',
        name: 'Pat Person',
        email: 'pat@example.com',
        pageUrl: 'https://vexi.co.uk/contact',
      })
    );
    expect(record).not.toHaveProperty('rawIp');
    expect(record.ipHash).toMatch(/^[a-f0-9]{16}$/);
  });

  test('fails closed when the shared secret is missing or invalid', async () => {
    const res = await request(app)
      .post('/api/v1/integrations/external-contacts')
      .set('X-EventFlow-Source', 'vexi')
      .send(validPayload);

    expect(res.status).toBe(401);
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
    expect(res.body).toEqual({ ok: false, error: 'Unauthorised' });
  });

  test('treats same-character-length but different-byte-length secrets as invalid without throwing', async () => {
    process.env.EXTERNAL_CONTACTS_INGEST_SECRET = 'a';

    const res = await request(app)
      .post('/api/v1/integrations/external-contacts')
      .set('X-EventFlow-Integration-Secret', 'é')
      .set('X-EventFlow-Source', 'vexi')
      .send(validPayload);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ ok: false, error: 'Unauthorised' });
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
  });

  test('rejects invalid sources before storing the contact', async () => {
    const res = await request(app)
      .post('/api/v1/integrations/external-contacts')
      .set('X-EventFlow-Integration-Secret', 'test-secret')
      .set('X-EventFlow-Source', 'unknown@example.com')
      .send(validPayload);

    expect(res.status).toBe(403);
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('[ext-contacts] unknown source', {
      source: 'unknownexamplecom',
    });
  });

  test('rejects missing or malformed required fields cleanly', async () => {
    const res = await request(app)
      .post('/api/v1/integrations/external-contacts')
      .set('X-EventFlow-Integration-Secret', 'test-secret')
      .set('X-EventFlow-Source', 'vexi')
      .send({ name: '', email: 'not-an-email', message: '' });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('name is required');
    expect(res.body.error).toContain('email is invalid');
    expect(res.body.error).toContain('message is required');
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
  });

  test('suppresses duplicates within the dedupe window', async () => {
    rows.push({
      id: 'existing-contact-id',
      source: 'vexi',
      email: validPayload.email,
      message: validPayload.message,
      receivedAt: new Date().toISOString(),
    });

    const res = await request(app)
      .post('/api/v1/integrations/external-contacts')
      .set('X-EventFlow-Integration-Secret', 'test-secret')
      .set('X-EventFlow-Source', 'vexi')
      .send(validPayload);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, id: 'existing-contact-id', duplicate: true });
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
  });

  const send = app =>
    request(app)
      .post('/api/v1/integrations/external-contacts')
      .set('X-EventFlow-Integration-Secret', 'test-secret')
      .set('X-EventFlow-Source', 'vexi')
      .send(validPayload);

  test('confirms the stored record before acknowledging or notifying', async () => {
    const res = await send(app);
    expect(res.status).toBe(201);
    expect(rows).toEqual([
      expect.objectContaining({ id: res.body.id, source: 'vexi', status: 'new' }),
    ]);
    expect(dbUnified.findOne).toHaveBeenLastCalledWith(
      'external_contacts',
      { id: res.body.id },
      { throwOnError: true, requireCurrent: true }
    );
    expect(dbUnified.withTransaction).toHaveBeenCalledWith(expect.any(Function), {
      requireRollback: true,
      lockCollections: ['external_contacts'],
    });
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
    expect(notifyAdmins).toHaveBeenCalledWith(
      expect.objectContaining({ actionUrl: `/admin-tickets?tab=external&id=${res.body.id}` })
    );
    expect(committed).toBe(true);
    expect(alertsBeforeCommit).toBe(0);
  });

  test.each([null, false, { id: 'wrong-fixture' }])(
    'does not acknowledge a missing or mismatched insert receipt %p',
    async receipt => {
      dbUnified.insertOne.mockResolvedValueOnce(receipt);
      const failed = await send(app);
      expect(failed.status).toBe(500);
      expect(failed.body).toEqual({ ok: false, error: 'Storage error' });
      expect(notifyAdmins).not.toHaveBeenCalled();
      expect(rows).toHaveLength(0);
      const accepted = await send(app);
      expect(accepted.status).toBe(201);
      expect(rows).toHaveLength(1);
      expect(notifyAdmins).toHaveBeenCalledTimes(1);
    }
  );

  test('unconfirmed lookup, read-back or commit does not advertise an ID or alert', async () => {
    dbUnified.findOne.mockRejectedValueOnce(new Error('Synthetic read failure'));
    const lookup = await send(app);
    expect(lookup.status).toBe(500);
    expect(lookup.body.id).toBeUndefined();
    expect(dbUnified.insertOne).not.toHaveBeenCalled();
    dbUnified.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const readBack = await send(app);
    expect(readBack.status).toBe(500);
    expect(readBack.body.id).toBeUndefined();
    expect(rows).toHaveLength(0);
    dbUnified.withTransaction.mockImplementationOnce(async work => {
      await work();
      rows = [];
      throw new Error('Synthetic commit failure');
    });
    const commit = await send(app);
    expect(commit.status).toBe(500);
    expect(commit.body.id).toBeUndefined();
    expect(notifyAdmins).not.toHaveBeenCalled();
    const retry = await send(app);
    expect(retry.status).toBe(201);
    expect(rows).toHaveLength(1);
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
  });

  test('overlapping duplicate submissions return one durable ID and one alert', async () => {
    const responses = await Promise.all([send(app), send(app)]);
    expect(responses.map(res => res.status).sort()).toEqual([200, 201]);
    expect(responses[0].body.id).toBe(responses[1].body.id);
    expect(rows).toHaveLength(1);
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
  });

  test('does not store unsafe pageUrl values as clickable admin links', async () => {
    const res = await request(app)
      .post('/api/v1/integrations/external-contacts')
      .set('X-EventFlow-Integration-Secret', 'test-secret')
      .set('X-EventFlow-Source', 'vexi')
      .send({ ...validPayload, pageUrl: 'javascript:alert(1)' });

    expect(res.status).toBe(201);
    const [, record] = dbUnified.insertOne.mock.calls[0];
    expect(record.pageUrl).toBeNull();
  });
});
