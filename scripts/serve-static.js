#!/usr/bin/env node

/**
 * Lightweight static server for E2E tests
 * Serves the /public directory with a stub /api/health endpoint
 *
 * NOTE: This server mirrors routing behavior from main server.js to ensure
 * E2E tests can verify canonical URL redirects. Express.static alone won't
 * provide 301 redirects - it would serve files directly without redirection.
 */

const express = require('express');
const fs = require('fs');
const { resolveInside } = require('../utils/safePath');
const path = require('path');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = process.env.PORT || 4173;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const {
  getFile,
  replacePlaceholders,
  setHtmlNoStoreHeaders,
  appendVaryHeader,
  buildHomepageV2Preview,
  buildHomepageV3Preview,
  addPreviewRobotsMeta,
} = require('../utils/template-renderer');
const { resolveCategoryName } = require('../services/categoryLookup.service');
const { noindexMiddleware } = require('../middleware/seo');
const configureCompression = require('../middleware/compression');

// This server has no database, so the legacy /category redirect below uses
// this fixed list instead of the real `categories` collection — it's the
// include legacy slugs solely to exercise old bookmarked redirect URLs.
const STATIC_CATEGORIES = [
  { slug: 'plumbing', name: 'Plumbing' },
  { slug: 'landscaping', name: 'Landscaping' },
  { slug: 'carpentry', name: 'Carpentry' },
  { slug: 'electrical', name: 'Electrical' },
  { slug: 'venues', name: 'Venues' },
  { slug: 'catering', name: 'Catering' },
  { slug: 'entertainment', name: 'Entertainment' },
  { slug: 'photography', name: 'Photography' },
];

async function sendRenderedHtml(req, res, fileName) {
  const requestPath = `/${fileName}`;
  const filePath = path.join(PUBLIC_DIR, fileName);
  const { content } = await getFile(filePath, requestPath, req);
  setHtmlNoStoreHeaders(res);
  res.setHeader('X-EventFlow-Template-Renderer', 'active-static');
  res.setHeader(
    'X-EventFlow-Public-Sanitizer',
    req.user ? 'skipped-authenticated' : 'anonymous-v2'
  );
  appendVaryHeader(res, 'Cookie');
  res.type('html').send(content);
}

/**
 * Homepage previews, mirroring templateMiddleware: the V2 navbar parity layer
 * is injected at serve time rather than living in the file, so serving
 * home-v2.html straight off disk produces a page the real server never sends.
 * Without this the preview paths fell through to the `*` handler and quietly
 * returned the V1 homepage, which would have made any V2 suite a no-op.
 */
async function sendHomepagePreview(req, res, version) {
  const fileName = version === 'v1' ? 'index.html' : `home-${version}.html`;
  const builder = version === 'v3' ? buildHomepageV3Preview : buildHomepageV2Preview;
  const filePath = path.join(PUBLIC_DIR, fileName);
  const { content } = await getFile(filePath, `/${fileName}`, req);
  setHtmlNoStoreHeaders(res);
  res.setHeader('X-EventFlow-Template-Renderer', 'active-static');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader(
    'X-EventFlow-Public-Sanitizer',
    req.user ? 'skipped-authenticated' : 'anonymous-v2'
  );
  appendVaryHeader(res, 'Cookie');
  res.type('html').send(addPreviewRobotsMeta(version === 'v1' ? content : builder(content)));
}

// Basic rate limiter — limits abusive hammering of the test server
// (server only listens on 127.0.0.1 so this is defence-in-depth)
const staticLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  // This server is loopback-only and browser suites run many workers in parallel.
  // Keep a defensive ceiling without allowing the test harness to throttle its
  // own assets, service worker and API fixtures into cascading HTTP 429 failures.
  max: 100000,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(staticLimiter);
require('../middleware/nowtradesRetiredSite')(app);

// Serve the same client as the production Socket.IO server rather than the
// HTML catch-all. This fixture does not simulate a working realtime transport.
app.get('/socket.io/socket.io.min.js', (req, res) => {
  const base = path.dirname(require.resolve('socket.io/package.json'));
  res.sendFile(path.join(base, 'client-dist', 'socket.io.min.js'));
});

// Compress responses the way production does (Brotli or gzip, via the same middleware). Without
// it this server sent every page and script uncompressed, so anything measured through it,
// Lighthouse above all, saw more than twice the bytes a visitor to the real site receives.
app.use(configureCompression());

// Disable caching for development/testing
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Add X-Robots-Tag: noindex, nofollow for private/authenticated pages and the
// developer demo pages. Uses the production middleware itself rather than a copy
// of its page list, so the two cannot drift apart.
app.use(noindexMiddleware());

// ---------- Protected page guard (static/E2E server) ----------
// Prevents sensitive pages from being served to unauthenticated requests.
// In the static test server, authentication is signalled by the test_auth cookie.
// This mirrors the server-side authRequired middleware in the production server and
// ensures that the HTML is never sent before auth is confirmed — eliminating the
// "flash before redirect" window that client-side-only guards cannot prevent.
const protectedStaticPaths = [
  '/notifications',
  '/messages',
  '/guests',
  '/my-marketplace-listings',
  '/settings',
  '/plan',
  '/timeline',
  '/budget',
  '/gallery',
  '/dashboard',
  '/dashboard/customer',
  '/dashboard/supplier',
  '/messenger',
  '/chat',
];

app.use((req, res, next) => {
  const requestPath = req.path.replace(/\.html$/, '');
  const isProtected = protectedStaticPaths.some(
    p => requestPath === p || requestPath.startsWith(`${p}/`)
  );
  if (!isProtected) {
    return next();
  }

  // Static JS assets under /messenger/js/ must be loadable on any page
  // regardless of auth state — mirrors the server.js SPA guard exemption.
  if (/^\/messenger\/js\/[^/]+\.js$/.test(req.path)) {
    return next();
  }

  const cookies = req.headers.cookie || '';
  const isAuthed = cookies.includes('test_auth=');
  if (!isAuthed) {
    return res.redirect(302, `/auth?redirect=${encodeURIComponent(req.originalUrl)}`);
  }
  return next();
});

// Static-only deployments cannot enable authenticated Exchange operations.
app.get('/api/exchange/v1/availability', (_req, res) =>
  res.status(404).set('Cache-Control', 'no-store').json({ available: false })
);
app.use('/api/exchange/v1', (_req, res) =>
  res.status(404).set('Cache-Control', 'no-store').json({ code: 'EXCHANGE_DISABLED' })
);
// Statically serving either private workspace would bypass the runtime gate.
app.use(
  require('../middleware/exchangePages').exchangePageBoundary({
    NODE_ENV: 'production',
    EXCHANGE_MODE: 'disabled',
  })
);

// Stub /api/health endpoint for Playwright health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', mode: 'static' });
});

// Stub supplier search API — returns mock suppliers so E2E tests can render cards
// and exercise the auth-gating logic (Save, Message, Add to plan).
app.get('/api/v2/search/suppliers', (req, res) => {
  const mockSuppliers = [
    {
      id: 'mock-sup-1',
      name: 'Example Garden Services',
      category: 'Landscaping',
      location: 'London, UK',
      description_short: 'Garden maintenance and landscaping across central London.',
      logo: '',
      approved: true,
      verified: true,
      rating: 4.8,
      averageRating: 4.8,
      reviewCount: 23,
      subscriptionTier: 'pro',
      ownerUserId: '',
      topPackages: [
        {
          id: 'mock-pkg-1',
          slug: 'garden-clearance',
          title: 'Garden Clearance',
          price: '£1,200 / event',
          description: 'Clear overgrown beds and remove green waste.',
          image: '',
        },
        {
          id: 'mock-pkg-2',
          slug: 'hedge-trimming',
          title: 'Hedge Trimming',
          price: '£850 / event',
          description: 'Trim hedges and remove cuttings.',
          image: '',
        },
      ],
    },
    {
      id: 'mock-sup-2',
      name: 'Example Joinery',
      category: 'Carpentry',
      location: 'Manchester, UK',
      description_short: 'Bespoke storage and fitted wardrobes.',
      logo: '',
      approved: true,
      subscriptionTier: 'pro_plus',
      ownerUserId: '',
      topPackages: [
        {
          id: 'mock-pkg-3',
          slug: 'fitted-wardrobe',
          title: 'Fitted Wardrobe',
          price: '£1,800',
          description: 'Measure and fit a built-in wardrobe.',
          image: '',
        },
      ],
    },
    {
      id: 'mock-sup-3',
      name: 'Example Plumbing',
      category: 'Plumbing',
      location: 'Birmingham, UK',
      description_short: 'Tap repairs and bathroom installations.',
      logo: '',
      approved: true,
      ownerUserId: '',
      topPackages: [],
    },
  ];

  res.json({
    data: {
      results: mockSuppliers,
      pagination: { total: mockSuppliers.length, page: 1, limit: 20, totalPages: 1 },
      appliedSort: 'relevance',
    },
  });
});

// Stub spotlight + featured package carousel endpoints.
// These MUST be registered before /api/packages/:slug or Express will treat
// "spotlight" / "featured" as slug parameters and return the package detail stub.
// Deliberately includes packages where pkg.image is the placeholder but gallery
// has real images, to exercise and visually verify the resolvePackageImage() fix
// (the client-side resolver in home-init.js falls back to gallery when image is placeholder).
const PLACEHOLDER_IMG = '/assets/images/placeholders/package-event.svg';
const mockCarouselPackages = [
  {
    id: 'mock-spot-1',
    slug: 'patio-installation',
    title: 'Patio Installation',
    supplier_name: 'Example Paving',
    description: 'Prepare the site and lay a new patio.',
    price_display: '£1,200',
    // image is placeholder — client-side resolver must fall back to gallery[0]
    image: PLACEHOLDER_IMG,
    gallery: [{ url: '/assets/nowtrades/landscaping.webp' }],
    featured: true,
  },
  {
    id: 'mock-spot-2',
    slug: 'fitted-wardrobe',
    title: 'Fitted Wardrobe',
    supplier_name: 'Example Joinery',
    description: 'Measure and fit a built-in wardrobe.',
    price_display: '£1,800',
    // image is a real path — resolver must use it directly
    image: '/assets/nowtrades/carpentry.webp',
    gallery: [],
    featured: false,
  },
  {
    id: 'mock-spot-3',
    slug: 'tap-repair',
    title: 'Tap Repair',
    supplier_name: 'Example Plumbing',
    description: 'Tap repairs and bathroom installations.',
    price_display: '£650',
    // both image and gallery are absent — resolver must return placeholder
    image: PLACEHOLDER_IMG,
    gallery: [],
    featured: false,
  },
  {
    id: 'mock-spot-4',
    slug: 'garden-clearance',
    title: 'Garden Clearance',
    supplier_name: 'Example Garden Services',
    description: 'Clear overgrown beds and remove green waste.',
    price_display: '£950',
    image: PLACEHOLDER_IMG,
    gallery: ['/assets/nowtrades/job-planning.webp'],
    featured: false,
  },
];

app.get('/api/packages/spotlight', (req, res) => {
  // Reuses the same fixture objects as /featured (so both endpoints still
  // exercise all three image-resolution cases the e2e spec at
  // e2e/homepage-carousel-image-resolution.spec.js checks for), but in a
  // different order. In production these two endpoints already draw from
  // different queries (featured=true vs an hour-seeded rotation over the
  // approved pool — see routes/suppliers.js) and rarely match; returning
  // the identical order here made the homepage's Featured and Spotlight
  // carousels look like duplicated content in this static/dev fixture.
  res.json({ items: [...mockCarouselPackages].reverse() });
});

app.get('/api/packages/featured', (req, res) => {
  res.json({ items: mockCarouselPackages });
});

// Stub package detail API — returns a mock package so E2E tests can render the detail page.
// Must be registered AFTER the specific /spotlight and /featured routes above.
app.get('/api/packages/:slug', (req, res) => {
  const { slug } = req.params;
  // Use real Pexels photos (images.pexels.com is explicitly allowed by the image sanitizer)
  const mockPackage = {
    package: {
      id: 'mock-pkg-detail-1',
      slug,
      title: 'Patio Installation',
      description:
        'Prepare the site and lay a new patio. ' +
        'Includes excavation, a compacted sub-base, ' +
        'paving slabs and jointing. ' +
        'Ask about drainage options.',
      price: 1200,
      price_display: '£1,200',
      location: 'Herefordshire, UK',
      featured: true,
      tags: ['patio', 'garden', 'paving'],
      eventTypes: ['installation', 'renovation'],
      gallery: [
        {
          url: '/assets/nowtrades/landscaping.webp',
          alt: 'Landscaping work',
        },
        {
          url: '/assets/nowtrades/job-planning.webp',
          alt: 'Planning the project',
        },
        {
          url: '/assets/nowtrades/tradesperson.webp',
          alt: 'Tradesperson',
        },
      ],
    },
    supplier: {
      id: 'mock-sup-1',
      name: 'Example Paving',
      blurb: 'Local paving team in Herefordshire',
      description_long:
        'Our team installs patios and paths. ' +
        'We can also repair existing paving and replace damaged slabs.',
      category: 'Landscaping',
      location: 'Herefordshire, UK',
      logo: '',
      verified: true,
      subscriptionTier: 'pro',
      ownerUserId: 'mock-owner-1',
    },
    categories: [{ slug: 'landscaping', name: 'Landscaping', icon: '🌱' }],
  };
  res.json(mockPackage);
});

// Stub supplier profile API — returns a rich mock supplier for the profile page
// Supports both /api/suppliers/:id and /api/v1/suppliers/:id endpoints
const MOCK_SUPPLIER_PROFILE = {
  id: 'sup_demo1',
  name: 'Example Gardens',
  tagline: 'Garden design and maintenance in the Cotswolds',
  category: 'Landscaping',
  location: 'Cotswolds',
  postcode: 'GL54 1AB',
  phone: '+44 1234 567890',
  website: 'https://gardens.example',
  rating: 4.8,
  reviewCount: 47,
  priceRange: 'From £2,500',
  price_display: 'From £2,500',
  bannerUrl: null,
  themeColor: '#0b8073',
  description_long:
    'Our team plans gardens, builds paths and installs driveways.',
  description_short: 'Landscaping in the Cotswolds.',
  amenities: ['Free Parking', 'Site visits', 'Design service'],
  highlights: [
    'Garden design',
    'Bespoke planting plans',
    'Local team',
    'Dedicated project coordinator',
  ],
  completedEvents: 142,
  avgResponseTime: 4,
  isFoundingSupplier: true,
  verified: true,
  approved: true,
  isPro: true,
  subscription: { tier: 'pro' },
  ownerUserId: 'user_123',
  maxGuests: 300,
  insurance: true,
  createdAt: '2023-06-15T10:00:00Z',
  verifications: { email: true, phone: true, business: true },
  photosGallery: [
    { url: '/assets/images/placeholder-banner.svg', approved: true },
    { url: '/assets/images/placeholder-banner.svg', approved: true },
  ],
  socialLinks: {
    instagram: 'https://instagram.com/examplegardens',
    facebook: 'https://facebook.com/examplegardens',
  },
  featuredServices: [
    'Patios',
    'Driveways',
    'Paths',
    'Hedges',
  ],
  badgeDetails: [
    {
      type: 'fast-responder',
      name: 'Fast Responder',
      icon: '⚡',
      description: 'Typically responds within 4 hours',
    },
    {
      type: 'top-rated',
      name: 'Top Rated',
      icon: '🌟',
      description: 'Consistently rated 4.5+ by clients',
    },
  ],
};

app.get('/api/suppliers/:id', (req, res) => {
  res.json(MOCK_SUPPLIER_PROFILE);
});

app.get('/api/suppliers/:id/packages', (req, res) => {
  res.json({
    items: [
      {
        id: 'pkg-1',
        slug: 'garden-design',
        title: 'Garden Design',
        price_display: '£4,500',
        description:
          'Site survey, planting plan and garden design.',
        image: '/assets/images/placeholder-banner.svg',
      },
      {
        id: 'pkg-2',
        slug: 'new-driveway',
        title: 'New Driveway',
        price_display: '£1,800',
        description:
          'Driveway design and installation.',
        image: '/assets/images/placeholder-banner.svg',
      },
      {
        id: 'pkg-3',
        slug: 'private-celebration',
        title: 'Private Celebration',
        price_display: '£2,200',
        description:
          'Birthdays, anniversaries and milestone events — fully tailored to your needs.',
        image: '/assets/images/placeholder-banner.svg',
      },
    ],
  });
});

app.get('/api/v1/suppliers/:id/packages', (req, res) => {
  res.json({
    items: [
      {
        id: 'pkg-1',
        slug: 'garden-design',
        title: 'Garden Design',
        price_display: '£4,500',
        description: 'Site survey, planting plan and garden design.',
        image: '/assets/images/placeholder-banner.svg',
      },
      {
        id: 'pkg-2',
        slug: 'new-driveway',
        title: 'New Driveway',
        price_display: '£1,800',
        description: 'Driveway design and installation.',
        image: '/assets/images/placeholder-banner.svg',
      },
    ],
  });
});

app.get('/api/v1/suppliers/:id', (req, res) => {
  res.json(MOCK_SUPPLIER_PROFILE);
});

app.get('/api/suppliers/:id/reviews', (req, res) => {
  res.json({
    reviews: [
      {
        id: 'rev-1',
        customerName: 'Sarah J.',
        rating: 5,
        comment:
          'Example review: patio installation.',
        createdAt: new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString(),
        verified: true,
      },
      {
        id: 'rev-2',
        customerName: 'Marcus T.',
        rating: 5,
        comment:
          'Example review: driveway installation.',
        createdAt: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString(),
        verified: true,
      },
      {
        id: 'rev-3',
        customerName: 'Emma W.',
        rating: 4,
        comment: 'Example review: planting plan.',
        createdAt: new Date(Date.now() - 60 * 24 * 3600 * 1000).toISOString(),
        verified: false,
      },
    ],
    pagination: { total: 47, page: 1, perPage: 10 },
    averageRating: 4.8,
    distribution: { 5: 38, 4: 6, 3: 2, 2: 1, 1: 0 },
  });
});

app.get('/api/reviews/supplier/:id/distribution', (req, res) => {
  res.json({
    distribution: { 5: 38, 4: 6, 3: 2, 2: 1, 1: 0 },
    averageRating: 4.8,
    totalReviews: 47,
  });
});

// Stub shortlist API endpoints (auth-gated in real server; return 401 here)
app.get('/api/shortlist', (req, res) => {
  res.status(401).json({ error: 'Unauthorized' });
});

// Stub auth check.
// Match the real /me route: 200 with user:null means logged out.
// Test override: if the request carries the cookie `test_auth=owner`, return the mock
// supplier owner so the "Your listing" disabled-button state can be exercised in E2E tests.
app.get(['/api/v1/auth/me', '/api/auth/me'], (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  res.set('Vary', 'Cookie');
  const cookies = req.headers.cookie || '';
  if (cookies.includes('test_auth=owner')) {
    return res.json({
      user: {
        id: 'mock-owner-1',
        name: 'Test Supplier Owner',
        email: 'owner@example.com',
        role: 'supplier',
      },
    });
  }
  return res.json({ user: null });
});

// A fresh marketplace has an empty listing collection. Mirror the real
// JSON response so the UI can render its empty state rather than HTML fallback.
app.get('/api/v1/marketplace/listings', (_req, res) => res.json({ listings: [] }));

// Stub public stats
app.get('/api/stats/public', (req, res) => {
  res.json({ suppliers: 500, packages: 1200, events: 3400 });
});

// A static preview has no authoritative billing or published-service records.
app.get('/api/v1/public/homepage-featured', (_req, res) =>
  res.set('Cache-Control', 'no-store').json({ items: [] })
);

// Stub for homepage stats section (used by home-init.js fetchPublicStats)
app.get('/api/v1/public/stats', (req, res) => {
  res.json({
    suppliersVerified: 500,
    packagesApproved: 1200,
    marketplaceListingsActive: 150,
    reviewsApproved: 500,
  });
});

// Stubs for admin debug / system-checks page (admin-debug.js)
app.get('/api/admin/system-checks', (req, res) => {
  res.json({ runs: [], count: 0 });
});

app.get('/api/admin/system-checks/catalog', (req, res) => {
  // Return a minimal representative catalog for static-mode E2E tests
  res.json({
    catalog: [
      {
        name: 'health-api',
        type: 'api',
        path: '/api/health',
        group: 'infrastructure',
        description: 'Health check endpoint',
      },
      { name: 'homepage', type: 'page', path: '/', group: 'public', description: 'Homepage' },
      {
        name: 'auth-page',
        type: 'page',
        path: '/auth',
        group: 'public',
        description: 'Login / register',
      },
    ],
    count: 3,
  });
});

app.post('/api/admin/system-checks/run', (req, res) => {
  res.status(409).json({ error: 'Not available in static mode' });
});

// Canonical URL redirects (matching server.js behavior)
// These redirects are needed because express.static serves files directly without redirection
app.get('/', (req, res, next) => {
  sendRenderedHtml(req, res, 'index.html').catch(next);
});

app.get('/index.html', (req, res) => {
  res.redirect(301, '/');
});

app.get(['/home-v1-preview', '/home-v1-preview.html'], (req, res, next) => {
  sendHomepagePreview(req, res, 'v1').catch(next);
});

['/home-v2', '/home-v2.html', '/home-v2-preview', '/home-v2-preview.html'].forEach(previewPath => {
  app.get(previewPath, (req, res, next) => {
    sendHomepagePreview(req, res, 'v2').catch(next);
  });
});

['/home-v3', '/home-v3.html', '/home-v3-preview', '/home-v3-preview.html'].forEach(previewPath => {
  app.get(previewPath, (req, res, next) => {
    sendHomepagePreview(req, res, 'v3').catch(next);
  });
});

app.get('/marketplace', (req, res, next) => {
  sendRenderedHtml(req, res, 'marketplace.html').catch(next);
});

app.get('/marketplace.html', (req, res) => {
  res.redirect(301, '/marketplace');
});

// /package — serve the real package detail page only when a meaningful identifier is
// present (id, packageId, or slug query param).  A bare /package with no context is
// a dead-end, so redirect crawlers/users to /suppliers instead.
app.get('/package', (req, res) => {
  const { id, packageId, slug } = req.query;
  if (id || packageId || slug) {
    return res.sendFile(path.join(PUBLIC_DIR, 'package.html'));
  }
  return res.redirect(301, '/suppliers');
});

app.get('/package.html', (req, res) => {
  const qs = req.originalUrl.split('?').slice(1).join('?');
  res.redirect(301, `/package${qs ? `?${qs}` : ''}`);
});

// Mirror the main Express app's clean package detail route for static/E2E mode.
app.get('/package/:slug', (req, res) => {
  if (!req.params.slug) {
    return res.redirect(301, '/suppliers');
  }
  return res.sendFile(path.join(PUBLIC_DIR, 'package.html'));
});

// Dead-end singular routes — permanently redirect to the canonical plural/listing page.
// Crawlers hitting /supplier or /category land here via old links; send them somewhere useful.
app.get('/supplier', (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(301, `/suppliers${qs}`);
});

app.get('/supplier.html', (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(301, `/suppliers${qs}`);
});

// Mirrors routes/static.js's legacy /category?slug= handler (SEO-004): the
// /suppliers directory page has only ever read a `category` query param
// (the canonical display name), never `slug`, so forwarding the query
// string unchanged silently drops the filter. Resolve it here too, against
// STATIC_CATEGORIES since this server has no database.
function redirectLegacyCategoryLink(req, res) {
  const rawValue = String(req.query.slug || req.query.category || '').trim();
  const canonicalCategory = rawValue ? resolveCategoryName(STATIC_CATEGORIES, rawValue) : '';

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(req.query || {})) {
    if (key === 'slug' || key === 'category' || typeof value !== 'string') {
      continue;
    }
    params.set(key, value);
  }
  if (canonicalCategory) {
    params.set('category', canonicalCategory);
  }

  const qs = params.toString();
  res.redirect(301, `/suppliers${qs ? `?${qs}` : ''}`);
}

app.get('/category', redirectLegacyCategoryLink);
app.get('/category.html', redirectLegacyCategoryLink);

app.get('/suppliers', (req, res, next) => {
  sendRenderedHtml(req, res, 'suppliers.html').catch(next);
});

app.get('/suppliers.html', (req, res) => {
  res.redirect(301, '/suppliers');
});

app.get('/messenger', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'messenger', 'index.html'));
});

app.get('/messenger/', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'messenger', 'index.html'));
});

app.get('/chat', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'chat', 'index.html'));
});

app.get('/chat/', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'chat', 'index.html'));
});

// Stub public calendar API and detail route for static visual/E2E runs.
// The production server mounts the real API; static mode needs representative data
// so the calendar page does not render as a false error state during screenshots.
function daysFromNow(days, hour, minute = 0) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  date.setUTCHours(hour, minute, 0, 0);
  return date.toISOString();
}

const mockPublicCalendarEvents = [
  {
    id: 'pce_static_fayre',
    slug: 'spring-trade-show-static',
    title: 'Spring Trade Show',
    description:
      'Meet local tradespeople and compare materials for your next project.',
    startDate: daysFromNow(14, 10),
    endDate: daysFromNow(14, 15),
    location: 'Example Gardens, Cotswolds',
    venueName: 'Example Gardens',
    townCity: 'Cotswolds',
    county: 'Gloucestershire',
    category: 'Carpentry',
    eventType: 'Trade Show',
    priceType: 'free',
    bookingRequired: true,
    organiserName: 'Example Trade Group',
    status: 'published',
    featuredImageUrl: '/assets/nowtrades/landscaping.webp',
    externalBookingUrl: 'https://example.com/spring-trade-show',
    createdByUserId: 'mock-supplier-user',
  },
  {
    id: 'pce_static_workshop',
    slug: 'budget-planning-workshop-static',
    title: 'Budget Planning Workshop',
    description:
      'Plan a home improvement budget and compare written quotes.',
    startDate: daysFromNow(32, 18, 30),
    endDate: daysFromNow(32, 20),
    location: 'Online event',
    category: 'Plumbing',
    eventType: 'Workshop',
    priceType: 'paid',
    ticketPrice: 15,
    bookingRequired: true,
    organiserName: 'JadeAssist Planning Team',
    status: 'published',
    isOnline: true,
    featuredImageUrl: '/assets/nowtrades/job-planning.webp',
    externalBookingUrl: 'https://example.com/budget-workshop',
    createdByUserId: 'mock-supplier-user-2',
  },
  {
    id: 'pce_static_tour',
    slug: 'summer-site-visit-static',
    title: 'Summer Site Visit',
    description:
      'See how the team prepared a listed building for renovation.',
    startDate: daysFromNow(60, 11),
    endDate: daysFromNow(60, 13),
    location: 'Riverside Hall, Manchester',
    venueName: 'Riverside Hall',
    townCity: 'Manchester',
    county: 'Greater Manchester',
    category: 'Landscaping',
    eventType: 'Site Visit',
    priceType: 'free',
    bookingRequired: false,
    organiserName: 'Riverside Hall Events',
    status: 'published',
    featuredImageUrl: '/assets/nowtrades/tradesperson.webp',
    createdByUserId: 'mock-supplier-user-3',
  },
];

function filterMockPublicCalendarEvents(query) {
  let events = [...mockPublicCalendarEvents];
  const includePast = String(query.includePast || '').toLowerCase() === 'true';
  if (!includePast) {
    events = events.filter(event => new Date(event.endDate || event.startDate) >= new Date());
  }
  if (query.category) {
    const category = String(query.category).trim().toLowerCase();
    events = events.filter(event => String(event.category || '').toLowerCase() === category);
  }
  if (query.eventType) {
    const eventType = String(query.eventType).toLowerCase();
    events = events.filter(event => String(event.eventType || '').toLowerCase() === eventType);
  }
  if (query.location) {
    const location = String(query.location).toLowerCase();
    events = events.filter(event =>
      String(event.location || '')
        .toLowerCase()
        .includes(location)
    );
  }
  if (query.q) {
    const searchTerm = String(query.q).toLowerCase();
    events = events.filter(event =>
      [event.title, event.description, event.organiserName, event.location]
        .join(' ')
        .toLowerCase()
        .includes(searchTerm)
    );
  }
  events.sort((a, b) => new Date(a.startDate) - new Date(b.startDate));
  return events;
}

app.get(['/api/public-calendar/events', '/api/v1/public-calendar/events'], (req, res) => {
  const events = filterMockPublicCalendarEvents(req.query);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  res.json({
    ok: true,
    events: events.slice(offset, offset + limit),
    total: events.length,
    limit,
    offset,
  });
});

app.get(
  ['/api/public-calendar/events/:id/ics', '/api/v1/public-calendar/events/:id/ics'],
  (req, res) => {
    const event = mockPublicCalendarEvents.find(
      e => e.id === req.params.id || e.slug === req.params.id
    );
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }
    return res
      .type('text/calendar')
      .send(
        `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${event.id}@nowtrades.com\r\nDTSTART:${event.startDate.replace(/[-:]/g, '').replace('.000Z', 'Z')}\r\nSUMMARY:${event.title}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`
      );
  }
);

app.get(['/api/public-calendar/events/:id', '/api/v1/public-calendar/events/:id'], (req, res) => {
  const event = mockPublicCalendarEvents.find(
    e => e.id === req.params.id || e.slug === req.params.id
  );
  if (!event) {
    return res.status(404).json({ error: 'Event not found' });
  }
  return res.json({ ok: true, event: { ...event, savedByMe: false } });
});

app.post(
  ['/api/public-calendar/events/:id/report', '/api/v1/public-calendar/events/:id/report'],
  (req, res) => {
    res
      .status(201)
      .json({ ok: true, report: { id: 'pcer_static', eventId: req.params.id, status: 'open' } });
  }
);

app.get('/events/:slug', (req, res, next) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(req.params.slug)) {
    return next();
  }
  return res.sendFile(path.join(PUBLIC_DIR, 'event-detail.html'));
});

// Canonical routes for other pages (matching server.js behavior)
// Note: /supplier, /category, and /package are all handled by explicit route handlers
// above (including redirects and conditional package-detail serving).  Do not add
// them back here.
// The bare detail shell has no slug. Match the canonical server redirect.
app.get(['/event-detail', '/event-detail.html'], (_req, res) => res.redirect(301, '/public-calendar'));

const canonicalPages = [
  'data-rights',
  'reset-password',
  'forgot-password',
  'start',
  'guides',
  'pricing',
  'exchange-info',
  'faq',
  'for-suppliers',
  'auth',
  'about',
  'contact',
  'legal',
  'credits',
  'checkout',
  'privacy',
  'terms',
  'payment-success',
  'payment-cancel',
  'compare',
  'my-marketplace-listings',
  'budget',
  'plan',
  'settings',
  'timeline',
  'notifications',
  'guests',
  'messages',
  'public-calendar',
];

canonicalPages.forEach(page => {
  // Serve the page at canonical URL
  app.get(`/${page}`, (req, res, next) => {
    sendRenderedHtml(req, res, `${page}.html`).catch(next);
  });
  // Redirect .html to canonical, preserving any query string
  app.get(`/${page}.html`, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(301, `/${page}${qs}`);
  });
});

// Deprecated admin pages — redirect to canonical replacements (matches server.js).
// These routes are registered BEFORE the adminPages serve loop so they take
// precedence even though the HTML files still exist on disk.
['/admin-pexels', '/admin-pexels.html'].forEach(deprecated => {
  app.get(deprecated, staticLimiter, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(302, `/admin-media${qs}`);
  });
});

['/admin-campaigns', '/admin-campaigns.html'].forEach(deprecated => {
  app.get(deprecated, staticLimiter, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    // The campaign builder is now the Campaigns tab of the Email Centre.
    const base = qs ? `${qs}&tab=campaigns` : '?tab=campaigns';
    res.redirect(302, `/admin-emails${base}`);
  });
});

['/admin-email-previews', '/admin-email-previews.html', '/admin/email-previews'].forEach(
  deprecated => {
    app.get(deprecated, staticLimiter, (req, res) => {
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      // Template previews are now the Templates tab of the Email Centre.
      const base = qs ? `${qs}&tab=templates` : '?tab=templates';
      res.redirect(302, `/admin-emails${base}`);
    });
  }
);

['/admin-external-contacts', '/admin-external-contacts.html'].forEach(deprecated => {
  app.get(deprecated, staticLimiter, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const base = qs ? `${qs}&tab=external` : '?tab=external';
    res.redirect(302, `/admin-tickets${base}`);
  });
});

[
  ['/admin-cashout-requests', 'cashouts'],
  ['/admin-partner-campaign-report', 'report'],
].forEach(([route, tab]) => {
  [route, `${route}.html`].forEach(deprecated => {
    app.get(deprecated, staticLimiter, (req, res) => {
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      const base = qs ? `${qs}&tab=${tab}` : `?tab=${tab}`;
      res.redirect(302, `/admin-partners${base}`);
    });
  });
});

[
  ['/admin-reviews', 'reviews'],
  ['/admin-photos', 'photos'],
  ['/admin-reports', 'reports'],
].forEach(([route, tab]) => {
  [route, `${route}.html`].forEach(deprecated => {
    app.get(deprecated, staticLimiter, (req, res) => {
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      const base = qs ? `${qs}&tab=${tab}` : `?tab=${tab}`;
      res.redirect(302, `/admin-moderation${base}`);
    });
  });
});

['/admin-payments', '/admin-payments.html'].forEach(deprecated => {
  app.get(deprecated, staticLimiter, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const base = qs ? `${qs}&tab=payments` : '?tab=payments';
    res.redirect(302, `/admin-analytics${base}`);
  });
});

['/admin-content-dates', '/admin-content-dates.html'].forEach(deprecated => {
  app.get(deprecated, staticLimiter, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const base = qs ? `${qs}&tab=legalDates` : '?tab=legalDates';
    res.redirect(302, `/admin-content${base}`);
  });
});

// Admin pages — serve clean URLs (matching server.js canonical redirect behavior)
// Both /<page> and /<page>.html serve the same file so static-mode E2E tests
// can navigate via clean URLs (matching production redirects) or via .html paths.
const adminPages = [
  'admin',
  'admin-analytics',
  'admin-audit',
  'admin-community',
  'admin-content',
  'admin-exports',
  'admin-emails',
  'admin-homepage',
  'admin-locations',
  'admin-marketplace',
  'admin-messenger',
  'admin-messenger-view',
  'admin-packages',
  'admin-media',
  'admin-moderation',
  'admin-search',
  'admin-seo',
  'admin-public-calendar',
  'admin-settings',
  'admin-supplier-detail',
  'admin-suppliers',
  'admin-tickets',
  'admin-user-detail',
  'admin-users',
  'admin-debug',
  'admin-partners',
];

adminPages.forEach(page => {
  // Serve admin page at clean URL (rate limiter applied globally via app.use above)
  app.get(`/${page}`, staticLimiter, (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, `${page}.html`));
  });
  // In static-mode we keep .html paths working too (no redirect) so that
  // existing E2E tests that navigate to /<page>.html are not broken.
});

const {
  RENAMED_ARTICLE_PATH,
  redirectRenamedArticle,
} = require('../middleware/renamedArticleSlugs');
// Renamed guides: the old addresses redirect permanently (mirrors server.js).
app.get(RENAMED_ARTICLE_PATH, require('../middleware/nowtradesArchivedArticles').archiveLegacyArticle);
app.get(RENAMED_ARTICLE_PATH, redirectRenamedArticle);

// Article pages — serve clean URLs and redirect .html to canonical
app.get('/articles/:slug', (req, res, next) => {
  const slug = req.params.slug;
  // Validate slug: only lowercase alphanumerics and hyphens — prevents path traversal
  if (!/^[a-z0-9-]+$/i.test(slug)) {
    next();
    return;
  }
  const articleFile = resolveInside(path.join(PUBLIC_DIR, 'articles'), `${slug}.html`);
  if (!articleFile) {
    next();
    return;
  }
  res.sendFile(articleFile, err => {
    if (err) {
      next();
    }
  });
});
app.get('/articles/:slug.html', (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(301, `/articles/${req.params.slug}${qs}`);
});

// EventFlow Community pages. The real server renders these with live content
// and metadata (see routes/community-pages.js). This static stand-in serves the
// same shells with the placeholders replaced by static equivalents so the
// browser suite can exercise navigation, layout and accessibility without a
// database.
const communityPages = [
  { route: '/community', file: 'community.html', title: 'NowTrades Community' },
  {
    route: '/community/discussions',
    file: 'community-discussions.html',
    title: 'All discussions — NowTrades Community',
  },
  {
    route: '/community/new',
    file: 'community-new.html',
    title: 'Start a discussion — NowTrades Community',
    noindex: true,
  },
  {
    route: '/community/search',
    file: 'community-search.html',
    title: 'Search — NowTrades Community',
    noindex: true,
  },
  {
    route: '/community/saved',
    file: 'community-saved.html',
    title: 'Saved discussions — NowTrades Community',
    noindex: true,
  },
  {
    route: '/community/following',
    file: 'community-following.html',
    title: 'Following — NowTrades Community',
    noindex: true,
  },
  {
    route: '/community/guidelines',
    file: 'community-guidelines.html',
    title: 'Community guidelines — NowTrades',
    staticContent: true,
  },
  {
    route: '/community/help',
    file: 'community-help.html',
    title: 'Community help and appeals — NowTrades',
    staticContent: true,
  },
];

const communityPatternPages = [
  { pattern: '/community/category/:slug', file: 'community-category.html', title: 'Category' },
  {
    pattern: '/community/discussion/:stableId/:slug?',
    file: 'community-discussion.html',
    title: 'Discussion',
  },
  { pattern: '/community/member/:handle', file: 'community-member.html', title: 'Member' },
];

/**
 * Serve a community shell with its placeholders filled in.
 * @param {Object} res Express response.
 * @param {Object} page Page definition.
 * @returns {void} Nothing.
 */
function escapeCommunityHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendCommunityShell(res, page) {
  const html = replacePlaceholders(fs.readFileSync(path.join(PUBLIC_DIR, page.file), 'utf8'));
  // The route can come from the request path, so everything interpolated here
  // is escaped — this mirrors routes/community-pages.js, which does the same.
  const title = escapeCommunityHtml(page.title);
  const canonical = escapeCommunityHtml(`https://nowtrades.com${page.route || '/community'}`);
  const head = [
    `<title>${title} | NowTrades</title>`,
    '<meta name="description" content="Ask questions, share experiences and get practical advice from homeowners and tradespeople on NowTrades." />',
    `<link rel="canonical" href="${canonical}" />`,
    `<meta property="og:title" content="${title}" />`,
    page.noindex ? '<meta name="robots" content="noindex,follow" />' : '',
  ]
    .filter(Boolean)
    .join('\n    ');

  // Some shells carry their own <h1> in the page markup — the community
  // homepage does, in its hero. Injecting another one here would give the page
  // two competing top-level headings, so the fallback heading steps down to an
  // <h2> in that case. routes/community-pages.js makes the same choice for the
  // real server-rendered fallback.
  const level = /<h1[\s>]/i.test(html) ? 'h2' : 'h1';

  res
    .type('html')
    .send(
      html
        .replace('<!--COMMUNITY_HEAD-->', head)
        .replace('<!--COMMUNITY_CONTENT-->', page.staticContent ? '' : `<${level}>${title}</${level}>`)
    );
}

communityPages.forEach(page => {
  app.get(page.route, staticLimiter, (req, res) => sendCommunityShell(res, page));
  app.get(`${page.route}.html`, staticLimiter, (req, res) => res.redirect(301, page.route));
});

communityPatternPages.forEach(page => {
  app.get(page.pattern, staticLimiter, (req, res) => {
    const safeRoute = /^[a-zA-Z0-9/_-]{1,200}$/.test(req.path) ? req.path : '/community';
    sendCommunityShell(res, { ...page, route: safeRoute });
  });
});

// These files only work after the keyed route inserts record metadata.
app.get(
  ['/community-category', '/community-discussion', '/community-member'].flatMap(routePath => [
    routePath,
    `${routePath}.html`,
  ]),
  (_req, res) => res.redirect(301, '/community')
);

['/forum', '/forums', '/forum.html', '/forums.html'].forEach(legacy => {
  app.get(legacy, staticLimiter, (req, res) => res.redirect(301, '/community'));
});

// Serve static files from public directory
app.use(express.static(PUBLIC_DIR));

// Fallback to index.html for client-side routing
app.get('*', staticLimiter, (req, res, next) => {
  // Test clients must distinguish an HTML fallback from an actual destination.
  res.setHeader('X-NowTrades-Fixture-Fallback', 'index');
  sendRenderedHtml(req, res, 'index.html').catch(next);
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Static server running at http://127.0.0.1:${PORT}`);
  console.log(`Serving directory: ${PUBLIC_DIR}`);
});
