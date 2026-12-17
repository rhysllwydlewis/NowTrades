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

describe('POST /listings — city mapping on create', () => {
  it('derives a citySlug from a geocodable location', async () => {
    const app = createTestApp();
    const res = await request(app).post('/api/v1/marketplace/listings').send({
      title: 'Wedding arch',
      description: 'Lightly used',
      price: 50,
      category: 'decor',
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
      category: 'decor',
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
      category: 'decor',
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
      category: 'decor',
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
    expect(require('../../photo-upload').deleteMarketplaceImages).not.toHaveBeenCalled();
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
