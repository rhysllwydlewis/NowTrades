'use strict';
const express = require('express');
const request = require('supertest');
const createPublicListingSeoRouter = require('../../routes/public-listing-seo');
const suppliers = require('../../routes/suppliers');

const store = {
  suppliers: [
    {
      id: 'business-one',
      ownerUserId: 'owner-one',
      name: 'Fixture plumbing business',
      category: 'Plumbing',
      approved: true,
    },
  ],
  users: [
    { id: 'owner-one', role: 'supplier' },
    { id: 'owner-two', role: 'supplier' },
    { id: 'reviewer', role: 'admin' },
  ],
  packages: [
    {
      id: 'private-service',
      supplierId: 'business-one',
      slug: 'private-draft',
      approved: false,
      isTest: true,
      title: 'Private service fixture',
      image: '/uploads/detail.webp',
      adminNotes: 'Internal notes',
    },
    {
      id: 'public-service',
      supplierId: 'business-one',
      slug: 'public-tap-repair',
      approved: true,
      title: 'Tap repair',
      price: 100,
    },
    {
      id: 'paused-service',
      supplierId: 'business-one',
      slug: 'paused-tap-repair',
      approved: true,
      paused: true,
      title: 'Paused service',
    },
    {
      id: 'demo-service',
      supplierId: 'business-one',
      slug: 'demo-tap-repair',
      approved: true,
      demoOnly: true,
      title: 'Private demo',
    },
  ],
  categories: [],
  public_calendar_events: [],
};
const db = {
  read: async name => structuredClone(store[name] || []),
  findOne: async (name, filter) =>
    structuredClone(
      (store[name] || []).find(row =>
        Object.entries(filter).every(([key, value]) => row[key] === value)
      ) || null
    ),
  find: async (name, filter) =>
    structuredClone(
      (store[name] || []).filter(row =>
        Object.entries(filter).every(([key, value]) => row[key] === value)
      )
    ),
};
const logger = { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() };
const resolvePreviewActor = async req => {
  // Isolated trusted fixture identity; real session validation belongs to the
  // shared middleware helper and its own integration tests.
  if (req.get('x-fixture-actor') === 'stale') return null;
  return store.users.find(user => user.id === req.get('x-fixture-actor')) || null;
};
const app = express();
app.use(
  createPublicListingSeoRouter({ dbUnified: db, logger, cacheTtlMs: 0, resolvePreviewActor })
);
suppliers.initializeDependencies({
  dbUnified: db,
  authRequired: (_req, _res, next) => next(),
  roleRequired: () => (_req, _res, next) => next(),
  supplierAnalytics: {},
  getUserFromCookie: () => null,
  supplierIsProActive: () => false,
  logger,
  resolvePreviewActor,
});
app.use('/api', suppliers);
app.use((_req, res) => res.sendStatus(404));

const page = '/package?id=private-service&preview=true';
const api = '/api/packages/private-service?preview=true';
function privateHeaders(response) {
  expect(response.headers['cache-control']).toMatch(/private.*no-store/);
  expect(response.headers['x-robots-tag']).toMatch(/noindex.*noarchive/);
}
test.each(['owner-one', 'reviewer'])(
  'authorizes explicit service preview for fresh owner/admin: %s',
  async actor => {
    const html = await request(app).get(page).set('X-Fixture-Actor', actor).expect(200);
    privateHeaders(html);
    expect(html.text).not.toContain('Private service fixture');
    expect(html.text).not.toContain('Internal notes');
    const result = await request(app).get(api).set('X-Fixture-Actor', actor).expect(200);
    privateHeaders(result);
    expect(result.body).toMatchObject({
      preview: true,
      package: { id: 'private-service', title: 'Private service fixture' },
    });
    expect(result.body.package.adminNotes).toBeUndefined();
  }
);
test.each(['', 'owner-two', 'stale'])(
  'denies private service page and API without matching current authority: %s',
  async actor => {
    const html = await request(app).get(page).set('X-Fixture-Actor', actor).expect(404);
    privateHeaders(html);
    expect(html.text).not.toMatch(/<script[^>]*src="\/assets\/js\/pages\/package-init/);
    expect(html.text).not.toContain('Private service fixture');
    const result = await request(app).get(api).set('X-Fixture-Actor', actor).expect(404);
    privateHeaders(result);
    expect(result.body.package).toBeUndefined();
  }
);
test('normal public route/API never exposes paused, private or demo service, even to owner', async () => {
  for (const slug of ['private-service', 'paused-service', 'demo-service']) {
    await request(app).get(`/package/${slug}`).set('X-Fixture-Actor', 'owner-one').expect(404);
    await request(app).get(`/api/packages/${slug}`).set('X-Fixture-Actor', 'owner-one').expect(404);
  }
  await request(app)
    .get('/api/packages/public-service')
    .expect(200)
    .expect(res => expect(res.body.package.id).toBe('public-service'));
  await request(app)
    .get('/package/private-draft?preview=true')
    .set('X-Fixture-Actor', 'owner-one')
    .expect(404);
  await request(app)
    .get('/package?slug=private-draft&preview=true')
    .set('X-Fixture-Actor', 'owner-one')
    .expect(404);
  await request(app)
    .get('/api/packages/private-draft?preview=true')
    .set('X-Fixture-Actor', 'owner-one')
    .expect(404);
});

describe('current owner controls public service discovery', () => {
  const originalOwner = { ...store.users[0] };
  afterEach(() => {
    store.users[0] = { ...originalOwner };
  });
  test.each([
    ['deleted', { deleted: true }],
    ['soft deleted', { isDeleted: true }],
    ['dated deletion', { deletedAt: '2026-01-01' }],
    ['test', { isTest: true }],
    ['wrong role', { role: 'customer' }],
    ['no role', { role: undefined }],
    ['banned', { banned: true }],
    ['suspended', { suspended: true, suspensionExpiresAt: '2100-01-01' }],
  ])('every public URL rejects %s owners after warming its lookup', async (_label, change) => {
    await request(app).get('/api/packages/public-service').expect(200);
    const initial = await request(app).get('/package?id=public-service').expect(301);
    const canonical = initial.headers.location;
    await request(app).get(canonical).expect(200);
    store.users[0] = { ...originalOwner, ...change };
    await request(app).get('/api/packages/public-service').expect(404);
    await request(app).get('/package?id=public-service').expect(404);
    const result = await request(app).get(canonical).expect(404);
    expect(result.headers['cache-control']).toMatch(/no-store/);
  });
  test('a completed suspension no longer removes a legitimate active trade', async () => {
    store.users[0] = { ...originalOwner, suspended: true, suspensionExpiresAt: '2000-01-01' };
    await request(app).get('/api/packages/public-service').expect(200);
    const initial = await request(app).get('/package?id=public-service').expect(301);
    await request(app).get(initial.headers.location).expect(200);
  });
});

test.each([
  { deleted: true },
  { deactivatedAt: '2026-05-01' },
  { active: false },
  { banned: true },
])('a no-longer-active account cannot open its old private preview: %j', async change => {
  const original = store.users[0];
  try {
    store.users[0] = { ...original, ...change };
    await request(app).get(page).set('X-Fixture-Actor', 'owner-one').expect(404);
    await request(app).get(api).set('X-Fixture-Actor', 'owner-one').expect(404);
  } finally {
    store.users[0] = original;
  }
});
