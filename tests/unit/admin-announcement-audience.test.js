'use strict';

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'fixture-admin', email: 'fixture@example.invalid', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({
  apiLimiter: (_req, _res, next) => next(),
  writeLimiter: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/audit', () => ({
  auditLog: jest.fn(async () => ({ id: 'fixture-audit' })),
  auditMiddleware: () => (_req, _res, next) => next(),
  AUDIT_ACTIONS: {},
}));
jest.mock('../../db-unified', () => ({
  read: jest.fn(),
  write: jest.fn(),
  withTransaction: jest.fn(work => work()),
  findOne: jest.fn(),
  insertOne: jest.fn(),
  getDatabaseType: jest.fn(() => 'local'),
}));
const mockNotifications = [];
jest.mock('../../db', () => ({
  getDb: jest.fn(async () => ({
    collection: () => ({
      insertMany: async rows => {
        mockNotifications.push(...structuredClone(rows));
        return { acknowledged: true };
      },
      find(query) {
        const { Query } = require('mingo');
        let rows = mockNotifications.filter(row => new Query(query).test(row));
        const cursor = {
          sort: () => cursor,
          skip: offset => {
            rows = rows.slice(offset);
            return cursor;
          },
          limit: limit => {
            rows = rows.slice(0, limit);
            return cursor;
          },
          toArray: async () => rows,
        };
        return cursor;
      },
      countDocuments: async query => {
        const { Query } = require('mingo');
        return mockNotifications.filter(row => new Query(query).test(row)).length;
      },
    }),
  })),
}));

const express = require('express');
const request = require('supertest');
const db = require('../../db-unified');
const NotificationService = require('../../services/notification.service');
const adminRouter = require('../../routes/admin');
const publicRouter = require('../../routes/announcements');
const app = express();
app.use(express.json());
app.use('/api/admin', adminRouter);
app.use('/api/v1', publicRouter);
const web = request(app);
const base = '/api/admin/content/announcements';
const users = [
  { id: 'staff', role: 'admin', communityNotificationPreferences: { inApp: false } },
  { id: 'customer', role: 'customer', notify_account: false },
  { id: 'trade', role: 'supplier', notify_account: true },
];
let content;

beforeEach(() => {
  jest.clearAllMocks();
  mockNotifications.length = 0;
  const receipts = new Map();
  db.findOne.mockImplementation(async (_n, { id }) => receipts.get(id) || null);
  db.insertOne.mockImplementation(async (_n, row) => {
    receipts.set(row.id, row);
    return row;
  });
  content = {
    announcements: [
      { id: 'public', message: 'Synthetic public', active: true, type: 'info' },
      { id: 'draft', message: 'Synthetic inactive', active: false, type: 'info' },
    ],
  };
  db.read.mockImplementation(async name => structuredClone(name === 'content' ? content : users));
  db.write.mockImplementation(async (_collection, value) => {
    content = structuredClone(value);
    return true;
  });
});

test('quick staff-only notification is private, category admin in staff bell, not personal feed', async () => {
  const response = await web
    .post(`${base}/notify`)
    .send({ message: 'Synthetic staff only', type: 'info', target: 'admins', active: true })
    .expect(200);
  expect(response.body.announcement).toMatchObject({
    visibility: 'notification-only',
    notificationAudience: 'admins',
    active: false,
  });
  expect(response.body.notifiedCount).toBe(1);
  const noticeId = response.body.announcement.id;
  const publicView = await web.get('/api/v1/announcements').expect(200);
  expect(publicView.body.announcements.map(item => item.id)).toEqual(['public']);
  const svc = new NotificationService(await require('../../db').getDb(), null);
  const staff = await svc.getForUser('staff', { adminOnly: true });
  expect(staff.unreadCount).toBe(1);
  expect(staff.notifications[0]).toMatchObject({
    category: 'admin',
    message: 'Synthetic staff only',
  });
  expect((await svc.getForUser('staff', { excludeCategories: ['admin'] })).unreadCount).toBe(0);
  expect((await svc.getForUser('customer')).unreadCount).toBe(0);
  expect((await svc.getForUser('trade')).unreadCount).toBe(0);
  const scope = (await web.get(`${base}/${noticeId}`)).body;
  await web
    .put(`${base}/${noticeId}`)
    .send({
      active: true,
      requestId: require('crypto').randomUUID(),
      expectedRevision: scope.editRevision,
    })
    .expect(400);
  await web.post(`${base}/${noticeId}/notify`).send({ target: 'all' }).expect(400);
  expect(mockNotifications).toHaveLength(1);
  expect(content.announcements.find(item => item.id === noticeId).active).toBe(false);
  await web.post(`${base}/${noticeId}/notify`).send({ target: 'admins' }).expect(200);
  expect((await svc.getForUser('staff', { adminOnly: true })).unreadCount).toBe(2);
});

test('existing inactive notice sends to admins without activating banner; all and restricted remain personal', async () => {
  await web.post(`${base}/draft/notify`).send({ target: 'admins' }).expect(200);
  expect(content.announcements.find(item => item.id === 'draft').active).toBe(false);
  await web.post(`${base}/public/notify`).send({ target: 'all' }).expect(200);
  await web
    .post(`${base}/notify`)
    .send({ target: 'customers', message: 'Synthetic customer only' })
    .expect(200);
  await web
    .post(`${base}/notify`)
    .send({ target: 'suppliers', message: 'Synthetic trades only' })
    .expect(200);
  const svc = new NotificationService(await require('../../db').getDb(), null);
  expect((await svc.getForUser('staff', { adminOnly: true })).unreadCount).toBe(1);
  expect((await svc.getForUser('staff', { excludeCategories: ['admin'] })).unreadCount).toBe(1);
  expect((await svc.getForUser('customer')).notifications.map(row => row.message).sort()).toEqual([
    'Synthetic customer only',
    'Synthetic public',
  ]);
  expect((await svc.getForUser('trade')).notifications.map(row => row.message).sort()).toEqual([
    'Synthetic public',
    'Synthetic trades only',
  ]);
  expect(content.announcements.filter(row => row.active).map(row => row.id)).toEqual(['public']);
  expect(db.write.mock.calls.every(([name]) => name === 'content')).toBe(true);
});

test('explicit publication and explicit notification target are independent', async () => {
  await web.post(`${base}/notify`).send({ message: 'No audience' }).expect(400);
  await web.post(`${base}/draft/notify`).send({}).expect(400);
  expect(db.write).not.toHaveBeenCalled();
  expect(mockNotifications).toHaveLength(0);
  const draft = await web
    .post(base)
    .send({ requestId: require('crypto').randomUUID(), message: 'New draft' })
    .expect(200);
  expect(draft.body.announcement.active).toBe(false);
  const published = await web
    .post(base)
    .send({ requestId: require('crypto').randomUUID(), message: 'New public', active: true })
    .expect(200);
  expect(published.body.announcement).toMatchObject({ active: true, visibility: 'public-banner' });
  expect(mockNotifications).toHaveLength(0);
  // Even corrupt active flags on in-app-only records cannot expose a notice.
  content.announcements.push({
    id: 'private-legacy',
    message: 'Synthetic private',
    visibility: 'notification-only',
    notificationAudience: 'admins',
    active: true,
  });
  const response = await web.get('/api/v1/announcements').expect(200);
  expect(response.body.announcements.map(row => row.id).sort()).toEqual(
    ['public', published.body.announcement.id].sort()
  );
});

test('ambiguous historical notifications are withheld and cannot be retargeted until deliberately reviewed', async () => {
  content.announcements.push(
    {
      id: 'old-private',
      message: 'Synthetic historical staff',
      active: true,
      notifiedCount: 1,
      lastNotifiedAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 'old-unknown-zero',
      message: 'Synthetic historical unsent',
      active: true,
      notifiedCount: 0,
      lastNotifiedAt: null,
    },
    { id: 'old-public', message: 'Synthetic ordinary old public', active: true }
  );
  const original = structuredClone(content);
  const publicList = await web.get('/api/v1/announcements').expect(200);
  expect(publicList.body.announcements.map(row => row.id).sort()).toEqual(['old-public', 'public']);
  const staffList = await web.get(base).expect(200);
  expect(staffList.body.find(row => row.id === 'old-private').publicationUnverified).toBe(true);
  expect(staffList.body.find(row => row.id === 'old-unknown-zero').publicationUnverified).toBe(
    true
  );
  expect(staffList.body.find(row => row.id === 'old-public').publicationUnverified).toBe(false);
  const detail = await web.get(`${base}/old-private`).expect(200);
  expect(detail.body.publicationUnverified).toBe(true);
  expect(content).toEqual(original);
  expect(db.write).not.toHaveBeenCalled();
  await web.post(`${base}/old-private/notify`).send({ target: 'all' }).expect(409);
  await web.post(`${base}/old-private/notify`).send({ target: 'admins' }).expect(409);
  await web
    .put(`${base}/old-private`)
    .send({
      requestId: require('crypto').randomUUID(),
      expectedRevision: detail.body.editRevision,
      active: true,
    })
    .expect(409);
  await web
    .put(`${base}/old-private`)
    .send({
      requestId: require('crypto').randomUUID(),
      expectedRevision: detail.body.editRevision,
      active: true,
      confirmPublicRepublish: true,
    })
    .expect(409);
  expect(mockNotifications).toHaveLength(0);
  expect(db.write).not.toHaveBeenCalled();

  // Review and explicitly confirm a newly chosen public message, not an assumed
  // audience inferred from the historical recipient count.
  const reviewed = await web
    .put(`${base}/old-private`)
    .send({
      requestId: require('crypto').randomUUID(),
      expectedRevision: detail.body.editRevision,
      message: 'Synthetic reviewed public wording',
      active: true,
      confirmPublicRepublish: true,
    })
    .expect(200);
  expect(reviewed.body.announcement).toMatchObject({
    visibility: 'public-banner',
    active: true,
    publicationUnverified: false,
  });
  expect(mockNotifications).toHaveLength(0);
  const published = await web.get('/api/v1/announcements').expect(200);
  expect(published.body.announcements.find(row => row.id === 'old-private').message).toBe(
    'Synthetic reviewed public wording'
  );
  expect(published.body.announcements.some(row => row.id === 'old-unknown-zero')).toBe(false);
  // A new notify on an ordinary, unambiguous legacy public banner does not
  // retroactively make its publication ambiguous.
  await web.post(`${base}/old-public/notify`).send({ target: 'admins' }).expect(200);
  expect(content.announcements.find(row => row.id === 'old-public').visibility).toBe(
    'public-banner'
  );
  expect(
    (await web.get('/api/v1/announcements')).body.announcements.some(row => row.id === 'old-public')
  ).toBe(true);
});
