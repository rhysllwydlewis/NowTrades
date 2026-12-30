/**
 * Server-rendered category directory pages: status codes, redirects, headers
 * and the difference between "reachable" and "indexable".
 */

'use strict';

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-secret-key-for-testing-only-minimum-32-characters-long';

const express = require('express');
const request = require('supertest');

const store = new Map();

const mockDb = {
  reset() {
    store.clear();
  },
  seed(collection, records) {
    store.set(
      collection,
      records.map(record => ({ ...record }))
    );
  },
  all(collection) {
    return store.get(collection) || [];
  },
  read: jest.fn(async collection => mockDb.all(collection)),
};

jest.mock('../../db-unified', () => mockDb);
jest.mock('../../middleware/rateLimits', () => {
  const passthrough = (req, res, next) => next();
  return { apiLimiter: passthrough, publicReadLimiter: passthrough, writeLimiter: passthrough };
});

const categoryDirectoryRoutes = require('../../routes/category-directory');

/**
 * Build a test app that mounts the category directory routes and a 404 fallback.
 * @returns {Object} Express app.
 */
function buildApp() {
  const app = express();
  app.use(categoryDirectoryRoutes);
  app.use((req, res) => res.status(404).send('<h1>Not found</h1>'));
  return app;
}

/**
 * An approved, eligible supplier in a given category.
 * @param {string} id Supplier id.
 * @param {string} category Canonical category name.
 * @param {Object} overrides Extra fields.
 * @returns {Object} Supplier record.
 */
function supplier(id, category, overrides = {}) {
  return {
    id,
    name: `Supplier ${id}`,
    category,
    approved: true,
    ownerUserId: 'user-1',
    ...overrides,
  };
}

const user = { id: 'user-1' };

beforeEach(() => {
  mockDb.reset();
  mockDb.seed('users', [user]);
  mockDb.seed('packages', []);
});

describe('GET /categories/:categorySlug', () => {
  it('is reachable but noindex when below the supplier threshold', async () => {
    mockDb.seed('suppliers', [supplier('1', 'Building'), supplier('2', 'Building')]);
    const response = await request(buildApp()).get('/categories/building');
    expect(response.status).toBe(200);
    expect(response.headers['x-robots-tag']).toBe('noindex, follow');
    expect(response.text).toMatch(/content="noindex,follow"/);
  });

  it('gives the inventory once without promotional labels and keeps the category search', async () => {
    mockDb.seed('suppliers', [supplier('1', 'Handyman')]);
    const { text } = await request(buildApp()).get('/categories/handyman').expect(200);
    expect(text).toContain('Showing 1 business');
    expect(text).toContain('type="hidden" name="category" value="Handyman"');
    expect(text).toContain('href="/suppliers?category=Handyman"');
    expect(text).not.toMatch(/Free to browse|Browse by category|efl-summary/);
  });

  it('is indexable with a self-referencing canonical once there is real inventory', async () => {
    mockDb.seed('suppliers', [
      supplier('1', 'Building'),
      supplier('2', 'Building'),
      supplier('3', 'Building'),
    ]);
    const response = await request(buildApp()).get('/categories/building');
    expect(response.status).toBe(200);
    expect(response.headers['x-robots-tag']).toBe('index, follow, max-image-preview:large');
    expect(response.text).toContain(
      '<link rel="canonical" href="https://nowtrades.com/categories/building" />'
    );
    expect(response.text).toContain('<h1>Building</h1>');
    expect(response.text).toMatch(/<meta name="description" content="[^"]+" \/>/);
    expect(response.text).toContain('"@type":"CollectionPage"');
  });

  it.each(['/categories', '/categories/building'])(
    'keeps %s noindex when an isolated preview has adequate inventory',
    async url => {
      const previous = process.env.NOWTRADES_PRIVATE_DEMO;
      try {
        process.env.NOWTRADES_PRIVATE_DEMO = 'true';
        mockDb.seed(
          'suppliers',
          ['1', '2', '3'].map(id => supplier(id, 'Building'))
        );
        const response = await request(buildApp()).get(url).expect(200);
        expect(response.headers['x-robots-tag']).toBe('noindex, follow');
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.text).toContain('<meta name="robots" content="noindex,follow" />');
      } finally {
        if (previous === undefined) {
          delete process.env.NOWTRADES_PRIVATE_DEMO;
        } else {
          process.env.NOWTRADES_PRIVATE_DEMO = previous;
        }
      }
    }
  );

  it('never surfaces an unapproved or test-fixture supplier', async () => {
    mockDb.seed('suppliers', [
      supplier('1', 'Building'),
      supplier('2', 'Building', { approved: false }),
      supplier('3', 'Building', { name: 'test-no2-yy7lo4' }),
    ]);
    const response = await request(buildApp()).get('/categories/building');
    expect(response.headers['x-robots-tag']).toBe('noindex, follow');
    expect(response.text).not.toContain('Supplier 2');
    expect(response.text).not.toContain('test-no2-yy7lo4');
  });

  it.each([
    ['plumbing', 'Plumbing', 'What should I include in a plumbing enquiry?'],
    ['electrical', 'Electrical', 'How do I compare electrical quotes?'],
    ['roofing', 'Roofing', 'What affects the cost of roofing work?'],
    ['carpentry', 'Carpentry', 'What measurements does a carpenter need?'],
    ['decorating', 'Decorating', 'What should a decorating quote cover?'],
    ['landscaping', 'Landscaping', 'What should I ask a landscaper about access?'],
    ['tiling', 'Tiling', 'What should I include in a tiling enquiry?'],
    ['plastering', 'Plastering', 'How do I compare plastering estimates?'],
  ])(
    'publishes matching visible and machine-readable advice for %s',
    async (slug, category, question) => {
      mockDb.seed(
        'suppliers',
        ['1', '2', '3'].map(id => supplier(id, category))
      );
      const response = await request(buildApp()).get(`/categories/${slug}`);
      expect(response.status).toBe(200);
      expect(response.text).toContain(`<summary>${question}</summary>`);
      expect(response.text).toContain(`"name":"${question}"`);
      expect(response.text).not.toMatch(/wedding|event-flow\.co\.uk/i);
    }
  );

  it('makes the whole supplier card clickable, not just the name', async () => {
    // The avatar/arrow and meta text around the name aren't links themselves;
    // .efl-card__stretched-link (locations-public-refresh.css) extends the
    // one real link to cover the whole card.
    mockDb.seed('suppliers', [
      supplier('1', 'Building'),
      supplier('2', 'Building'),
      supplier('3', 'Building'),
    ]);
    const response = await request(buildApp()).get('/categories/building');
    expect(response.text).toMatch(
      /<a class="efl-card__stretched-link" href="\/supplier\/supplier-1--[a-f0-9]{16}"/
    );
  });

  it('redirects a non-canonical slug spelling to the canonical one', async () => {
    mockDb.seed('suppliers', []);
    const response = await request(buildApp()).get('/categories/Building');
    expect(response.status).toBe(301);
    expect(response.headers.location).toBe('/categories/building');
  });

  it('falls through to the 404 handler for an unrecognised category', async () => {
    mockDb.seed('suppliers', []);
    const response = await request(buildApp()).get('/categories/not-a-real-category');
    expect(response.status).toBe(404);
  });
});

describe('GET /categories', () => {
  it('keeps empty categories discoverable and offers a useful alternative', async () => {
    mockDb.seed('suppliers', []);
    const app = buildApp();
    const hub = await request(app).get('/categories').expect(200);
    expect(hub.text).toContain('href="/categories/handyman"');
    expect(hub.text).toContain('0 listings');
    const detail = await request(app).get('/categories/handyman').expect(200);
    expect(detail.text).toContain('No listings in this category yet.');
    expect(detail.text).toContain('<a href="/suppliers">Browse all trades</a>');
  });

  it('is noindex when no category currently has enough suppliers', async () => {
    mockDb.seed('suppliers', [supplier('1', 'Building')]);
    const response = await request(buildApp()).get('/categories');
    expect(response.status).toBe(200);
    expect(response.headers['x-robots-tag']).toBe('noindex, follow');
  });

  it('lists every populated category, most-covered first', async () => {
    mockDb.seed('suppliers', [
      supplier('1', 'Building'),
      supplier('2', 'Building'),
      supplier('3', 'Building'),
      supplier('4', 'Plumbing'),
    ]);
    const response = await request(buildApp()).get('/categories');
    expect(response.status).toBe(200);
    expect(response.headers['x-robots-tag']).toBe('index, follow, max-image-preview:large');
    expect(response.text).toContain('href="/categories/building"');
    expect(response.text).toContain('href="/categories/plumbing"');
    expect(response.text.indexOf('/categories/building')).toBeLessThan(
      response.text.indexOf('/categories/plumbing')
    );
  });

  it('makes the whole category tile clickable, not just the name', async () => {
    // The supplier-count meta line isn't a link itself; .efl-card__stretched-link
    // extends the one real link (the category name) to cover the whole tile.
    mockDb.seed('suppliers', [
      supplier('1', 'Building'),
      supplier('2', 'Building'),
      supplier('3', 'Building'),
    ]);
    const response = await request(buildApp()).get('/categories');
    expect(response.text).toContain(
      '<a class="efl-card__stretched-link" href="/categories/building">Building</a>'
    );
  });
});
