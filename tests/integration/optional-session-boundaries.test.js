'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../../db-unified', () => ({
  findOne: jest.fn(),
  find: jest.fn(),
  read: jest.fn(),
  insertOne: jest.fn(),
  insertIfAbsent: jest.fn(),
}));
jest.mock('../../services/supplierEnquiryNotifier', () => ({ notifySupplierOfEnquiry: jest.fn() }));
const db = require('../../db-unified');
const {
  JWT_SECRET,
  getUserFromCookie,
  getCurrentUserFromCookie,
  userExtractionMiddleware,
} = require('../../middleware/auth');
const quote = require('../../routes/quote-requests');
const analytics = require('../../routes/analytics');
const profile = require('../../routes/supplier-profile-safe');
const cards = require('../../routes/supplier-profile-package-cards');
const legacyProfile = require('../../routes/suppliers');
const { notifySupplierOfEnquiry } = require('../../services/supplierEnquiryNotifier');

const accounts = new Map();
let rows, app, legacyApp;
const source = () => ({
  owner: { id: 'owner', email: 'owner@example.invalid', role: 'supplier', verified: true },
  reviewer: { id: 'reviewer', email: 'reviewer@example.invalid', role: 'admin', verified: true },
  customer: { id: 'customer', email: 'customer@example.invalid', role: 'customer', verified: true },
  outsider: { id: 'outsider', email: 'outsider@example.invalid', role: 'customer', verified: true },
});
function token(userId, extra = {}) {
  const now = Date.now() - 30000;
  return `token=${jwt.sign({ id: userId, email: 'stale@example.invalid', role: 'admin', auth_time: Math.floor(now / 1000), auth_time_ms: now, ...extra }, JWT_SECRET)}`;
}
function match(filter, row) {
  return Object.entries(filter).every(([field, value]) => row[field] === value);
}
function allRows(name) {
  return name === 'users' ? [...accounts.values()] : rows[name] || [];
}
function as(method, route, id, extra) {
  const query = request(app)[method](route);
  return id ? query.set('Cookie', token(id, extra)) : query;
}
const quoteForm = {
  name: 'Fixture Customer',
  email: 'fixture@example.invalid',
  eventType: 'Plumbing',
  location: 'Cardiff',
  notes: 'Replace fixture tap',
  suppliers: [{ id: 'public-trade' }],
};

beforeEach(() => {
  accounts.clear();
  Object.values(source()).forEach(account => accounts.set(account.id, account));
  rows = {
    suppliers: [
      {
        id: 'private-trade',
        ownerUserId: 'owner',
        name: 'Private Fixture Trade',
        category: 'Plumbing',
        approved: false,
      },
      {
        id: 'public-trade',
        ownerUserId: 'owner',
        name: 'Public Fixture Trade',
        category: 'Plumbing',
        approved: true,
        status: 'active',
      },
    ],
    packages: [
      {
        id: 'private-package',
        name: 'Private Fixture Package',
        supplierId: 'private-trade',
        approved: false,
      },
    ],
    analyticsEvents: [
      { event: 'supplier_view', userId: 'owner', timestamp: '2026-01-01T00:00:00Z' },
    ],
    quoteRequests: [
      {
        id: 'private-quote',
        userId: 'customer',
        name: 'Synthetic',
        notes: 'private fixture note',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'other-quote',
        userId: 'outsider',
        name: 'Other',
        notes: 'unrelated private note',
        createdAt: new Date().toISOString(),
      },
    ],
  };
  db.findOne
    .mockReset()
    .mockImplementation(
      async (collection, filter) => allRows(collection).find(row => match(filter, row)) || null
    );
  db.find
    .mockReset()
    .mockImplementation(async (collection, filter) =>
      allRows(collection).filter(row => match(filter, row))
    );
  db.read.mockReset().mockImplementation(async collection => allRows(collection));
  db.insertOne.mockReset().mockImplementation(async (collection, record) => {
    rows[collection].push(record);
    return record;
  });
  db.insertIfAbsent.mockReset();
  notifySupplierOfEnquiry.mockClear();
  const deps = {
    dbUnified: db,
    getUserFromCookie,
    logger: { warn: jest.fn(), error: jest.fn() },
    supplierIsProActive: () => false,
  };
  profile.initializeDependencies(deps);
  cards.initializeDependencies(deps);
  legacyProfile.initializeDependencies({
    ...deps,
    authRequired: (req, res, next) => next(),
    roleRequired: () => (req, res, next) => next(),
    supplierAnalytics: {},
  });
  legacyApp = express().use(express.json()).use(cookieParser());
  legacyApp.use('/api', legacyProfile);
  app = express().use(express.json()).use(cookieParser());
  app.use('/api/quote-requests', quote);
  app.use('/api/analytics', analytics);
  app.use('/api', profile);
  app.use('/api', cards);
  app.use('/api', legacyProfile);
  app.get('/optional-viewer', userExtractionMiddleware, (req, res) =>
    res.json({ user: req.user || null })
  );
  app.get('/checked-viewer', async (req, res) => {
    try {
      res.json({ user: await getCurrentUserFromCookie(req) });
    } catch {
      res.status(503).json({ user: null });
    }
  });
});

describe('current-account boundaries on otherwise optional/public routes', () => {
  test('quote list and detail expose only current signed-in owner data; revoked/suspended/deleted cookies cannot read it', async () => {
    const list = await as('get', '/api/quote-requests', 'customer').expect(200);
    expect(list.body.data.requests).toEqual([rows.quoteRequests[0]]);
    await as('get', '/api/quote-requests/private-quote', 'customer').expect(200);
    await as('get', '/api/quote-requests/private-quote', 'outsider').expect(403);
    await as('get', '/api/quote-requests', null).expect(401);
    for (const changes of [
      { suspended: true },
      { banned: true },
      { passwordChangedAt: new Date().toISOString() },
      { twoFactorChangedAt: new Date().toISOString() },
    ]) {
      accounts.set('customer', { ...source().customer, ...changes });
      await as('get', '/api/quote-requests', 'customer').expect(401);
      await as('get', '/api/quote-requests/private-quote', 'customer').expect(401);
    }
    accounts.delete('customer');
    await as('get', '/api/quote-requests/private-quote', 'customer').expect(401);
  });

  test('private analytics rejects signed admin claims from revoked, restricted and demoted accounts', async () => {
    const path = '/api/analytics/events';
    const valid = await as('get', path, 'reviewer').expect(200);
    expect(valid.body.data.events).toEqual(rows.analyticsEvents);
    await as('get', path, 'customer').expect(403);
    for (const changes of [
      { role: 'customer' },
      { suspended: true },
      { passwordChangedAt: new Date().toISOString() },
      { twoFactorChangedAt: new Date().toISOString() },
    ]) {
      accounts.set('reviewer', { ...source().reviewer, ...changes });
      db.read.mockClear();
      await as('get', path, 'reviewer').expect(403);
      expect(db.read).not.toHaveBeenCalled();
    }
  });

  test('guest quote submission is unchanged; revoked signed actor cannot write or send supplier notices', async () => {
    const guest = await as('post', '/api/quote-requests', null).send(quoteForm).expect(200);
    expect(
      rows.quoteRequests.find(row => row.id === guest.body.data.quoteRequestId).userId
    ).toBeNull();
    const attached = await as('post', '/api/quote-requests', 'customer')
      .send(quoteForm)
      .expect(200);
    expect(
      rows.quoteRequests.find(row => row.id === attached.body.data.quoteRequestId).userId
    ).toBe('customer');
    db.insertOne.mockClear();
    notifySupplierOfEnquiry.mockClear();
    accounts.get('customer').passwordChangedAt = new Date().toISOString();
    await as('post', '/api/quote-requests', 'customer').send(quoteForm).expect(401);
    expect(db.insertOne).not.toHaveBeenCalled();
    expect(notifySupplierOfEnquiry).not.toHaveBeenCalled();
  });

  test('canonical unknown or failed supplier lookup never falls through to legacy storage reads', async () => {
    db.read.mockClear();
    await as('get', '/api/suppliers/no-such-profile?preview=true', 'reviewer').expect(404);
    expect(db.read).not.toHaveBeenCalled();
    db.findOne.mockRejectedValueOnce(new Error('synthetic primary lookup failed'));
    await as('get', '/api/suppliers/private-trade?preview=true', 'reviewer').expect(500);
    expect(db.read).not.toHaveBeenCalled();
  });

  test('standalone legacy profile handler still demands explicit and current preview authority', async () => {
    const get = (id, preview = true) =>
      request(legacyApp)
        .get(`/api/suppliers/private-trade${preview ? '?preview=true' : ''}`)
        .set('Cookie', token(id));
    await get('reviewer', false).expect(404);
    await get('outsider').expect(404);
    await get('reviewer').expect(200).expect('Cache-Control', 'private, no-store');
    await get('owner').expect(200);
    accounts.get('reviewer').passwordChangedAt = new Date().toISOString();
    await get('reviewer').expect(404);
    accounts.get('owner').role = 'customer';
    await get('owner').expect(404);
    accounts.get('owner').role = 'supplier';
    db.findOne.mockRejectedValueOnce(new Error('synthetic account lookup failed'));
    await get('owner').expect(404);
    rows.suppliers[0].approved = true;
    rows.suppliers[0].demoOnly = true;
    await request(legacyApp).get('/api/suppliers/private-trade').expect(404);
  });

  test('private supplier profile/packages/cards require explicit preview and current supplier owner or admin authority', async () => {
    const paths = [
      '/api/suppliers/private-trade',
      '/api/suppliers/private-trade/packages',
      '/api/supplier-profile/private-trade/package-cards',
    ];
    for (const path of paths) {
      await as('get', path, 'owner').expect(404);
      await as('get', path, 'owner')
        .set('Referer', 'https://example.invalid/?preview=true')
        .expect(404);
      await as('get', `${path}?preview=true`, 'owner')
        .expect(200)
        .expect('Cache-Control', 'private, no-store');
      await as('get', `${path}?preview=true`, 'reviewer').expect(200);
      await as('get', `${path}?preview=true`, 'outsider').expect(404);
      await as('get', `${path}?preview=true`, null).expect(404);
    }
    accounts.get('reviewer').role = 'customer';
    accounts.get('owner').twoFactorChangedAt = new Date().toISOString();
    for (const path of paths) {
      await as('get', `${path}?preview=true`, 'owner').expect(404);
      await as('get', `${path}?preview=true`, 'reviewer').expect(404);
    }
    // The ordinary approved public record remains visible, but no stale owner privilege.
    await as('get', '/api/suppliers/public-trade', 'owner').expect(200);
  });

  test('optional viewer strips revoked/restricted claims and supplies fresh role/email; lookup failure fails closed', async () => {
    accounts.get('reviewer').role = 'customer';
    const fresh = await as('get', '/optional-viewer', 'reviewer').expect(200);
    expect(fresh.body.user).toMatchObject({ role: 'customer', email: 'reviewer@example.invalid' });
    accounts.get('reviewer').passwordChangedAt = new Date().toISOString();
    await as('get', '/optional-viewer', 'reviewer').expect(200, { user: null });
    accounts.get('customer').suspended = true;
    await as('get', '/checked-viewer', 'customer').expect(200, { user: null });
    db.findOne.mockRejectedValueOnce(new Error('synthetic DB failure'));
    await as('get', '/optional-viewer', 'owner').expect(200, { user: null });
    db.findOne.mockRejectedValueOnce(new Error('synthetic DB failure'));
    await as('get', '/checked-viewer', 'owner').expect(503, { user: null });
  });
});
