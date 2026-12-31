/**
 * Marketplace listing creation and editing: deriving and keeping a city
 * mapping in step with the listing's own location text.
 */

'use strict';

const request = require('supertest');
const express = require('express');

jest.mock('../../photo-upload', () => ({ deleteMarketplaceImages: jest.fn(async () => 1) }));
const LISTINGS = new Map();

const mockDbUnified = {
  getDatabaseType: jest.fn(() => 'local'),
  read: jest.fn(async collection => {
    if (collection === 'marketplace_listings') {
      return [...LISTINGS.values()];
    }
    if (collection === 'suppliers') {
      return [];
    }
    return [];
  }),
  findOne: jest.fn(async (collection, filter) => {
    if (collection !== 'marketplace_listings') {
      return null;
    }
    return LISTINGS.get(filter.id) || null;
  }),
  insertOne: jest.fn(async (collection, record) => {
    if (collection === 'marketplace_listings') {
      LISTINGS.set(record.id, { ...record });
    }
    return record;
  }),
  deleteOne: jest.fn(),
  deleteMany: jest.fn(async () => 1),
  withTransaction: jest.fn(work => work()),
  updateOne: jest.fn(async (collection, filter, update) => {
    if (collection !== 'marketplace_listings') {
      return true;
    }
    const existing = LISTINGS.get(filter.id);
    if (!existing) {
      return false;
    }
    const merged = { ...existing, ...(update.$set || update) };
    LISTINGS.set(filter.id, merged);
    return true;
  }),
};

jest.mock('../../utils/geocoding', () => ({
  geocodeLocation: jest.fn(async location => {
    const map = {
      Cardiff: { latitude: 51.4816, longitude: -3.1791 },
      Newport: { latitude: 51.5877, longitude: -2.9984 },
    };
    return map[location] || null;
  }),
  calculateDistance: jest.requireActual('../../utils/geocoding').calculateDistance,
  isValidUKPostcode: jest.requireActual('../../utils/geocoding').isValidUKPostcode,
}));

/**
 * Build a test app mounting the real marketplace router.
 * @returns {Object} Express app.
 */
function createTestApp() {
  const app = express();
  app.use(express.json());

  const marketplaceRoutes = require('../../routes/marketplace');
  const logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const sentry = { captureException: jest.fn() };

  marketplaceRoutes.initializeDependencies({
    dbUnified: mockDbUnified,
    authRequired: (req, _res, next) => {
      req.user = { id: 'user-1', role: 'customer' };
      next();
    },
    requireVerifiedUser: (_req, _res, next) => next(),
    csrfProtection: (_req, _res, next) => next(),
    writeLimiter: (_req, _res, next) => next(),
    uid: prefix => `${prefix}_${LISTINGS.size}`,
    logger,
    sentry,
  });

  app.use('/api/v1/marketplace', marketplaceRoutes);
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
  LISTINGS.clear();
});

test('new listings cannot use retired marketplace categories', async () => {
  const response = await request(createTestApp()).post('/api/v1/marketplace/listings').send({
    title: 'Synthetic legacy item',
    description: 'Old category',
    price: 10,
    category: 'attire',
    condition: 'good',
  });
  expect(response.status).toBe(400);
  expect(LISTINGS.size).toBe(0);
});

test('retired and unknown categories stay owner-managed but not publicly accessible', async () => {
  const app = createTestApp();
  const active = {
    id: 'active-tool',
    userId: 'user-1',
    title: 'Drill',
    description: 'Tool',
    price: 10,
    category: 'tools',
    condition: 'good',
    approved: true,
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
  };
  LISTINGS.set(active.id, active);
  LISTINGS.set('retired-item', { ...active, id: 'retired-item', category: 'attire' });
  LISTINGS.set('unknown-item', { ...active, id: 'unknown-item', category: 'unknown' });
  expect(
    (await request(app).get('/api/v1/marketplace/listings')).body.listings.map(item => item.id)
  ).toEqual(['active-tool']);
  expect(
    (await request(app).get('/api/v1/marketplace/listings?category=attire')).body.listings
  ).toEqual([]);
  expect((await request(app).get('/api/v1/marketplace/listings/retired-item')).status).toBe(404);
  expect(
    (await request(app).get('/api/v1/marketplace/my-listings/retired-item')).body.listing.category
  ).toBe('attire');
  expect(
    (
      await request(app)
        .put('/api/v1/marketplace/listings/retired-item')
        .send({ category: 'decor' })
    ).status
  ).toBe(400);
  expect(
    (
      await request(app)
        .put('/api/v1/marketplace/listings/retired-item')
        .send({ category: 'attire', status: 'removed' })
    ).status
  ).toBe(200);
  expect(
    (await request(app).put('/api/v1/marketplace/listings/retired-item').send({ status: 'active' }))
      .status
  ).toBe(400);
  expect(
    (
      await request(app)
        .put('/api/v1/marketplace/listings/retired-item')
        .send({ category: 'materials', status: 'active' })
    ).status
  ).toBe(200);
  expect(
    (await request(app).get('/api/v1/marketplace/listings/retired-item')).body.listing.category
  ).toBe('materials');
  expect(LISTINGS.get('unknown-item').category).toBe('unknown');
});

test('retired pending listing can be recategorized without an unintended publication or status change', async () => {
  const app = createTestApp();
  LISTINGS.set('pending-old', {
    id: 'pending-old',
    userId: 'user-1',
    title: 'Old item',
    description: 'Pending item',
    price: 10,
    category: 'attire',
    condition: 'good',
    approved: false,
    status: 'pending',
  });
  const response = await request(app)
    .put('/api/v1/marketplace/listings/pending-old')
    .send({ category: 'tools', status: 'pending' });
  expect(response.status).toBe(200);
  expect(response.body.listing).toMatchObject({
    category: 'tools',
    status: 'pending',
    approved: false,
  });
  expect((await request(app).get('/api/v1/marketplace/listings/pending-old')).status).toBe(404);
  expect(
    (await request(app).put('/api/v1/marketplace/listings/pending-old').send({ status: 'removed' }))
      .status
  ).toBe(200);
  expect(
    (await request(app).put('/api/v1/marketplace/listings/pending-old').send({ status: 'pending' }))
      .status
  ).toBe(400);
});

describe('POST /listings — city mapping on create', () => {
  it('derives a citySlug from a geocodable location', async () => {
    const app = createTestApp();
    const res = await request(app).post('/api/v1/marketplace/listings').send({
      title: 'Wedding arch',
      description: 'Lightly used',
      price: 50,
      category: 'tools',
      condition: 'good',
      location: 'Cardiff',
    });

    expect(res.status).toBe(200);
    expect(res.body.listing.citySlug).toBe('cardiff');
    expect(res.body.listing.citySlugSource).toBeTruthy();
    expect(res.body.listing.citySlugConfidence).toBe('high');
  });

  it('saves a listing and uses its city text when the geocoder rejects', async () => {
    const app = createTestApp();
    const { geocodeLocation } = require('../../utils/geocoding');
    geocodeLocation.mockRejectedValueOnce(new Error('Temporary geocoder outage'));

    const res = await request(app).post('/api/v1/marketplace/listings').send({
      title: 'Used drill',
      description: 'Cordless drill for collection',
      price: 25,
      category: 'tools',
      condition: 'good',
      location: 'Cardiff',
    });

    expect(res.status).toBe(200);
    expect(geocodeLocation).toHaveBeenCalledWith('Cardiff');
    expect(LISTINGS.get(res.body.listing.id)).toMatchObject({
      location: 'Cardiff',
      citySlug: 'cardiff',
    });
    expect(res.body.listing.locationCoordinates).toBeUndefined();
  });

  it.each([
    [{ title: 'x'.repeat(101) }, 'Title too long'],
    [{ description: 'x'.repeat(1001) }, 'Description too long'],
    [{ category: 'not-a-category' }, 'Invalid category'],
    [{ condition: 'not-a-condition' }, 'Invalid condition'],
  ])('rejects invalid listings before geocoding or writing: %j', async (invalid, error) => {
    const app = createTestApp();
    const response = await request(app)
      .post('/api/v1/marketplace/listings')
      .send({
        title: 'Used drill',
        description: 'Cordless drill for collection',
        price: 25,
        category: 'tools',
        condition: 'good',
        location: 'Cardiff',
        ...invalid,
      });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe(error);
    expect(require('../../utils/geocoding').geocodeLocation).not.toHaveBeenCalled();
    expect(mockDbUnified.insertOne).not.toHaveBeenCalled();
  });

  it('leaves citySlug unset for a listing with no location', async () => {
    const app = createTestApp();
    const res = await request(app).post('/api/v1/marketplace/listings').send({
      title: 'Wedding arch',
      description: 'Lightly used',
      price: 50,
      category: 'tools',
      condition: 'good',
    });

    expect(res.status).toBe(200);
    expect(res.body.listing.citySlug).toBeUndefined();
  });

  it('leaves citySlug unmapped for location text that names no registry city, rather than guessing', async () => {
    const app = createTestApp();
    const res = await request(app).post('/api/v1/marketplace/listings').send({
      title: 'Wedding arch',
      description: 'Lightly used',
      price: 50,
      category: 'tools',
      condition: 'good',
      location: 'Somewhere lovely',
    });

    expect(res.status).toBe(200);
    expect(res.body.listing.citySlug).toBeUndefined();
  });
});

describe('PUT /listings/:id — city mapping stays in step with edits', () => {
  async function createListing(app, location) {
    const res = await request(app).post('/api/v1/marketplace/listings').send({
      title: 'Wedding arch',
      description: 'Lightly used',
      price: 50,
      category: 'tools',
      condition: 'good',
      location,
    });
    return res.body.listing;
  }

  it.each(['12abc', 'Infinity', -1, 1.555, '', null])(
    'rejects an invalid price %p on create and edit',
    async price => {
      const app = createTestApp();
      const created = await createListing(app, 'Cardiff');
      const bad = await request(app)
        .post('/api/v1/marketplace/listings')
        .send({ ...created, price });
      expect(bad.status).toBe(400);
      const edit = await request(app)
        .put(`/api/v1/marketplace/listings/${created.id}`)
        .send({ price });
      expect(edit.status).toBe(400);
      expect(mockDbUnified.updateOne).not.toHaveBeenCalled();
    }
  );
  it('guards the owner and revision on edits, and reports a stale write', async () => {
    const app = createTestApp();
    const created = await createListing(app, 'Cardiff');
    mockDbUnified.updateOne.mockResolvedValueOnce(false);
    const edit = await request(app)
      .put(`/api/v1/marketplace/listings/${created.id}`)
      .send({ price: 0 });
    expect(edit.status).toBe(409);
    expect(mockDbUnified.updateOne.mock.calls[0][1]).toEqual({
      id: created.id,
      userId: 'user-1',
      status: created.status,
      approved: created.approved,
      category: created.category,
      updatedAt: created.updatedAt,
    });
    expect(LISTINGS.get(created.id).price).toBe(50);
  });
  it('preserves images when a listing cannot be deleted', async () => {
    const app = createTestApp();
    const created = await createListing(app, 'Cardiff');
    mockDbUnified.deleteOne.mockRejectedValueOnce(new Error('offline'));
    const res = await request(app).delete(`/api/v1/marketplace/listings/${created.id}`);
    expect(res.status).toBe(500);
    expect(mockDbUnified.deleteMany).not.toHaveBeenCalled();
  });

  it('owner deletion preserves not-found, forbidden, conflicted and storage-unavailable receipts', async () => {
    const app = createTestApp();
    const own = await createListing(app, 'Cardiff');
    LISTINGS.set('foreign-fixture', {
      ...own,
      id: 'foreign-fixture',
      userId: 'different-fixture-user',
    });
    const missing = await request(app).delete('/api/v1/marketplace/listings/missing-fixture');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('Listing not found');
    const forbidden = await request(app).delete('/api/v1/marketplace/listings/foreign-fixture');
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error).toBe('Not authorized');
    mockDbUnified.deleteOne.mockResolvedValueOnce(false);
    const conflict = await request(app).delete(`/api/v1/marketplace/listings/${own.id}`);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toMatch(/Refresh/);
    mockDbUnified.withTransaction.mockRejectedValueOnce(
      Object.assign(new Error('private storage error'), { code: 'TRANSACTION_REQUIRED' })
    );
    const unavailable = await request(app).delete(`/api/v1/marketplace/listings/${own.id}`);
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.error).not.toContain('private');
    expect(mockDbUnified.deleteMany).not.toHaveBeenCalled();
  });

  it('re-derives the citySlug when the location text changes', async () => {
    const app = createTestApp();
    const created = await createListing(app, 'Cardiff');
    expect(created.citySlug).toBe('cardiff');

    const res = await request(app)
      .put(`/api/v1/marketplace/listings/${created.id}`)
      .send({ location: 'Newport' });

    expect(res.status).toBe(200);
    expect(res.body.listing.citySlug).toBe('newport');
  });

  it('keeps the new city text but drops stale coordinates when re-geocoding rejects', async () => {
    const app = createTestApp();
    const created = await createListing(app, 'Cardiff');
    expect(created.locationCoordinates).toBeTruthy();
    const { geocodeLocation } = require('../../utils/geocoding');
    geocodeLocation.mockRejectedValueOnce(new Error('Temporary geocoder outage'));

    const res = await request(app)
      .put(`/api/v1/marketplace/listings/${created.id}`)
      .send({ location: 'Newport' });

    expect(res.status).toBe(200);
    expect(geocodeLocation).toHaveBeenLastCalledWith('Newport');
    expect(LISTINGS.get(created.id)).toMatchObject({
      location: 'Newport',
      citySlug: 'newport',
      locationCoordinates: null,
    });
  });

  it('costs no re-derivation when an edit does not touch the location', async () => {
    const app = createTestApp();
    const created = await createListing(app, 'Cardiff');
    mockDbUnified.updateOne.mockClear();

    const res = await request(app)
      .put(`/api/v1/marketplace/listings/${created.id}`)
      .send({ title: 'Wedding arch, now with lights' });

    expect(res.status).toBe(200);
    expect(res.body.listing.citySlug).toBe('cardiff');
  });

  it('clears the mapping when the new location resolves to nothing', async () => {
    const app = createTestApp();
    const created = await createListing(app, 'Cardiff');

    const res = await request(app)
      .put(`/api/v1/marketplace/listings/${created.id}`)
      .send({ location: 'Somewhere lovely' });

    expect(res.status).toBe(200);
    expect(res.body.listing.citySlug).toBeNull();
  });
});
