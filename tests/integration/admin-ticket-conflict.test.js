'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'admin-1', email: 'admin@example.test', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/audit', () => ({
  auditLog: jest.fn(),
  auditMiddleware: () => (_req, _res, next) => next(),
  AUDIT_ACTIONS: {},
}));
jest.mock('../../db-unified', () => ({
  findOne: jest.fn(),
  updateOne: jest.fn(),
  read: jest.fn(),
  getDatabaseType: jest.fn(() => 'local'),
}));
jest.mock('../../utils/postmark', () => ({ sendMail: jest.fn().mockResolvedValue({}) }));

const db = require('../../db-unified');
const postmark = require('../../utils/postmark');
const admin = require('../../routes/admin');
const base = {
  id: 'ticket-a',
  senderId: 'owner',
  senderType: 'customer',
  senderName: 'Owner',
  senderEmail: 'owner@example.test',
  subject: 'Test ticket',
  message: 'A valid message',
  status: 'open',
  priority: 'medium',
  responses: [],
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function app() {
  const web = express();
  web.use(express.json());
  web.use('/api/admin', admin);
  return web;
}

beforeEach(() => {
  jest.clearAllMocks();
  db.findOne.mockResolvedValue(structuredClone(base));
  db.updateOne.mockResolvedValue(false);
});

test('admin reply refuses a stale version without sending an email or success', async () => {
  const result = await request(app())
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply' });
  expect(result.status).toBe(409);
  expect(db.updateOne).toHaveBeenCalledWith(
    'tickets',
    { id: base.id, updatedAt: base.updatedAt },
    expect.objectContaining({
      $set: expect.objectContaining({
        responses: [expect.objectContaining({ message: 'Staff reply' })],
      }),
    }),
    { throwOnError: true }
  );
  expect(postmark.sendMail).not.toHaveBeenCalled();
});

test('admin reply notifies only after confirmed storage and rejects oversized content', async () => {
  db.updateOne.mockResolvedValue(true);
  const web = app();
  const long = await request(web)
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'x'.repeat(5001) });
  expect(long.status).toBe(400);
  expect(db.updateOne).not.toHaveBeenCalled();
  const result = await request(web)
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply' });
  expect(result.status).toBe(200);
  expect(postmark.sendMail).toHaveBeenCalledTimes(1);
});

test('admin metadata also refuses a stale version', async () => {
  const result = await request(app())
    .put('/api/admin/tickets/ticket-a')
    .send({ status: 'resolved' });
  expect(result.status).toBe(409);
  expect(db.updateOne).toHaveBeenCalledWith(
    'tickets',
    { id: base.id, updatedAt: base.updatedAt },
    expect.any(Object),
    { throwOnError: true }
  );
});
