'use strict';
const express = require('express');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
jest.mock('../../middleware/auth', () => ({
  getUserFromCookie: async req => ({ id: req.get('fixture-user') || 'customer-a' }),
  getCurrentUserFromCookie: async req => ({ id: req.get('fixture-user') || 'customer-a' }),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));
jest.mock('../../services/supplierEnquiryNotifier', () => ({ notifySupplierOfEnquiry: jest.fn() }));
jest.mock('../../db-unified', () => ({
  findOne: async (_name, { id }) => ({
    id,
    ownerUserId: 'trade-owner',
    approved: true,
    category: 'Plumbing',
    name: 'Test plumbing',
  }),
  insertIfAbsent: jest.fn(),
}));
const db = require('../../db-unified');
const { notifySupplierOfEnquiry } = require('../../services/supplierEnquiryNotifier');
const app = express();
app.use(express.json(), require('../../routes/quote-requests'));

test('returns the same quote on retry, rejects a changed payload, and scopes the key to the user', async () => {
  const records = new Map();
  db.insertIfAbsent.mockImplementation(async (_name, filter, document) => {
    const key = JSON.stringify(filter);
    if (records.has(key)) {
      return { inserted: false, document: records.get(key) };
    }
    records.set(key, document);
    return { inserted: true, document };
  });
  const body = {
    name: 'Fixture User',
    email: 'fixture@example.invalid',
    location: 'Cardiff',
    eventType: 'Repairs',
    notes: 'Repair tap',
    suppliers: [{ id: 'synthetic-plumber' }],
    idempotencyKey: randomUUID(),
  };
  const original = await request(app).post('/').send(body).expect(200);
  const retry = await request(app).post('/').send(body).expect(200);
  expect(retry.body).toEqual(original.body);
  await request(app)
    .post('/')
    .send({ ...body, notes: 'Different job' })
    .expect(409);
  expect(records.size).toBe(1);
  expect(notifySupplierOfEnquiry).toHaveBeenCalledTimes(1);
  const other = await request(app)
    .post('/')
    .set('fixture-user', 'customer-b')
    .send(body)
    .expect(200);
  expect(other.body.data.quoteRequestId).not.toBe(original.body.data.quoteRequestId);
  expect(records.size).toBe(2);
});

test.each([
  [{ email: 'not an email' }, 'Valid email is required'],
  [{ phone: 'call anytime' }, 'Invalid phone number format'],
  [{ eventDate: 'next blue moon' }, 'Invalid event date'],
  [{ suppliers: [] }, 'Choose between one and ten tradespeople'],
])('refuses invalid quotes without writing or notifying: %j', async (invalid, error) => {
  db.insertIfAbsent.mockClear();
  notifySupplierOfEnquiry.mockClear();
  const result = await request(app)
    .post('/')
    .send({
      name: 'Fixture User',
      email: 'fixture@example.invalid',
      location: 'Cardiff',
      eventType: 'Repairs',
      notes: 'Repair tap',
      suppliers: [{ id: 'synthetic-plumber' }],
      idempotencyKey: randomUUID(),
      ...invalid,
    });
  expect(result.status).toBe(400);
  expect(result.body).toEqual({ success: false, error });
  expect(db.insertIfAbsent).not.toHaveBeenCalled();
  expect(notifySupplierOfEnquiry).not.toHaveBeenCalled();
});
