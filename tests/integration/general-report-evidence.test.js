'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/auth', () => ({
  authRequired(req, _res, next) {
    req.user = {
      id: 'fixture-reporter',
      email: 'reporter@example.invalid',
      role: req.headers['x-test-role'] || 'customer',
    };
    next();
  },
  roleRequired: role => (req, res, next) =>
    req.user.role === role ? next() : res.status(403).json({ error: 'Forbidden' }),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/audit', () => ({ auditLog: jest.fn().mockResolvedValue({ id: 'fixture-audit' }), AUDIT_ACTIONS: {} }));
jest.mock('express-rate-limit', () => () => (_req, _res, next) => next());
jest.mock('../../store', () => ({ uid: jest.fn() }));
jest.mock('../../db-unified', () => ({
  findOne: jest.fn(),
  read: jest.fn(),
  insertOne: jest.fn(),
  updateOne: jest.fn(),
  withTransaction: jest.fn(async work => work()),
}));
const db = require('../../db-unified');
const { uid } = require('../../store');
const { auditLog } = require('../../middleware/audit');
const router = require('../../routes/reports');

const app = express();
app.use(express.json());
app.use('/api/reports', router);
app.use('/api', router);
const web = request(app);
let rows;
let reports;
const reporterText = 'Synthetic private reporter narrative';
const privateMessage = 'Synthetic selected message text';
const privateMarker = 'synthetic-private-value-not-for-report';
const photoRef = 'https://fixture-photo.example.invalid/image?private-placeholder=fixture';
const match = (record, filter) =>
  Object.entries(filter).every(([key, value]) => value?.$exists === false ? !Object.hasOwn(record, key) : record[key] === value);

beforeEach(() => {
  jest.clearAllMocks();
  let n = 0;
  uid.mockImplementation(() => `report-fixture-${++n}`);
  reports = [];
  rows = {
    reports,
    audit_logs: [],
    users: [
      {
        id: 'fixture-user',
        name: 'Public display',
        role: 'customer',
        email: 'target@example.invalid',
        passwordHash: privateMarker,
        resetToken: privateMarker,
        account: { secret: privateMarker },
      },
    ],
    suppliers: [
      {
        id: 'fixture-supplier',
        name: 'Synthetic trade',
        category: 'Plumbing',
        description_short: 'Public listing text',
        billing: { private: privateMarker },
        photosGallery: [
          {
            id: 'fixture-photo',
            url: photoRef,
            caption: 'Public gallery caption',
            storage: { secret: privateMarker },
          },
        ],
      },
    ],
    reviews: [
      {
        id: 'fixture-review',
        supplierId: 'fixture-supplier',
        userId: 'fixture-reviewer',
        rating: 3,
        title: 'Synthetic review',
        comment: 'Public review text',
        privateMetadata: privateMarker,
      },
    ],
    messages: [
      {
        id: 'fixture-message',
        senderId: 'fixture-sender',
        threadId: 'fixture-thread',
        content: privateMessage,
        attachments: [{ url: photoRef, private: privateMarker }],
        readBy: [{ id: privateMarker }],
        nested: { privateMarker },
      },
    ],
    chat_messages_v4: [],
  };
  db.read.mockImplementation(async collection => structuredClone(rows[collection] || []));
  db.findOne.mockImplementation(async (collection, filter) =>
    structuredClone((rows[collection] || []).find(record => match(record, filter)) || null)
  );
  db.insertOne.mockImplementation(async (collection, row) => {
    rows[collection].push(structuredClone(row));
    return true;
  });
  auditLog.mockImplementation(async event => {
    const entry = { id: `fixture-audit-${rows.audit_logs.length + 1}`, ...structuredClone(event) };
    rows.audit_logs.push(entry);
    return entry;
  });
  db.updateOne.mockImplementation(async (collection, filter, update) => {
    const row = rows[collection].find(record => match(record, filter));
    if (!row) {return false;}
    Object.assign(row, structuredClone(update.$set));
    return true;
  });
});

function postReport(type, targetId) {
  return web.post('/api/reports').send({ type, targetId, reason: 'other', details: reporterText });
}
const staffGet = path => web.get(path).set('x-test-role', 'admin');

test('intake stores only typed evidence and preserves narrowly scoped report acknowledgement', async () => {
  for (const [type, id] of [
    ['user', 'fixture-user'],
    ['supplier', 'fixture-supplier'],
    ['review', 'fixture-review'],
    ['message', 'fixture-message'],
    ['photo', photoRef],
  ]) {
    const response = await postReport(type, id).expect(201);
    expect(Object.keys(response.body.report).sort()).toEqual([
      'createdAt',
      'id',
      'reason',
      'status',
      'type',
    ]);
  }
  const byType = Object.fromEntries(reports.map(row => [row.type, row]));
  expect(byType.user.targetData).toEqual({
    id: 'fixture-user',
    name: 'Public display',
    role: 'customer',
  });
  expect(byType.supplier.targetData).toMatchObject({
    name: 'Synthetic trade',
    category: 'Plumbing',
    description: 'Public listing text',
  });
  expect(byType.review.targetData).toMatchObject({
    supplierId: 'fixture-supplier',
    rating: 3,
    text: 'Public review text',
  });
  expect(byType.message.targetData).toMatchObject({
    senderId: 'fixture-sender',
    conversationId: 'fixture-thread',
    attachmentCount: 1,
  });
  expect(byType.photo).toMatchObject({
    targetId: 'fixture-photo',
    targetData: {
      supplierId: 'fixture-supplier',
      photoId: 'fixture-photo',
      caption: 'Public gallery caption',
    },
  });
  expect(JSON.stringify(reports)).not.toContain(privateMarker);
  expect(JSON.stringify(reports)).not.toContain(privateMessage);
  expect(JSON.stringify(reports)).not.toContain(photoRef);
  expect(reports.every(report => report.evidenceVersion === 1)).toBe(true);
});

test('staff queue and decision receipts omit legacy underlying record and private text; detail is authorised and bounded', async () => {
  reports.push({
    id: 'old-user-report',
    type: 'user',
    targetId: 'fixture-user',
    targetData: rows.users[0],
    reason: 'other',
    details: reporterText,
    status: 'pending',
    resolutionNotes: 'Synthetic private resolution note',
    reportedBy: 'fixture-reporter',
    reporterEmail: 'reporter@example.invalid',
  });
  reports.push({
    id: 'old-message-report',
    type: 'message',
    targetId: 'fixture-message',
    targetData: {
      ...rows.messages[0],
      content: `Synthetic historical excerpt ${'x'.repeat(1500)}`,
    },
    reason: 'harassment',
    status: 'pending',
    details: reporterText,
    reportedBy: 'fixture-reporter',
  });
  const list = await staffGet('/api/admin/reports').expect(200);
  for (const row of list.body.items) {
    expect(row).not.toHaveProperty('targetData');
    expect(row).not.toHaveProperty('targetId');
    expect(row).not.toHaveProperty('details');
    expect(row).not.toHaveProperty('reporterEmail');
    expect(row).not.toHaveProperty('resolutionNotes');
  }
  expect(JSON.stringify(list.body)).not.toContain(privateMarker);
  expect(JSON.stringify(list.body)).not.toContain(privateMessage);
  await web.get('/api/admin/reports/old-message-report').expect(403);
  const user = await staffGet('/api/admin/reports/old-user-report').expect(200);
  expect(user.body.report.targetData).toEqual({
    id: 'fixture-user',
    name: 'Public display',
    role: 'customer',
  });
  expect(user.body.report.details).toBe(reporterText);
  expect(JSON.stringify(user.body)).not.toContain(privateMarker);
  expect(JSON.stringify(user.body)).not.toContain('target@example.invalid');
  const message = await staffGet('/api/admin/reports/old-message-report').expect(200);
  expect(message.body.report).toMatchObject({
    currentMessageStatus: 'available',
    currentMessageExcerpt: privateMessage,
  });
  expect(message.body.report.historicalMessageExcerpt).toHaveLength(1000);
  expect(message.body.report.targetData).not.toHaveProperty('content');
  expect(JSON.stringify(message.body)).not.toContain(privateMarker);
  expect(JSON.stringify(message.body)).not.toContain(photoRef);
  // DTO projection does not mutate historic evidence on read.
  expect(reports[0].targetData.passwordHash).toBe(privateMarker);
  expect(db.updateOne).not.toHaveBeenCalled();
  const decision = await web
    .post('/api/admin/reports/old-user-report/resolve')
    .set('x-test-role', 'admin')
    .send({ resolution: 'invalid', expectedStatus: 'pending', expectedUpdatedAt: null })
    .expect(200);
  expect(decision.body.report).not.toHaveProperty('targetData');
  expect(decision.body.report).not.toHaveProperty('details');
  expect(decision.body.report).toMatchObject({ status: 'resolved', resolution: 'invalid' });
  const dismissal = await web
    .post('/api/admin/reports/old-message-report/dismiss')
    .set('x-test-role', 'admin')
    .send({ expectedStatus: 'pending', expectedUpdatedAt: null })
    .expect(200);
  expect(dismissal.body.report).not.toHaveProperty('targetData');
  expect(dismissal.body.report).toMatchObject({ status: 'dismissed', resolution: 'invalid' });
});

test('new message detail gets only the selected current excerpt and accurately marks missing targets', async () => {
  const created = await postReport('message', 'fixture-message').expect(201);
  const id = created.body.report.id;
  const detail = await staffGet(`/api/admin/reports/${id}`).expect(200);
  expect(detail.body.report.currentMessageExcerpt).toBe(privateMessage);
  expect(detail.body.report.historicalMessageExcerpt).toBeUndefined();
  rows.messages = [];
  const missing = await staffGet(`/api/admin/reports/${id}`).expect(200);
  expect(missing.body.report.currentMessageStatus).toBe('not_found');
  expect(missing.body.report.currentMessageExcerpt).toBeUndefined();
  expect(missing.body.report.targetData.attachmentCount).toBe(1);
});

test('legacy photo with no stable ID uses opaque reference, and object details are rejected', async () => {
  delete rows.suppliers[0].photosGallery[0].id;
  await postReport('photo', photoRef).expect(201);
  expect(reports[0].targetId).toMatch(/^photo-ref:/);
  expect(JSON.stringify(reports)).not.toContain(photoRef);
  await postReport('photo', photoRef).expect(400);
  await web
    .post('/api/reports')
    .send({
      type: 'user',
      targetId: 'fixture-user',
      reason: 'other',
      details: { raw: privateMarker },
    })
    .expect(400);
  expect(reports).toHaveLength(1);
});
