'use strict';

jest.mock('../../utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));
const mockDb = {
  findOne: jest.fn(),
  insertIfAbsent: jest.fn(),
  updateOne: jest.fn(),
};
jest.mock('../../db-unified', () => mockDb);
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, res, next) => {
    if (!req.get('x-fixture-user')) return res.status(401).json({ error: 'Unauthenticated' });
    req.user = { id: req.get('x-fixture-user'), role: 'customer' };
    next();
  },
}));
jest.mock('../../middleware/csrf', () => ({
  csrfProtection: (req, res, next) =>
    req.get('X-CSRF-Token') === 'local-fixture' ? next() : res.status(403).end(),
}));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));

const express = require('express');
const request = require('supertest');
const app = express();
app.use(express.json());
app.use('/api/shortlist', require('../../routes/shortlist'));

const business = {
  id: 'trade-one',
  ownerUserId: 'owner-one',
  name: 'Local Plumbing',
  category: 'Plumbing',
  approved: true,
  location: 'Cardiff',
};
const service = {
  id: 'service-one',
  supplierId: business.id,
  title: 'Tap repair & fitting',
  slug: 'tap-repair',
  approved: true,
  price_display: '£95',
  image: '/uploads/tap.webp',
};
let rows;
let services;
let supplier;
let owner;
function asUser(method, url = '/api/shortlist', user = 'buyer-one') {
  return request(app)
    [method](url)
    .set('X-Fixture-User', user)
    .set('X-Shortlist-Account', user)
    .set('X-CSRF-Token', 'local-fixture');
}
beforeEach(() => {
  rows = new Map();
  services = new Map([[service.id, service]]);
  supplier = business;
  owner = { id: business.ownerUserId, role: 'supplier' };
  jest.clearAllMocks();
  mockDb.findOne.mockImplementation(async (collection, filter) => {
    if (collection === 'shortlists') return structuredClone(rows.get(filter.userId) || null);
    if (collection === 'packages') return services.get(filter.id) || null;
    if (collection === 'suppliers') return filter.id === supplier.id ? supplier : null;
    if (collection === 'users') return filter.id === owner.id ? owner : null;
    return null;
  });
  mockDb.insertIfAbsent.mockImplementation(async (_collection, filter, row) => {
    if (rows.has(filter.userId))
      return { inserted: false, document: structuredClone(rows.get(filter.userId)) };
    rows.set(row.userId, structuredClone(row));
    return { inserted: true, document: row };
  });
  mockDb.updateOne.mockImplementation(async (_collection, filter, changes) => {
    const current = rows.get(filter.userId);
    const match =
      typeof filter.revision === 'object'
        ? current.revision === undefined
        : current.revision === filter.revision;
    if (!match) return false;
    rows.set(filter.userId, { ...current, ...structuredClone(changes.$set) });
    return true;
  });
});
test('saves public service with authoritative identity and metadata, not client assertions', async () => {
  const result = await asUser('post')
    .send({
      type: 'package',
      id: service.id,
      name: 'Wrong name',
      priceHint: '£1',
      href: '/unrelated',
    })
    .expect(200);
  expect(result.body.data.item).toMatchObject({
    type: 'package',
    id: service.id,
    name: 'Tap repair &amp; fitting',
    category: 'Plumbing',
    location: 'Cardiff',
    priceHint: '£95',
    href: '/package/tap-repair',
  });
  await asUser('get')
    .expect(200)
    .expect(res => expect(res.body.data.items).toHaveLength(1));
  await asUser('get', '/api/shortlist', 'buyer-two')
    .expect(200)
    .expect(res => expect(res.body.data.items).toHaveLength(0));
  await asUser('delete', '/api/shortlist/package/service-one').expect(200);
  await asUser('get')
    .expect(200)
    .expect(res => expect(res.body.data.items).toHaveLength(0));
});
test.each([
  { approved: false },
  { paused: true },
  { isTest: true },
  { demoOnly: true },
  { supplierId: 'missing' },
])('rejects a nonpublic service: %j', async changes => {
  services.set(service.id, { ...service, ...changes });
  await asUser('post').send({ type: 'package', id: service.id }).expect(404);
  expect(rows.size).toBe(0);
});
test('requires current supplier eligibility and explicit account/CSRF matching', async () => {
  supplier = { ...business, demoOnly: true };
  await asUser('post').send({ type: 'package', id: service.id }).expect(404);
  await request(app).post('/api/shortlist').send({ type: 'package', id: service.id }).expect(401);
  await asUser('post')
    .set('X-CSRF-Token', 'bad')
    .send({ type: 'package', id: service.id })
    .expect(403);
  await asUser('post')
    .set('X-Shortlist-Account', 'buyer-two')
    .send({ type: 'supplier', id: 'sup', name: 'Trade' })
    .expect(409);
  await asUser('get').set('X-Shortlist-Account', 'buyer-two').expect(409);
  expect(rows.size).toBe(0);
});
test('concurrent independent saves do not overwrite one another, and failures are not successes', async () => {
  const [first, second] = await Promise.all([
    asUser('post').send({ type: 'supplier', id: 'a', name: 'Trade A' }),
    asUser('post').send({ type: 'listing', id: 'b', name: 'Item B' }),
  ]);
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(
    rows
      .get('buyer-one')
      .items.map(item => item.id)
      .sort()
  ).toEqual(['a', 'b']);
  await asUser('post').send({ type: 'supplier', id: 'a', name: 'Trade A' }).expect(409);
  mockDb.updateOne.mockRejectedValueOnce(new Error('fixture write failed'));
  await asUser('delete', '/api/shortlist/supplier/a').expect(500);
  expect(rows.get('buyer-one').items).toHaveLength(2);
  mockDb.updateOne.mockRejectedValueOnce(new Error('fixture write failed'));
  await asUser('delete').expect(500);
  expect(rows.get('buyer-one').items).toHaveLength(2);
  await asUser('delete').expect(200);
  expect(rows.get('buyer-one').items).toHaveLength(0);
});

test.each([
  { role: 'customer' },
  { isTest: true },
  { deleted: true },
  { deletedAt: '2026-01-01' },
  { banned: true },
  { suspended: true, suspendedUntil: '2100-01-01' },
])('cannot save a service when its owner is not currently eligible: %j', async change => {
  owner = { ...owner, ...change };
  await asUser('post').send({ type: 'package', id: service.id }).expect(404);
  expect(rows.size).toBe(0);
});
test('completed historic suspension is not a reason to refuse a real available service', async () => {
  owner = { ...owner, suspended: true, suspendedUntil: '2000-01-01' };
  const res = await asUser('post').send({ type: 'package', id: service.id });
  expect(res.status).toBe(200);
});
