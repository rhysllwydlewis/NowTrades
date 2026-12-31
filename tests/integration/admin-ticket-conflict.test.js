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
    .send({ status: 'resolved', expectedUpdatedAt: base.updatedAt });
  expect(result.status).toBe(409);
  expect(db.updateOne).toHaveBeenCalledWith(
    'tickets',
    { id: base.id, updatedAt: base.updatedAt },
    expect.any(Object),
    { throwOnError: true, requireCurrent: true }
  );
});

test('stale screen revision refuses dirty assignment before writing current status or priority', async () => {
  db.findOne.mockResolvedValue({
    ...base,
    status: 'closed',
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  const result = await request(app()).put('/api/admin/tickets/ticket-a').send({
    expectedUpdatedAt: base.updatedAt,
    assignedTo: 'staff@example.invalid',
  });
  expect(result.status).toBe(409);
  expect(db.updateOne).not.toHaveBeenCalled();
});

test('assignment-only write preserves status and automatic priority, requiring exact revision', async () => {
  db.findOne.mockResolvedValue({ ...base, status: 'closed', prioritySource: 'auto' });
  db.updateOne.mockResolvedValue(true);
  const result = await request(app()).put('/api/admin/tickets/ticket-a').send({
    expectedUpdatedAt: base.updatedAt,
    assignedTo: ' staff@example.invalid ',
  });
  expect(result.status).toBe(200);
  expect(result.body.ticket).toMatchObject({
    status: 'closed',
    priority: 'medium',
    prioritySource: 'auto',
    assignedTo: 'staff@example.invalid',
  });
  expect(db.updateOne.mock.calls[0][2].$set).toEqual({
    assignedTo: 'staff@example.invalid',
    updatedAt: result.body.ticket.decisionRevision,
    updatedBy: 'admin-1',
  });
});

test('unchanged automatic priority is a no-op, actual priority change marks provenance', async () => {
  db.findOne.mockResolvedValue({ ...base, prioritySource: 'auto' });
  db.updateOne.mockResolvedValue(true);
  const web = app();
  const same = await request(web)
    .put('/api/admin/tickets/ticket-a')
    .send({ expectedUpdatedAt: base.updatedAt, priority: 'medium' });
  expect(same.status).toBe(200);
  expect(same.body.changed).toBe(false);
  expect(same.body.ticket.prioritySource).toBe('auto');
  expect(db.updateOne).not.toHaveBeenCalled();
  const changed = await request(web)
    .put('/api/admin/tickets/ticket-a')
    .send({ expectedUpdatedAt: base.updatedAt, priority: 'urgent' });
  expect(changed.status).toBe(200);
  expect(changed.body.ticket.prioritySource).toBe('admin');
  expect(changed.body.ticket.priorityRank).toBe(4);
  expect(db.updateOne.mock.calls[0][2].$set).toEqual({
    priority: 'urgent',
    prioritySource: 'admin',
    updatedAt: changed.body.ticket.decisionRevision,
    updatedBy: 'admin-1',
  });
});

test('missing revision and non-scalar assignment refuse write, legacy missing timestamp explicit null is supported', async () => {
  const web = app();
  await request(web)
    .put('/api/admin/tickets/ticket-a')
    .send({ assignedTo: 'staff@example.invalid' })
    .expect(400);
  await request(web)
    .put('/api/admin/tickets/ticket-a')
    .send({ expectedUpdatedAt: base.updatedAt, assignedTo: {} })
    .expect(400);
  expect(db.updateOne).not.toHaveBeenCalled();
  const legacy = { ...base };
  delete legacy.updatedAt;
  db.findOne.mockResolvedValue(legacy);
  db.updateOne.mockResolvedValue(true);
  const detail = await request(web).get('/api/admin/tickets/ticket-a').expect(200);
  expect(detail.body.ticket.decisionRevision).toBeNull();
  await request(web)
    .put('/api/admin/tickets/ticket-a')
    .send({ expectedUpdatedAt: null, assignedTo: 'staff@example.invalid' })
    .expect(200);
  expect(db.updateOne.mock.calls[0][1]).toEqual({ id: base.id, updatedAt: { $exists: false } });
});

test.each(['ticketId', '_id'])(
  'strict detail still reads legacy %s alias without enabling alias writes',
  async alias => {
    const legacy = { ...base, [alias]: 'legacy-ticket' };
    delete legacy.id;
    db.findOne.mockResolvedValue(null);
    db.read.mockResolvedValue([legacy]);
    const web = app();
    const detail = await request(web).get('/api/admin/tickets/legacy-ticket').expect(200);
    expect(detail.body.ticket.id).toBe('legacy-ticket');
    expect(db.read).toHaveBeenCalledWith('tickets', { throwOnError: true, requireCurrent: true });
    await request(web)
      .put('/api/admin/tickets/legacy-ticket')
      .send({ status: 'resolved', expectedUpdatedAt: legacy.updatedAt })
      .expect(404);
    expect(db.updateOne).not.toHaveBeenCalled();
  }
);
