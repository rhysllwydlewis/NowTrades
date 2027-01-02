'use strict';

const express = require('express');
const request = require('supertest');
const createPublicListingSeoRouter = require('../../routes/public-listing-seo');
const {
  buildPublicEventSlug,
  buildPublicPackageSlug,
} = require('../../services/publicListingSeo.service');

const supplier = {
  id: 'supplier-1',
  ownerUserId: 'user-1',
  approved: true,
  name: 'Cwm Valley Events',
  category: 'Photography',
  location: 'Cardiff',
  description_short: 'Natural, documentary-style wedding photography across South Wales.',
};
const pkg = {
  id: 'pkg-1',
  supplierId: supplier.id,
  approved: true,
  title: 'Full Day Wedding Photography',
  slug: 'full-day-wedding-photography-pkg001',
  description: 'Natural wedding photography across South Wales.',
  price: '£1,250',
  image: '/uploads/package.jpg',
  updatedAt: '2026-07-19T12:00:00.000Z',
};
const futureEvent = {
  id: 'pce_12345678',
  slug: 'cardiff-wedding-fair-12345678',
  title: 'Cardiff Wedding Fair',
  description: 'Meet local wedding suppliers in Cardiff.',
  status: 'published',
  startDate: '2030-06-15T10:00:00.000Z',
  endDate: '2030-06-15T16:00:00.000Z',
  venueName: 'Cardiff City Hall',
  townCity: 'Cardiff',
  postcode: 'CF10 3ND',
  organiserName: supplier.name,
  priceType: 'free',
  featuredImageUrl: '/uploads/wedding-fair.jpg',
};

function createApp(overrides = {}, options = {}) {
  const data = {
    packages: [pkg],
    suppliers: [supplier],
    users: [{ id: 'user-1', role: 'supplier' }],
    public_calendar_events: [futureEvent],
    ...overrides,
  };
  const dbUnified = {
    read: jest.fn(async collection => structuredClone(data[collection] || [])),
    findOne: jest.fn(
      async (collection, filter) =>
        (data[collection] || []).find(row => row.id === filter.id) || null
    ),
  };
  const logger = { error: jest.fn() };
  const app = express();
  app.use(
    createPublicListingSeoRouter({
      dbUnified,
      logger,
      baseUrl: 'https://nowtrades.com',
      ...options,
    })
  );
  app.use((_req, res) => res.status(404).send('Not found'));
  return { app, dbUnified, logger };
}

describe('public package and event SEO routes', () => {
  test('an exact ID created after a slug lookup is warm still takes priority', async () => {
    const records = [pkg];
    const { app } = createApp({ packages: records }, { cacheTtlMs: 60000 });
    await request(app).get(`/package/${pkg.slug}`).expect(200);
    records.push({ ...pkg, id: pkg.slug, slug: 'private-canonical', approved: false });
    await request(app).get(`/package/${pkg.slug}`).expect(404);
    await request(app).get(`/package?slug=${pkg.slug}`).expect(404);
  });

  test('a hidden same-slug candidate does not mask a public service on either URL', async () => {
    const hidden = { ...pkg, id: 'hidden-id', supplierId: 'hidden-trade', title: 'Hidden title' };
    const { app } = createApp({
      packages: [hidden, pkg],
      suppliers: [{ ...supplier, id: hidden.supplierId, approved: false }, supplier],
    });
    const legacy = await request(app).get(`/package?slug=${pkg.slug}`).expect(301);
    const canonical = await request(app).get(legacy.headers.location).expect(200);
    expect(canonical.text).toContain(pkg.title);
    expect(canonical.text).not.toContain(hidden.title);
  });

  test.each([{ approved: false }, { demoOnly: true }])(
    'an unavailable exact ID cannot be shadowed by a public alias (%j)',
    async hiddenFlags => {
      const hidden = { ...pkg, id: pkg.slug, slug: 'old-slug', ...hiddenFlags };
      const { app } = createApp({ packages: [pkg, hidden] });
      await request(app).get(`/package?slug=${pkg.slug}`).expect(404);
      await request(app).get(`/package/${pkg.slug}`).expect(404);
    }
  );

  test('redirects legacy package query URLs to the clean canonical path', async () => {
    const { app } = createApp();
    const response = await request(app)
      .get('/package.html?id=pkg-1&utm_source=google&preview=false&junk=value')
      .expect(301);

    expect(response.headers.location).toBe(
      `/package/${buildPublicPackageSlug(pkg)}?utm_source=google`
    );
  });

  test('serves package metadata and Service JSON-LD without changing the page body', async () => {
    const { app } = createApp();
    const slug = buildPublicPackageSlug(pkg);
    const response = await request(app).get(`/package/${slug}`).expect(200);

    expect(response.headers['x-robots-tag']).toBe('index, follow, max-image-preview:large');
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.text).toContain(
      `<link rel="canonical" href="https://nowtrades.com/package/${slug}">`
    );
    expect(response.text).toContain('<meta name="ef-public-package-id" content="pkg-1">');
    expect(response.text).toContain('id="package-structured-data"');
    expect(response.text).toContain('id="package-content"');

    const jsonLd = JSON.parse(
      response.text.match(
        /<script type="application\/ld\+json" id="package-structured-data">([\s\S]*?)<\/script>/
      )[1]
    );
    expect(jsonLd['@type']).toBe('Service');
    expect(jsonLd.offers.price).toBe(1250);
  });

  test('canonicalizes package aliases and strips non-campaign query values', async () => {
    const { app } = createApp();
    const response = await request(app)
      .get('/package/pkg-1?utm_campaign=summer&debugImages=1')
      .expect(301);
    expect(response.headers.location).toBe(
      `/package/${buildPublicPackageSlug(pkg)}?utm_campaign=summer`
    );
  });

  test('does not index unapproved or orphaned package pages', async () => {
    const { app } = createApp({ packages: [{ ...pkg, approved: false }] });
    const response = await request(app).get(`/package/${pkg.slug}`).expect(404);
    expect(response.headers['x-robots-tag']).toBe('noindex, nofollow');
    // Serves the real package page shell (with its existing "Package not
    // found" panel and navigation) rather than a bare, unstyled body.
    expect(response.text).toContain('id="package-error"');
    expect(response.text).toContain('Service not found');
    expect(response.text).not.toContain('id="package-structured-data"');
  });

  test('never bootstraps package-init.js on a not-found package response', async () => {
    // package-init.js fetches /api/packages/:slug independently of this
    // router's eligibility check, and that endpoint does not enforce the
    // same paused/suspended/deleted lifecycle rules — so if this script ran,
    // a moderated-but-still-"approved" package could be fetched and rendered
    // by the client despite this response's 404 status.
    const { app } = createApp({ packages: [{ ...pkg, approved: false }] });
    const response = await request(app).get(`/package/${pkg.slug}`).expect(404);
    expect(response.text).not.toMatch(/<script[^>]*src="\/assets\/js\/pages\/package-init\.js/);
  });

  test('renders the not-found package shell for a package whose supplier is not public', async () => {
    const { app } = createApp({ packages: [{ ...pkg, supplierId: 'missing-supplier' }] });
    const response = await request(app).get(`/package/${pkg.slug}`).expect(404);
    expect(response.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(response.text).toContain('id="package-error"');
  });

  test('renders the not-found package shell for the legacy query lookup', async () => {
    const { app } = createApp();
    const response = await request(app).get('/package?slug=does-not-exist').expect(404);
    expect(response.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(response.text).toContain('id="package-error"');
    expect(response.text).not.toContain('id="package-structured-data"');
  });

  test('serves qualifying public events with server-rendered Event JSON-LD', async () => {
    const { app } = createApp();
    const slug = buildPublicEventSlug(futureEvent);
    const response = await request(app).get(`/events/${slug}`).expect(200);

    expect(response.headers['x-robots-tag']).toContain('index');
    expect(response.text).toContain(
      `<link rel="canonical" href="https://nowtrades.com/events/${slug}">`
    );
    expect(response.text).toContain('<meta name="ef-public-event-id" content="pce_12345678">');
    expect(response.text).toContain('id="event-structured-data"');
    expect(response.text).toContain('id="event-panel"');

    const jsonLd = JSON.parse(
      response.text.match(
        /<script type="application\/ld\+json" id="event-structured-data">([\s\S]*?)<\/script>/
      )[1]
    );
    expect(jsonLd['@type']).toBe('Event');
    expect(jsonLd.startDate).toBe(futureEvent.startDate);
  });

  test('keeps old public events available but removes them from indexing', async () => {
    const pastEvent = {
      ...futureEvent,
      id: 'pce_past1234',
      slug: 'past-event-past1234',
      startDate: '2020-06-15T10:00:00.000Z',
      endDate: '2020-06-15T16:00:00.000Z',
    };
    const { app } = createApp({ public_calendar_events: [pastEvent] });
    const response = await request(app).get(`/events/${pastEvent.slug}`).expect(200);

    expect(response.headers['x-robots-tag']).toBe('noindex, follow');
    expect(response.text).toContain('<meta name="robots" content="noindex,follow">');
    expect(response.text).not.toContain('id="event-structured-data"');
  });

  test('does not expose draft or private events', async () => {
    const { app } = createApp({
      public_calendar_events: [{ ...futureEvent, status: 'draft', isPrivate: true }],
    });
    const response = await request(app).get(`/events/${futureEvent.slug}`).expect(404);
    expect(response.headers['x-robots-tag']).toBe('noindex, nofollow');
    // Serves the real event page shell (statically) rather than a bare body.
    expect(response.text).toContain('id="event-panel"');
    expect(response.text).toContain('Event not found');
    expect(response.text).not.toContain('id="event-structured-data"');
  });

  test('never bootstraps event-detail-init.js on a not-found event response', async () => {
    // event-detail-init.js fetches /api/v1/public-calendar/events/:slug,
    // whose canSeeEvent() returns true for any published/cancelled event
    // regardless of isPrivate/visibility — the opposite of this router's own
    // eligibility check. If this script ran, a published-but-private event
    // could be fetched and fully rendered despite this response's 404 status.
    const { app } = createApp({
      public_calendar_events: [{ ...futureEvent, isPrivate: true }],
    });
    const response = await request(app).get(`/events/${futureEvent.slug}`).expect(404);
    expect(response.text).not.toMatch(
      /<script[^>]*src="\/assets\/js\/pages\/event-detail-init\.js/
    );
  });

  test('does not apply the shared API request bucket to indexable HTML pages', async () => {
    const { app, dbUnified } = createApp();
    const packageSlug = buildPublicPackageSlug(pkg);
    const eventSlug = buildPublicEventSlug(futureEvent);

    // Keep a single disposable listener for the 210 real requests; opening and
    // closing a new socket server for every route made this test CPU-sensitive.
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
    try {
      const client = request.agent(server);
      for (let index = 0; index < 105; index += 1) {
        await client.get(`/package/${packageSlug}`).expect(200);
        await client.get(`/events/${eventSlug}`).expect(200);
      }
      expect(dbUnified.read).toHaveBeenCalledTimes(2);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }, 60000);
});

test('a renamed service title cannot shadow another permanent canonical service URL', async () => {
  const first = {
    ...pkg,
    id: 'fixture-a',
    slug: 'boiler-service-fixture-a',
    title: 'Boiler service fixture b',
  };
  const second = {
    ...pkg,
    id: 'fixture-b',
    slug: 'boiler-service-fixture-b',
    title: 'Boiler service',
  };
  const { app, dbUnified } = createApp({ packages: [first, second] });
  const legacy = await request(app).get(`/package?slug=${second.slug}`).expect(301);
  expect(legacy.headers.location).toBe(`/package/${second.slug}`);
  const live = await request(app).get(`/package/${second.slug}`).expect(200);
  expect(live.text).not.toContain(first.title);
  const historic = await request(app).get(`/package/${first.slug}`).expect(200);
  expect(historic.text).toContain(first.title);

  // The separately fetched service detail must resolve to the same public record.
  const suppliersRouter = require('../../routes/suppliers');
  suppliersRouter.initializeDependencies({
    dbUnified,
    authRequired: (_req, _res, next) => next(),
    roleRequired: () => (_req, _res, next) => next(),
    supplierAnalytics: {},
    getUserFromCookie: () => null,
    supplierIsProActive: jest.fn().mockResolvedValue(false),
    logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
  });
  const api = express().use('/api', suppliersRouter);
  for (const service of [first, second]) {
    const response = await request(api).get(`/api/packages/${service.slug}`).expect(200);
    expect(response.body.package.id).toBe(service.id);
    expect(response.body.package.title).toBe(service.title);
  }
});
