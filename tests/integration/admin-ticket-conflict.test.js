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
  withTransaction: jest.fn(async work => work()),
}));
jest.mock('../../utils/postmark', () => ({ sendMail: jest.fn().mockResolvedValue({}) }));

const db = require('../../db-unified');
const postmark = require('../../utils/postmark');
const admin = require('../../routes/admin');
const { auditLog } = require('../../middleware/audit');
const REQUEST_ID = '123e4567-e89b-42d3-a456-426614174000';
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
  auditLog.mockResolvedValue({ id: 'fixture-audit' });
  postmark.sendMail.mockResolvedValue({
    provider: 'postmark',
    PostmarkMessageID: 'synthetic-provider-id',
    emailLogId: 'synthetic-log-id',
  });
});

test('admin reply refuses a stale version without sending an email or success', async () => {
  const result = await request(app())
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply', requestId: REQUEST_ID });
  expect(result.status).toBe(409);
  expect(db.updateOne).toHaveBeenCalledWith(
    'tickets',
    { id: base.id, updatedAt: base.updatedAt },
    expect.objectContaining({
      $set: expect.objectContaining({
        responses: [expect.objectContaining({ message: 'Staff reply' })],
      }),
    }),
    { throwOnError: true, requireCurrent: true }
  );
  expect(postmark.sendMail).not.toHaveBeenCalled();
});

function syntheticTicket(overrides = {}, { loseReceipt = false } = {}) {
  let row = { ...structuredClone(base), ...overrides };
  db.findOne.mockImplementation(async (_collection, filter) =>
    filter.id === row.id ? structuredClone(row) : null
  );
  db.updateOne.mockImplementation(async (_collection, filter, updates) => {
    if (filter.id !== row.id || filter.updatedAt !== row.updatedAt) {
      return false;
    }
    if (loseReceipt && row.responses.length) {
      return false;
    }
    row = { ...row, ...structuredClone(updates.$set) };
    return true;
  });
  return () => structuredClone(row);
}

test('admin reply notifies only after confirmed storage and rejects oversized content', async () => {
  syntheticTicket();
  const web = app();
  const long = await request(web)
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'x'.repeat(5001), requestId: REQUEST_ID });
  expect(long.status).toBe(400);
  expect(db.updateOne).not.toHaveBeenCalled();
  const result = await request(web)
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply', requestId: REQUEST_ID });
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    replySaved: true,
    duplicate: false,
    emailStatus: 'accepted',
    receiptRecorded: true,
    reply: {
      emailDelivery: {
        status: 'accepted',
        emailLogId: 'synthetic-log-id',
        providerMessageId: 'synthetic-provider-id',
      },
    },
  });
  expect(postmark.sendMail).toHaveBeenCalledTimes(1);
  expect(postmark.sendMail).toHaveBeenCalledWith(
    expect.objectContaining({ retryOnFailure: false })
  );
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

test('same reply identity survives replay, refusal, and changed-message conflict without duplicate dispatch', async () => {
  const stored = syntheticTicket();
  postmark.sendMail.mockRejectedValueOnce(
    Object.assign(new Error('fixture refusal'), { deliveryOutcome: 'failed' })
  );
  const web = app();
  const first = await request(web)
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply', requestId: REQUEST_ID })
    .expect(200);
  expect(first.body).toMatchObject({
    replySaved: true,
    emailStatus: 'failed',
    receiptRecorded: true,
  });
  const repeat = await request(web)
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply', requestId: REQUEST_ID })
    .expect(200);
  expect(repeat.body).toMatchObject({
    duplicate: true,
    emailStatus: 'failed',
    reply: first.body.reply,
  });
  await request(web)
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Changed reply', requestId: REQUEST_ID })
    .expect(409);
  expect(postmark.sendMail).toHaveBeenCalledTimes(1);
  expect(stored().responses).toHaveLength(1);
  expect(auditLog).toHaveBeenCalledTimes(2);
  expect(auditLog).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'TICKET_REPLY_EMAIL_RECEIPT',
      details: expect.objectContaining({
        replySaved: true,
        emailStatus: 'failed',
        emailAccepted: false,
      }),
    })
  );
});

test.each([
  [{ provider: 'outbox', outboxSaved: true }, 'outbox'],
  [{ provider: 'outbox', outboxSaved: false }, 'failed'],
  [{ previewSuppressed: true }, 'suppressed'],
  [{ status: 'queued', queueJobId: 'fixture-job' }, 'queued'],
  [{ provider: 'postmark' }, 'unknown'],
])('provider outcome %j yields %s rather than sent', async (providerResult, emailStatus) => {
  syntheticTicket();
  postmark.sendMail.mockResolvedValueOnce(providerResult);
  const result = await request(app())
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply', requestId: REQUEST_ID })
    .expect(200);
  expect(result.body).toMatchObject({ replySaved: true, emailStatus, receiptRecorded: true });
  expect(auditLog).toHaveBeenCalledWith(
    expect.objectContaining({
      details: expect.objectContaining({ emailStatus, emailAccepted: false }),
    })
  );
});

test('unconfirmed receipt and duplicate in-flight replay cannot trigger another provider attempt', async () => {
  const stored = syntheticTicket({}, { loseReceipt: true });
  let release, started;
  const providerStarted = new Promise(resolve => {
    started = resolve;
  });
  postmark.sendMail.mockImplementationOnce(() => {
    started();
    return new Promise(resolve => {
      release = resolve;
    });
  });
  const web = app();
  const send = () =>
    request(web)
      .post('/api/admin/tickets/ticket-a/reply')
      .send({ message: 'Staff reply', requestId: REQUEST_ID });
  const first = send().then(result => result);
  await providerStarted;
  const duplicate = await send().expect(200);
  expect(duplicate.body).toMatchObject({
    duplicate: true,
    emailStatus: 'unknown',
    receiptRecorded: false,
  });
  release({ provider: 'postmark', PostmarkMessageID: 'fixture-accepted' });
  expect((await first).body).toMatchObject({
    replySaved: true,
    emailStatus: 'unknown',
    receiptRecorded: false,
  });
  expect((await send().expect(200)).body).toMatchObject({
    duplicate: true,
    emailStatus: 'unknown',
    receiptRecorded: false,
  });
  expect(stored().responses).toHaveLength(1);
  expect(postmark.sendMail).toHaveBeenCalledTimes(1);
});

test('no recipient or missing operation ID does not attempt email', async () => {
  syntheticTicket({ senderEmail: '', email: '' });
  const web = app();
  await request(web)
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply' })
    .expect(400);
  expect(db.updateOne).not.toHaveBeenCalled();
  const result = await request(web)
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply', requestId: REQUEST_ID })
    .expect(200);
  expect(result.body).toMatchObject({
    replySaved: true,
    emailStatus: 'not_sent',
    receiptRecorded: true,
  });
  expect(postmark.sendMail).not.toHaveBeenCalled();
});

test('audit failure before reservation prevents provider dispatch; later receipt audit failure remains unknown without retry', async () => {
  syntheticTicket();
  auditLog.mockResolvedValueOnce(null);
  await request(app())
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply', requestId: REQUEST_ID })
    .expect(503);
  expect(postmark.sendMail).not.toHaveBeenCalled();

  // The real transaction rollback is verified in the native PostgreSQL suite.
  syntheticTicket();
  auditLog.mockResolvedValueOnce({ id: 'saved-reply-audit' }).mockResolvedValueOnce(null);
  const response = await request(app())
    .post('/api/admin/tickets/ticket-a/reply')
    .send({ message: 'Staff reply', requestId: REQUEST_ID })
    .expect(200);
  expect(response.body).toMatchObject({
    replySaved: true,
    replyAuditRecorded: true,
    emailStatus: 'unknown',
    receiptRecorded: false,
    receiptAuditRecorded: false,
  });
  expect(postmark.sendMail).toHaveBeenCalledTimes(1);
});

test('admin queue and selected detail expose the current waiting turn and deterministic triage order', async () => {
  const rows = [
    {
      ...base,
      id: 'closed',
      status: 'closed',
      priority: 'urgent',
      createdAt: '2026-01-01T00:00:00Z',
    },
    { ...base, id: 'unknown', priority: 'urgent' },
    {
      ...base,
      id: 'newer',
      priority: 'urgent',
      createdAt: '2026-01-02T00:00:00Z',
      responses: [{ userRole: 'admin', createdAt: '2026-01-03T00:00:00Z' }],
    },
    { ...base, id: 'older', priority: 'urgent', createdAt: '2026-01-01T00:00:00Z' },
  ];
  db.read.mockResolvedValue(rows);
  db.findOne.mockImplementation(
    async (_collection, filter) => rows.find(r => r.id === filter.id) || null
  );
  const list = await request(app()).get('/api/admin/tickets').expect(200);
  expect(list.body.items.map(row => row.id)).toEqual(['older', 'newer', 'unknown', 'closed']);
  expect(list.body.items[0]).toMatchObject({
    waitingState: 'waiting',
    waitingSince: '2026-01-01T00:00:00.000Z',
  });
  expect(list.body.items[1]).toMatchObject({ waitingState: 'cleared', waitingSince: null });
  expect(list.body.items[2]).toMatchObject({ waitingState: 'unknown', createdAt: null });
  const detail = await request(app()).get('/api/admin/tickets/older').expect(200);
  expect(detail.body.ticket).toMatchObject({
    waitingState: 'waiting',
    waitingSince: list.body.items[0].waitingSince,
  });
});
