/* EventFlow v18.1.0 — Refactored server.js (modular architecture)
 *
 * ARCHITECTURE OVERVIEW:
 * This file is the main entry point for the EventFlow application.
 * All route handlers have been extracted to the routes/ directory for better maintainability.
 *
 * KEY FEATURES:
 * - Authentication: JWT cookie-based auth with role-based access control
 * - Database: MongoDB-first with local storage fallback (via dbUnified)
 * - Security: CSRF protection, rate limiting, input sanitization, Helmet.js
 * - Real-time: WebSocket support for notifications and messaging
 * - Payments: Stripe integration for subscriptions
 * - AI: OpenAI integration for event planning assistance (optional)
 * - Email: Postmark for transactional emails, dev mode writes metadata (not bodies) to /outbox
 *
 * STRUCTURE:
 * 1. Dependencies & Configuration
 * 2. Middleware Setup (security, logging, parsing, sessions)
 * 3. Database Connection
 * 4. Route Mounting (all routes are in routes/ modules)
 * 5. Error Handling
 * 6. Server Startup
 *
 * ROUTE MODULES (routes/):
 * - auth.js: Registration, login, logout, password reset
 * - admin.js: Admin operations (exports, metrics, settings)
 * - admin-user-management.js: User management (CRUD, roles, impersonation)
 * - admin-config.js: Badge and category management
 * - packages.js: Package CRUD operations
 * - suppliers.js: Supplier management
 * - messenger-v4.js: Messaging operations (canonical v4 API)
 * - notifications.js: User notifications
 * - ai.js: AI-powered event planning
 * - reviews.js: Review and rating system
 * - media.js: Photo upload and management
 * - discovery.js: Trending and recommendations
 * - search.js: Search functionality
 * - and more... (see routes/index.js for complete list)
 *
 * DEVELOPMENT:
 * - Run with: npm run dev
 * - Test with: npm test
 * - Lint with: npm run lint
 */

'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const cookieParser = require('cookie-parser');

const APP_VERSION = 'v18.1.0';

require('dotenv').config();

// Configuration modules
const logger = require('./utils/logger');
const { logSafe } = require('./utils/logSafe');
const { createTrustProxy } = require('./utils/trustProxy');
const databaseConfig = require('./config/database');
const emailConfig = require('./config/email');
const stripeConfig = require('./config/stripe');
const storageConfig = require('./config/storage');
const { addDatabaseIndexes } = require('./utils/database');

// Middleware modules
const security = require('./middleware/security');
// Error handlers will be used at the end of the middleware chain
// eslint-disable-next-line no-unused-vars
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const {
  authRequired,
  roleRequired,
  requireVerifiedUser,
  requireApprovedSupplier,
  getUserFromCookie,
  userExtractionMiddleware,
} = require('./middleware/auth');
const { getAccountRestriction } = require('./utils/accountRestriction');
const { featureRequired } = require('./middleware/features');
const { apiCacheControlMiddleware, staticCachingMiddleware } = require('./middleware/cache');
const { emailAssetsCrossOrigin } = require('./middleware/emailAssets');
const { noindexMiddleware } = require('./middleware/seo');
const { adminPageProtectionMiddleware } = require('./middleware/adminPages');
const { apiLimiter, apiDocsLimiter } = require('./middleware/rateLimits');
const { legacyApiDeprecation } = require('./middleware/legacyApiDeprecation');

// Utility modules
const helpers = require('./utils/helpers');

// Data access layer - MongoDB-first with local storage fallback
const dbUnified = databaseConfig.dbUnified;
const mongoDb = databaseConfig.mongoDb;
const store = require('./store');
const { uid, DATA_DIR } = store;

// Postmark email utility (for backward compatibility)
const postmark = require('./utils/postmark');

// Photo upload utilities
const photoUpload = storageConfig.photoUpload;
const uploadValidation = require('./utils/uploadValidation');

// Reviews and ratings system
const reviewsSystem = require('./reviews');

// Search and discovery system
const searchSystem = require('./search');

// Lead scoring utilities
const { calculateLeadScore } = require('./utils/leadScoring');

// Geocoding utilities
const geocoding = require('./utils/geocoding');

// Railway PR previews: never use live Stripe keys or send real email (no-op everywhere else)
require('./utils/previewSafety').logPreviewSafetyOnce();

// Initialize Stripe
const STRIPE_ENABLED = stripeConfig.initializeStripe();

// Initialize OpenAI (optional)
let openaiClient = null;
let AI_ENABLED = false;
try {
  const apiKey = process.env.OPENAI_API_KEY;
  if (apiKey && apiKey.trim() !== '') {
    // eslint-disable-next-line global-require, node/no-missing-require
    const OpenAI = require('openai');
    openaiClient = new OpenAI({ apiKey });
    AI_ENABLED = true;
    logger.info('✅ OpenAI service configured');
  } else {
    logger.info('ℹ️  OpenAI not configured (optional) - AI features will be disabled');
  }
} catch (err) {
  logger.warn('⚠️  OpenAI configuration failed - AI features will be disabled', {
    error: err.message,
  });
  logger.info('   To enable AI features, install openai package and set OPENAI_API_KEY');
}

// ALTCHA proof-of-work challenge verification
const { verifySolution } = require('altcha-lib');

/**
 * Verify ALTCHA proof-of-work solution
 * @param {string} payload - Base64-encoded ALTCHA payload from the widget
 * @returns {Promise<{success: boolean, error?: string, warning?: string}>}
 */
async function verifyAltcha(payload) {
  if (!payload) {
    return { success: false, error: 'No ALTCHA payload provided' };
  }

  if (!process.env.ALTCHA_HMAC_KEY) {
    if (process.env.NODE_ENV === 'production') {
      return { success: false, error: 'CAPTCHA verification not configured' };
    }
    logger.warn('ALTCHA verification skipped - ALTCHA_HMAC_KEY not configured (development only)');
    return { success: true, warning: 'Captcha verification disabled in development' };
  }

  try {
    const ok = await verifySolution(payload, process.env.ALTCHA_HMAC_KEY);
    if (ok) {
      return { success: true };
    } else {
      return { success: false, error: 'ALTCHA verification failed' };
    }
  } catch (error) {
    logger.error('Error verifying ALTCHA payload:', error);
    return { success: false, error: 'Captcha verification error' };
  }
}

// CSRF protection middleware
// getToken is used by routes/system.js for csrf-token endpoint
const { csrfProtection, getToken } = require('./middleware/csrf');

// Swagger API documentation
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./docs/swagger');

// Sentry integration for error tracking
const sentry = require('./utils/sentry');

// Cache management
const cache = require('./cache');

// Sitemap generator

// Constants
// Helper functions (re-export from utils for backward compatibility)
const { supplierIsProActive } = helpers;

const { seed } = require('./seed');

// ---------- Initialisation ----------
const isProduction = process.env.NODE_ENV === 'production';
const app = express();
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = String(process.env.JWT_SECRET || 'change_me');

function resolveBaseUrl() {
  const explicitBaseUrl = process.env.BASE_URL;
  if (explicitBaseUrl) {
    return explicitBaseUrl;
  }

  const railwayPublicDomain = process.env.RAILWAY_PUBLIC_DOMAIN;
  if (railwayPublicDomain) {
    return `https://${railwayPublicDomain}`;
  }

  if (process.env.RAILWAY_STATIC_URL) {
    return process.env.RAILWAY_STATIC_URL;
  }

  return `http://localhost:${PORT}`;
}

// Validate email configuration
emailConfig.validateEmailConfig();

// Initialize Sentry for error tracking and performance monitoring
sentry.initSentry(app);

// Validate JWT_SECRET for security
const knownPlaceholders = [
  'change_me',
  'your_super_long_random_secret',
  'your-secret-key-min-32-chars',
  'your-secret-key',
  'your_secret',
];

const hasPlaceholder = knownPlaceholders.some(placeholder =>
  JWT_SECRET.toLowerCase().includes(placeholder.toLowerCase())
);

if (!JWT_SECRET || hasPlaceholder || JWT_SECRET.length < 32) {
  logger.error('❌ SECURITY ERROR: Invalid JWT_SECRET');
  if (!JWT_SECRET) {
    logger.error('   JWT_SECRET is not set in your environment.');
  } else if (hasPlaceholder) {
    logger.error('   JWT_SECRET contains placeholder values that must be replaced.');
  } else if (JWT_SECRET.length < 32) {
    logger.error(`   JWT_SECRET is too short (${JWT_SECRET.length} characters).`);
    logger.error('   A secure JWT_SECRET must be at least 32 characters long.');
  }
  logger.error('🔧 To generate a secure JWT_SECRET, run:');
  logger.error('   openssl rand -base64 32');
  process.exit(1);
}

function getMissingCriticalProductionConfig(baseUrl) {
  if (!isProduction) {
    return [];
  }

  const missing = [];
  if (!databaseConfig.isMongoAvailable()) {
    missing.push('DATABASE_URL (valid PostgreSQL connection URL)');
  }
  if (!JWT_SECRET || hasPlaceholder || JWT_SECRET.length < 32) {
    missing.push('JWT_SECRET');
  }
  if (!baseUrl || baseUrl.includes('localhost')) {
    missing.push('BASE_URL');
  }

  return missing;
}

// Email configuration and wrapper
const EMAIL_ENABLED = emailConfig.EMAIL_ENABLED;

function logIntegrationStartupSummary() {
  const integrationSummary = [
    {
      name: 'PostgreSQL',
      required: 'required',
      status: databaseConfig.isMongoAvailable() ? 'configured' : 'missing_or_invalid',
    },
    {
      name: 'JWT secret',
      required: 'required',
      status:
        JWT_SECRET && !hasPlaceholder && JWT_SECRET.length >= 32 ? 'configured' : 'weak_or_missing',
    },
    {
      name: 'Base URL',
      required: 'required',
      status:
        process.env.BASE_URL && !process.env.BASE_URL.includes('localhost')
          ? 'configured'
          : 'invalid_or_missing',
    },
    {
      name: 'Postmark',
      required: 'optional',
      status: EMAIL_ENABLED && postmark.isPostmarkEnabled() ? 'configured' : 'disabled',
    },
    { name: 'Stripe', required: 'optional', status: STRIPE_ENABLED ? 'configured' : 'disabled' },
    { name: 'OpenAI', required: 'optional', status: AI_ENABLED ? 'configured' : 'disabled' },
    {
      name: 'Sentry',
      required: 'optional',
      status: sentry.isEnabled() ? 'configured' : 'disabled',
    },
    {
      name: 'Redis URL',
      required: process.env.NODE_ENV === 'production' ? 'required' : 'optional',
      status: process.env.REDIS_URL ? 'configured' : 'disabled',
    },
  ];

  logger.info('   Integration summary:');
  for (const item of integrationSummary) {
    logger.info(`   - ${item.name}: ${item.status} (${item.required})`);
  }
}

// Configure trust proxy for Railway and other reverse proxies
const trustProxyEnv = process.env.TRUST_PROXY?.toLowerCase();
const isRailway = process.env.RAILWAY_ENVIRONMENT !== undefined;
const shouldTrustProxy = trustProxyEnv === 'true' || (isRailway && trustProxyEnv !== 'false');

if (shouldTrustProxy) {
  // The first hop (Railway's edge) plus Cloudflare's published addresses, so req.ip is the visitor
  // and not a Cloudflare address. See utils/trustProxy.js.
  app.set('trust proxy', createTrustProxy());
  logger.info('🔧 Trust proxy: enabled (running behind proxy/load balancer)');
} else {
  logger.info('🔧 Trust proxy: disabled (local development mode)');
}

app.disable('x-powered-by');

// Apply security middleware
app.use(security.configureHTTPSRedirect(isProduction));
app.use(security.configureHelmet(isProduction));
app.use(security.configurePermissionsPolicy());
app.use(security.configureCORSMiddleware(isProduction));

// Sentry request and tracing handlers
app.use(sentry.getRequestHandler());
app.use(sentry.getTracingHandler());

// API versioning middleware
const { apiVersionMiddleware } = require('./middleware/api-versioning');
app.use(apiVersionMiddleware);

// Pagination middleware for all API routes
const { paginationMiddleware, validatePagination } = require('./middleware/pagination');
app.use('/api', validatePagination);
app.use('/api', paginationMiddleware);

// Compression middleware
const configureCompression = require('./middleware/compression');
app.use(configureCompression());

// Logging middleware
const { configureLogging, requestDurationMiddleware } = require('./middleware/logging');
app.use(configureLogging({ environment: isProduction ? 'production' : 'development' }));
app.use(requestDurationMiddleware);

// Sanitization middleware
const { configureSanitization, inputValidationMiddleware } = require('./middleware/sanitize');
app.use(configureSanitization());
app.use(inputValidationMiddleware);

//Body parsing and cookies
// Package and supplier-gallery/banner routes receive base64-encoded images in
// the JSON body (pkg-image, gallery photo and banner fields). Base64 encoding
// adds ~33% overhead, so a 5 MB image becomes ~6.7 MB encoded. Allow up to
// 10 MB on these paths so images up to ~7.5 MB can be submitted; client-side
// compression (efSetupPhotoDropZone, supplier-photo-upload.js) keeps most
// requests well under that.
// The more-specific route parser must be registered BEFORE the global 2 MB parser;
// body-parser skips re-parsing when req._body is already set.
app.use(
  [
    '/api/me/packages',
    '/api/v1/me/packages',
    '/api/me/suppliers',
    '/api/v1/me/suppliers',
    // Wedding website cover and gallery photos are sent as data URLs (up to 13 x ~0.6 MB).
    '/api/me/plans',
    '/api/v1/me/plans',
  ],
  express.json({ limit: '10mb' })
);

// Skip JSON parsing for Stripe webhook endpoints — they need the raw body
// for signature verification (express.raw is applied at the route level).
const WEBHOOK_PATHS = [
  '/api/v2/webhooks/stripe',
  '/api/v2/subscriptions/webhooks/stripe',
  '/api/v1/payments/webhook',
  '/api/payments/webhook',
];

const jsonParser = express.json({ limit: '2mb' });
app.use((req, res, next) => {
  if (WEBHOOK_PATHS.includes(req.path)) {
    return next(); // Skip JSON parsing — route-level express.raw() will handle it
  }
  jsonParser(req, res, next);
});
app.use(cookieParser());

// Create rate limiters
// authLimiter and healthCheckLimiter are used by routes/system.js
// Rate limit exceeded responses use HTTP 429 (Too Many Requests) with rate-limit headers
const rateLimiters = security.createRateLimiters();
const { authLimiter, strictAuthLimiter, passwordResetLimiter, writeLimiter, healthCheckLimiter } =
  rateLimiters;

// Validate production environment
if (process.env.NODE_ENV === 'production') {
  const required = {
    BASE_URL: resolveBaseUrl(),
  };

  const missing = Object.entries(required)
    .filter(([_, value]) => !value)
    .map(([key]) => key);

  if (missing.length > 0) {
    logger.error(`Production error: Missing required environment variables: ${missing.join(', ')}`);
    logger.error('Please set these in your .env file before deploying.');
    process.exit(1);
  }
}

// Email sending wrapper (for backward compatibility with inline routes)
function sendMail(toOrOpts, subject, text) {
  return emailConfig.sendMail(toOrOpts, subject, text);
}

// User extraction middleware - extracts user from JWT cookie
app.use(userExtractionMiddleware);

// Maintenance mode check - blocks non-admin users if enabled
// Must come after user extraction so it can check user role
const maintenanceMode = require('./middleware/maintenance');
app.use(maintenanceMode);

// ---------- API Cache Control Middleware ----------
// SECURITY: Prevent service worker and intermediaries from caching sensitive API responses
app.use('/api', apiCacheControlMiddleware());

// ---------- Static File Serving ----------
// Serve static files early in the middleware chain (before API routes)
// This ensures files like verify.html are served before any route handlers

// ---------- SEO: Noindex Middleware for Non-Public Pages ----------
// Add X-Robots-Tag header to prevent indexing of authenticated/private pages
// This MUST come before express.static() so it intercepts HTML file requests
app.use(noindexMiddleware());
require('./middleware/nowtradesRetiredSite')(app);
require('./middleware/nowtradesFixturePages')(app);

// Email logos are embedded in outgoing mail and loaded cross-origin; see middleware/emailAssets.js.
// Must come before express.static() so the header is set on the response it serves.
app.use('/assets/email', emailAssetsCrossOrigin());

// Static assets with caching strategy
app.use(staticCachingMiddleware());

// Dynamic verification route - CRITICAL: Must be before express.static()
// This ensures /verify is handled by the backend route, not static file serving
// Fixes 404 errors in production where static files may not deploy correctly
// Each user receives a unique verification token in their email (e.g., verify_abc123)
// Rate limiting applied to prevent abuse
// Static/SEO routes (verify, sitemap, robots.txt, redirects) moved to routes/static.js
const staticRoutes = require('./routes/static');
app.use('/', staticRoutes);

// Canonical routes for other pages
// Note: These routes let the template middleware handle file rendering
// Note: bare /supplier (no id) redirects to /suppliers below; /supplier?id= and
// /category?slug= (with clean-URL/category-name translation) are handled by
// routes/static.js, mounted above.
// 'package' stays in this array so /package.html → /package (301) keeps working; the
// bare /package handler below then decides whether to serve the page or redirect.
const canonicalPages = [
  'start',
  'guides',
  'pricing',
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
  'my-marketplace-listings',
  'budget',
  'plan',
  'settings',
  'timeline',
  'notifications',
  'guests',
  'messages',
  'package',
  'data-rights',
  'reset-password',
  'forgot-password',
  'dashboard',
  'public-calendar',
  'suppliers',
  'marketplace',
];

canonicalPages.forEach(page => {
  // Redirect .html to canonical, preserving any query string
  app.get(`/${page}.html`, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(301, `/${page}${qs}`);
  });
  // The canonical URL without .html is handled by template middleware + static files
});

// /supplier?id=<id> serves the individual supplier profile page.
// /supplier without an id is a dead-end; redirect crawlers to the listing page.
app.get('/supplier', apiLimiter, (req, res) => {
  if (req.query.id) {
    return res.sendFile(path.join(__dirname, 'public', 'supplier.html'));
  }
  res.redirect(301, '/suppliers');
});
app.get('/supplier.html', (req, res) => {
  if (req.query.id) {
    return res.redirect(301, `/supplier?id=${encodeURIComponent(req.query.id)}`);
  }
  res.redirect(301, '/suppliers');
});

// /category and /category.html (legacy ?slug= links) are handled by
// routes/static.js, mounted above, which translates slug -> category so the
// redirect preserves the filter instead of silently dropping it.

// /location and /category-directory are the raw template shells that
// routes/locations.js and routes/category-directory.js read from disk and fill
// with real data for /locations/* and /categories/*. Requested bare, a shell
// has no title, no canonical and almost no content: a thin page a crawler
// reports as a soft 404 or an uncanonicalised duplicate. They are not
// destinations, so send them to the hub pages that are.
app.get(['/location', '/location.html'], (_req, res) => res.redirect(301, '/locations'));
app.get(['/category-directory', '/category-directory.html'], (_req, res) =>
  res.redirect(301, '/categories')
);
// /event-detail is the shell behind /events/:slug, whose client script reads the
// event slug from the last path segment, so bare it can only ever say "Event not
// found". Its canonical points at /events/, which does not exist. The events
// listing people want is the public calendar.
app.get(['/event-detail', '/event-detail.html'], (_req, res) =>
  res.redirect(301, '/public-calendar')
);

// /package — serve the real package detail page only when a meaningful identifier is
// present (id, packageId, or slug query param).  Bare /package with no context is a
// dead-end for crawlers, so redirect them to /suppliers instead.
app.get('/package', (req, res, next) => {
  const { id, packageId, slug } = req.query;
  if (id || packageId || slug) {
    return next(); // Let templateMiddleware + express.static serve package.html
  }
  return res.redirect(301, '/suppliers');
});

// /package/:slug — support clean package detail URLs used by package cards and
// older audit-reported links such as /package/full-day-capture. The client reads
// the final path segment and resolves it through the same API as query URLs.
app.get('/package/:slug', apiLimiter, (req, res) => {
  if (!req.params.slug) {
    return res.redirect(301, '/suppliers');
  }
  return res.sendFile(path.join(__dirname, 'public', 'package.html'));
});

// Deprecated admin pages — 302 to canonical replacements (query string preserved).
// These must come BEFORE the general .html redirect so both the clean URL and the
// .html variant are handled in a single hop rather than two hops.
['/admin-pexels', '/admin-pexels.html'].forEach(deprecated => {
  app.get(deprecated, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(302, `/admin-media${qs}`);
  });
});

['/admin-campaigns', '/admin-campaigns.html'].forEach(deprecated => {
  app.get(deprecated, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    // The campaign builder is now the Campaigns tab of the Email Centre.
    const base = qs ? `${qs}&tab=campaigns` : '?tab=campaigns';
    res.redirect(302, `/admin-emails${base}`);
  });
});

['/admin-email-previews', '/admin-email-previews.html', '/admin/email-previews'].forEach(
  deprecated => {
    app.get(deprecated, (req, res) => {
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      // Template previews are now the Templates tab of the Email Centre.
      const base = qs ? `${qs}&tab=templates` : '?tab=templates';
      res.redirect(302, `/admin-emails${base}`);
    });
  }
);

['/admin-external-contacts', '/admin-external-contacts.html'].forEach(deprecated => {
  app.get(deprecated, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    // External enquiries are now the External tab of Enquiries; keep ?id= and any filters.
    const base = qs ? `${qs}&tab=external` : '?tab=external';
    res.redirect(302, `/admin-tickets${base}`);
  });
});

[
  ['/admin-cashout-requests', 'cashouts'],
  ['/admin-partner-campaign-report', 'report'],
].forEach(([route, tab]) => {
  [route, `${route}.html`].forEach(deprecated => {
    app.get(deprecated, (req, res) => {
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      // Cashouts and the campaign report are now tabs of the Partner Programme page; keep ?request=.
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
    app.get(deprecated, (req, res) => {
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      // Reviews, Photos and Reports are now tabs of Moderation; keep ?supplierId= and any filters.
      const base = qs ? `${qs}&tab=${tab}` : `?tab=${tab}`;
      res.redirect(302, `/admin-moderation${base}`);
    });
  });
});

['/admin-payments', '/admin-payments.html'].forEach(deprecated => {
  app.get(deprecated, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    // Payments is now the Payments tab of Analytics.
    const base = qs ? `${qs}&tab=payments` : '?tab=payments';
    res.redirect(302, `/admin-analytics${base}`);
  });
});

['/admin-content-dates', '/admin-content-dates.html'].forEach(deprecated => {
  app.get(deprecated, (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    // Merge any existing query params with the canonical tab param.
    const base = qs ? `${qs}&tab=legalDates` : '?tab=legalDates';
    res.redirect(302, `/admin-content${base}`);
  });
});

// Admin pages — redirect .html to canonical clean URL
app.get(/^\/admin(-[\w]+)*\.html$/, (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  // The route pattern guarantees the path starts with /admin, so only the part after it is reused.
  const rest = req.path.replace(/\.html$/, '').slice('/admin'.length);
  res.redirect(301, `/admin${rest}${qs}`);
});

// Supplier subdirectory pages — redirect .html to canonical clean URL
app.get('/supplier/:page.html', (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(301, `/supplier/${req.params.page}${qs}`);
});

// Dashboard role pages — redirect old .html paths to clean role-based routes
app.get('/dashboard-customer.html', (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(301, `/dashboard/customer${qs}`);
});
app.get('/dashboard-supplier.html', (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(301, `/dashboard/supplier${qs}`);
});

// Newsletter result pages — redirect .html to canonical
app.get('/newsletter/confirmed.html', (req, res) => res.redirect(301, '/newsletter/confirmed'));
app.get('/newsletter/expired.html', (req, res) => res.redirect(301, '/newsletter/expired'));

// The confirmation email links to /newsletter/confirm, but the handler lives at
// /api/newsletter/confirm, so the emailed link 404'd and nobody could confirm.
// Not a 301: this is a single-use token link and must not be cached.
app.get('/newsletter/confirm', (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(302, `/api/newsletter/confirm${qs}`);
});

const {
  RENAMED_ARTICLE_PATH,
  redirectRenamedArticle,
} = require('./middleware/renamedArticleSlugs');
// Guides that were renamed when the brand name left their web addresses. The old
// addresses are indexed and linked from elsewhere, so they redirect permanently.
app.get(RENAMED_ARTICLE_PATH, require('./middleware/nowtradesArchivedArticles').archiveLegacyArticle);
app.get(RENAMED_ARTICLE_PATH, redirectRenamedArticle);

// Article pages — serve clean URLs and redirect .html to canonical
app.get('/articles/:slug', (req, res, next) => {
  const slug = req.params.slug;
  // Validate slug: only lowercase alphanumerics and hyphens — prevents path traversal
  if (!/^[a-z0-9-]+$/i.test(slug)) {
    return next();
  }
  // The template middleware below renders canonical publication, material
  // update and current editorial-check dates before serving the file.
  return next();
});
app.get('/articles/:slug.html', (req, res) => {
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(301, `/articles/${req.params.slug}${qs}`);
});

// Public event detail pages — clean, shareable event URLs backed by API data.
app.get('/events/:slug', apiLimiter, (req, res, next) => {
  const slug = req.params.slug;
  if (!/^[a-zA-Z0-9_-]+$/.test(slug)) {
    return next();
  }
  return res.sendFile(path.join(__dirname, 'public', 'event-detail.html'));
});

// Block test/dev pages in production
if (process.env.NODE_ENV === 'production') {
  const testPages = [
    '/navbar-test.html',
    '/navbar-test-visual.html',
    '/modal-test.html',
    '/test-avatar-positioning.html',
    '/test-burger-menu.html',
    '/test-footer-nav.html',
    '/test-hero-search.html',
    '/test-jadeassist.html',
    '/test-jadeassist-real.html',
    '/test-responsive.html',
    '/test-ui-fixes.html',
    '/test-widget-positioning.html',
  ];

  testPages.forEach(page => {
    app.get(page, (req, res) => {
      res.status(404).send('Page not found');
    });
  });
}

// Emergency production public-render allowlist. Railway production starts this
// file (node server.js), so these routes must reach templateMiddleware() before
// raw express.static can serve any matching HTML shell. The handler deliberately
// calls next(): templateMiddleware below performs the actual sanitized render,
// then express.static is only a fallback for non-HTML assets/missing pages.
const productionPublicRenderPages = [
  '/',
  '/start',
  '/public-calendar',
  '/guides',
  '/suppliers',
  '/pricing',
  '/marketplace',
  '/for-suppliers',
  '/legal',
  '/contact',
  '/auth',
  '/verify',
];
productionPublicRenderPages.forEach(routePath => {
  app.get(routePath, (req, res, next) => next());
});

// ---------- Protected HTML Page Routes ----------
// Server-side auth guard for pages that require authentication.
// These explicit routes MUST come before express.static() so the HTML is never
// sent to unauthenticated users — preventing the "flash before redirect" that
// client-side-only guards cannot prevent.  Uses the same getUserFromCookie
// pattern as adminPageProtectionMiddleware so behaviour is consistent.

/**
 * Returns an Express middleware that redirects unauthenticated requests to
 * /auth?redirect=<originalUrl>.  Shared by both the page-level guards and the
 * SPA-prefix guards so the redirect behaviour stays consistent.
 */
function unauthRedirect(req, res, next) {
  const user = getUserFromCookie(req);
  if (!user) {
    return res.redirect(302, `/auth?redirect=${encodeURIComponent(req.originalUrl)}`);
  }
  return next();
}

const protectedHtmlPages = [
  'notifications',
  'messages',
  'guests',
  'settings',
  'plan',
  'timeline',
  'my-marketplace-listings',
  'budget',
  'support',
  'gallery',
];

protectedHtmlPages.forEach(page => {
  app.get(`/${page}`, apiLimiter, unauthRedirect);
});

// Customer-only HTML pages — must be authenticated AND have role 'customer'
// These are a subset of protectedHtmlPages; the unauthRedirect above runs first,
// then the role check below adds the customer gate.
const customerOnlyHtmlPages = ['guests', 'plan', 'timeline', 'budget'];
customerOnlyHtmlPages.forEach(page => {
  app.get(`/${page}`, apiLimiter, (req, res, next) => {
    const user = getUserFromCookie(req);
    if (user && user.role !== 'customer') {
      return res.redirect(302, '/auth?reason=forbidden&required=customer');
    }
    return next();
  });
});

// Account management is separate from the public pricing and policy pages.
const tradeAccountPages = ['/supplier/subscription', '/supplier/profile-customization'];
for (const page of tradeAccountPages) {
  app.get([page, `${page}.html`], apiLimiter, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    return unauthRedirect(req, res, next);
  }, authRequired, roleRequired('supplier'));
}

// ---------- Protected SPA Routes ----------
// Server-side auth guard for SPA directories that require authentication.
// app.use() matches the root path AND all subpaths (e.g. /messenger/,
// /messenger/index.html) so the HTML shell is never served to unauthenticated
// users — including crawling bots that reach deep links directly.
// MUST come before express.static().
const protectedSpaPrefixes = ['/messenger', '/chat'];
protectedSpaPrefixes.forEach(prefix => {
  app.use(prefix, apiLimiter, (req, res, next) => {
    // Static JS assets under /messenger/js/ are public client-side scripts that
    // must load on any page regardless of auth state — they perform their own
    // auth checks internally before taking any action.
    if (/^\/messenger\/js\/[^/]+\.js(\?|$)/.test(req.originalUrl)) {
      return next();
    }
    return unauthRedirect(req, res, next);
  });
});

// ---------- Partner Portal HTML Protection ----------
// /partner/dashboard requires partner role; unauthenticated users are redirected to /partner
// The entry page (/partner) is public (no auth required) so partners can sign up / log in
app.use('/partner/dashboard', apiLimiter, (req, res, next) => {
  const user = getUserFromCookie(req);
  if (!user) {
    return res.redirect(302, `/partner?redirect=${encodeURIComponent(req.originalUrl)}`);
  }
  // Admins are redirected to their own admin partners dashboard
  if (user.role === 'admin') {
    return res.redirect(302, '/admin-partners');
  }
  if (user.role !== 'partner') {
    return res.redirect(302, '/partner');
  }
  return next();
});

// ---------- Admin Partner Page Protection ----------
// /admin-partners requires admin role
app.get('/admin-partners', apiLimiter, (req, res, next) => {
  const user = getUserFromCookie(req);
  if (!user) {
    return res.redirect(
      302,
      `/auth?reason=unauthenticated&next=${encodeURIComponent(req.originalUrl)}`
    );
  }
  if (user.role !== 'admin') {
    return res.redirect(302, '/auth?reason=forbidden&required=admin');
  }
  return next();
});

// ---------- Admin HTML Page Protection ----------
// CRITICAL: This middleware MUST come before express.static()
// Protects all admin HTML pages from unauthorized access at the server level
// Client-side dashboard-guard.js remains as a fallback, but server is primary enforcement
app.use(adminPageProtectionMiddleware());

// ---------- EventFlow Community Pages ----------
// CRITICAL: Must come before templateMiddleware() and express.static() so the
// community shells are served with their server-rendered content, metadata and
// structured data rather than as raw HTML files with unfilled placeholders.
app.use(require('./routes/community-pages'));

// ---------- EventFlow UK Location Pages ----------
// Also before templateMiddleware() and express.static(): /locations and
// /locations/:citySlug are server-rendered from the same shells, and serving
// the raw files would ship unfilled placeholders to a crawler.
app.use(require('./routes/locations'));

// ---------- EventFlow Category Directory Pages ----------
// Also before templateMiddleware() and express.static(): /categories and
// /categories/:categorySlug are server-rendered from the same shell, and
// serving the raw file would ship an unfilled placeholder to a crawler.
app.use(require('./routes/category-directory'));

// ---------- Empty/invalid-inventory SEO index gating ----------
// Also before templateMiddleware(): sets X-Robots-Tag: noindex on an empty
// supplier filter combination or an empty public calendar, then falls
// through so templateMiddleware still serves the normal static shell.
app.use(require('./routes/public-index-gate'));

// ---------- Template Rendering Middleware ----------
// CRITICAL: Must come before express.static() to process HTML files with placeholders
// Replaces {{PLACEHOLDER}} values in HTML files with dynamic content
const { templateMiddleware } = require('./utils/template-renderer');
app.use(templateMiddleware());

// Stylesheets under /assets are served minified (whitespace and comments only, cached
// in memory, falling back to the file on disk on any doubt). It has to sit after
// staticCachingMiddleware and compression, which set the cache headers and encode
// the body, and before express.static, which would otherwise answer the request.
const { createCssMinifyMiddleware } = require('./middleware/css-minify');
app.use(createCssMinifyMiddleware({ root: path.join(__dirname, 'public') }));
app.use(express.static(path.join(__dirname, 'public')));
// Far-future caching for user uploads (they have unique filenames)
app.use(
  '/uploads',
  (req, res, next) => {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    next();
  },
  express.static(path.join(__dirname, 'uploads'))
);

// ==================== ROUTE MOUNTING ====================
// All API routes have been extracted to the routes/ directory
// Routes are mounted via routes/index.js mountRoutes() function
const mountDeprecatedApiAlias = (oldPath, newPath, router) =>
  app.use(oldPath, legacyApiDeprecation(oldPath, newPath), router);

// Public routes (no authentication required)
const publicRoutes = require('./routes/public');
app.use('/api/v1/public', publicRoutes);
mountDeprecatedApiAlias('/api/public', '/api/v1/public', publicRoutes); // Backward compatibility

// Settings routes
const settingsRoutes = require('./routes/settings');
app.use('/api/v1/me/settings', settingsRoutes);
mountDeprecatedApiAlias('/api/me/settings', '/api/v1/me/settings', settingsRoutes); // Backward compatibility

// Inline supplier profile routes with venuePostcode validation
const { isValidUKPostcode } = geocoding;
const supplierProfileValidationRoutes = express.Router();

supplierProfileValidationRoutes.post(
  '/',
  authRequired,
  roleRequired('supplier'),
  csrfProtection,
  (req, res, next) => {
    const { category, venuePostcode } = req.body || {};
    if (category === 'Venues') {
      if (!venuePostcode) {
        return res
          .status(400)
          .json({ error: 'Venue postcode is required for suppliers in the Venues category' });
      }
      if (!isValidUKPostcode(venuePostcode)) {
        return res.status(400).json({ error: 'Invalid UK postcode format' });
      }
    }
    return next();
  }
);

supplierProfileValidationRoutes.patch(
  '/:id',
  authRequired,
  roleRequired('supplier'),
  csrfProtection,
  (req, res, next) => {
    const { category, venuePostcode } = req.body || {};
    if (category === 'Venues' && venuePostcode !== undefined && !isValidUKPostcode(venuePostcode)) {
      return res.status(400).json({ error: 'Invalid UK postcode format' });
    }
    return next();
  }
);
app.use('/api/v1/me/suppliers', supplierProfileValidationRoutes);
mountDeprecatedApiAlias(
  '/api/me/suppliers',
  '/api/v1/me/suppliers',
  supplierProfileValidationRoutes
);

// Dashboard routes (protected HTML routes)
const dashboardRoutes = require('./routes/dashboard');
app.use('/', dashboardRoutes);

// ==================== IMAGE STORAGE ====================
const UP_ROOT = path.join(DATA_DIR, 'uploads');

function ensureDirs() {
  const dirs = [
    UP_ROOT,
    path.join(UP_ROOT, 'suppliers'),
    path.join(UP_ROOT, 'packages'),
    path.join(UP_ROOT, 'messenger'),
  ];
  for (const d of dirs) {
    if (!fs.existsSync(d)) {
      fs.mkdirSync(d, { recursive: true });
    }
  }
}
ensureDirs();

// ==================== ADDITIONAL ROUTES ====================

// Canonical auth/me and auth/login inline definitions
// These ensure consistent behaviour and allow tests to verify patterns in server.js.
const { isOwnerAccount } = require('./middleware/domain-admin');

const getAuthMeHandler = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'Cookie');
  try {
    const sessionUser = getUserFromCookie(req);
    if (!sessionUser) {
      return res.status(200).json({ user: null });
    }
    // Use a targeted findOne rather than loading all users into memory.
    // This endpoint is called on every page load (and multiple times per
    // dashboard), so avoiding the full collection scan meaningfully reduces
    // login and page-load latency.
    const account = await dbUnified.findOne('users', { id: sessionUser.id });
    if (!account) {
      return res.status(200).json({ user: null });
    }
    // A suspended or banned account is signed out: pages that ask who is logged in see nobody.
    const restriction = getAccountRestriction(account);
    if (restriction) {
      return res.status(200).json({ user: null, restricted: restriction.type });
    }
    const isOwner = isOwnerAccount(account);

    // For supplier users, include approval status so the frontend can show pending-approval UX
    let supplierApproved = null;
    if (account.role === 'supplier') {
      try {
        const supplierProfile = await dbUnified.findOne('suppliers', { ownerUserId: account.id });
        supplierApproved = supplierProfile ? supplierProfile.approved === true : null;
      } catch (profileErr) {
        logger.warn('Could not fetch supplier profile for /api/auth/me', {
          userId: account.id,
          error: profileErr.message,
        });
      }
    }

    const userData = {
      id: account.id,
      name: account.name,
      firstName: account.firstName || account.name,
      lastName: account.lastName || '',
      email: account.email,
      role: isOwner ? 'admin' : account.role,
      isOwner,
      // verified / emailVerified: both fields used by dashboard verification banner
      verified: account.verified === true,
      emailVerified: account.verified === true || account.emailVerified === true,
      supplierApproved,
      avatarUrl: account.avatarUrl || null,
      // Profile fields used by settings and supplier profile pages
      location: account.location || '',
      postcode: account.postcode || '',
      company: account.company || '',
      jobTitle: account.jobTitle || '',
      website: account.website || '',
      socials: account.socials || {},
      // Subscription / feature fields used by dashboard tier display
      isPro: account.isPro || false,
      proExpiresAt: account.proExpiresAt || null,
      subscriptionTier: account.subscriptionTier || 'free',
      badges: account.badges || [],
      // Notification preferences
      notify: account.notify !== false,
      notify_account: account.notify_account !== false,
      notify_marketing: account.notify_marketing === true,
    };
    return res.json({ user: userData, ...userData });
  } catch (err) {
    logger.error('GET /api/auth/me error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error' });
  }
};
app.get('/api/v1/auth/me', getAuthMeHandler);
app.get('/api/auth/me', legacyApiDeprecation('/api/auth/me', '/api/v1/auth/me'), getAuthMeHandler);

const authLoginDelegationHandler = (req, res, next) => {
  // Owner enforcement applied during login:
  return next(); // Delegate to authRoutes for full implementation
};
app.post('/api/v1/auth/login', authLoginDelegationHandler);
app.post(
  '/api/auth/login',
  legacyApiDeprecation('/api/auth/login', '/api/v1/auth/login'),
  authLoginDelegationHandler
);

// Auth routes
const authRoutes = require('./routes/auth');
app.use('/api/v1/auth', authRoutes);
mountDeprecatedApiAlias('/api/auth', '/api/v1/auth', authRoutes); // Backward compatibility

// Webhook routes
const webhookRoutes = require('./routes/webhooks');
app.use('/api/v1/webhooks', webhookRoutes);
mountDeprecatedApiAlias('/api/webhooks', '/api/v1/webhooks', webhookRoutes); // Backward compatibility

// Admin routes
// Admin audit endpoints moved to routes/admin.js (audit-logs, audit trail)
const adminRoutes = require('./routes/admin');
app.use('/api/v1/admin', adminRoutes);
mountDeprecatedApiAlias('/api/admin', '/api/v1/admin', adminRoutes); // Backward compatibility

// Admin user management routes
const adminUserManagementRoutes = require('./routes/admin-user-management');
app.use('/api/v1/admin', adminUserManagementRoutes);
mountDeprecatedApiAlias('/api/admin', '/api/v1/admin', adminUserManagementRoutes); // Backward compatibility

// Admin notification centre routes
const adminNotificationsRoutes = require('./routes/admin-notifications');
app.use('/api/v1/admin/notifications', adminNotificationsRoutes);
mountDeprecatedApiAlias(
  '/api/admin/notifications',
  '/api/v1/admin/notifications',
  adminNotificationsRoutes
);
const adminContentReviewRoutes = require('./routes/admin-content-reviews');
app.use('/api/v1/admin/content-reviews', adminContentReviewRoutes);
mountDeprecatedApiAlias(
  '/api/admin/content-reviews',
  '/api/v1/admin/content-reviews',
  adminContentReviewRoutes
);

// Ops Assistant: admin-facing key management, and the HMAC-signed worker API
const adminOpsAssistantRoutes = require('./routes/admin-ops-assistant');
app.use('/api/v1/admin/ops-assistant', adminOpsAssistantRoutes);
const opsBotRoutes = require('./routes/ops-bot');
app.use('/internal/ops-bot', opsBotRoutes);

// External contacts ingestion (server-to-server from VEXI, Chlo, etc.)
const externalContactsIngestRoutes = require('./routes/integrations-external-contacts');
app.use('/api/v1/integrations/external-contacts', externalContactsIngestRoutes);
mountDeprecatedApiAlias(
  '/api/integrations/external-contacts',
  '/api/v1/integrations/external-contacts',
  externalContactsIngestRoutes
);

// Admin external contacts management
const adminExternalContactsRoutes = require('./routes/admin-external-contacts');
app.use('/api/v1/admin/external-contacts', adminExternalContactsRoutes);
mountDeprecatedApiAlias(
  '/api/admin/external-contacts',
  '/api/v1/admin/external-contacts',
  adminExternalContactsRoutes
);

// Admin V2 routes (RBAC with granular permissions)
const adminV2Routes = require('./routes/admin-v2');
app.use('/api/v2/admin', adminV2Routes);

// Admin SEO Insights dashboard
const adminSeoRoutes = require('./routes/admin-seo');
app.use('/api/v2/admin/seo', adminSeoRoutes);

// Reports routes
const reportsRoutes = require('./routes/reports');
app.use('/api/v1', reportsRoutes);
mountDeprecatedApiAlias('/api', '/api/v1', reportsRoutes); // Backward compatibility

// Public announcements (site-wide banner), managed by admin-content.html
const announcementsRoutes = require('./routes/announcements');
app.use('/api/v1', announcementsRoutes);
mountDeprecatedApiAlias('/api', '/api/v1', announcementsRoutes); // Backward compatibility

// Tickets routes
const ticketsRoutes = require('./routes/tickets');
app.use('/api/v1/tickets', ticketsRoutes);
mountDeprecatedApiAlias('/api/tickets', '/api/v1/tickets', ticketsRoutes); // Backward compatibility

// Pexels image search routes
const pexelsRoutes = require('./routes/pexels');
app.use('/api/v1/pexels', pexelsRoutes);
mountDeprecatedApiAlias('/api/pexels', '/api/v1/pexels', pexelsRoutes); // Backward compatibility

// AI routes
const aiRoutes = require('./routes/ai');
if (aiRoutes.initializeDependencies) {
  aiRoutes.initializeDependencies({
    openaiClient,
    AI_ENABLED,
    csrfProtection,
  });
}
app.use('/api/v1/ai', aiRoutes);
mountDeprecatedApiAlias('/api/ai', '/api/v1/ai', aiRoutes); // Backward compatibility

// Payment routes
const paymentRoutes = require('./routes/payments');
app.use('/api/v1/payments', paymentRoutes);
mountDeprecatedApiAlias('/api/payments', '/api/v1/payments', paymentRoutes); // Backward compatibility

// Profile routes
const profileRoutes = require('./routes/profile');
app.use('/api/v1/profile', profileRoutes);
mountDeprecatedApiAlias('/api/profile', '/api/v1/profile', profileRoutes); // Backward compatibility

// Supplier routes
const supplierRoutes = require('./routes/supplier');
app.use('/api/v1/supplier', supplierRoutes);
mountDeprecatedApiAlias('/api/supplier', '/api/v1/supplier', supplierRoutes); // Backward compatibility

// Audit logging middleware
const { auditLog } = require('./middleware/audit');

// Subscription and Payment V2 routes
const subscriptionsV2Routes = require('./routes/subscriptions-v2');
app.use('/api/v2/subscriptions', subscriptionsV2Routes);
app.use('/api/v2', subscriptionsV2Routes); // For /api/v2/invoices, /api/v2/admin, and /api/v2/webhooks/stripe

// Reviews V2 routes
const reviewsV2Routes = require('./routes/reviews-v2');
app.use('/api/v2/reviews', reviewsV2Routes);

// ==================== WEBSOCKET SERVER ACCESSOR ====================
// Forward declaration of function to get WebSocket server
// The actual WebSocket servers (wsServer, wsServerV2) are initialized later after HTTP server creation
/**
 * Get the current WebSocket server based on WEBSOCKET_MODE
 * Used by notification routes to access WebSocket for real-time delivery
 * @returns {Object|null} WebSocket server instance or null if not initialized
 */
function getWebSocketServer() {
  const wsMode = (process.env.WEBSOCKET_MODE || 'v2').toLowerCase();
  if (wsMode === 'v2') {
    return global.wsServerV2 || null;
  } else if (wsMode === 'v1') {
    return global.wsServer || null;
  }
  return null;
}

// ---------- Mount Modular Routes ----------
// Mount all modular routes from routes/index.js
const { mountRoutes } = require('./routes/index');
mountRoutes(app, {
  // System dependencies
  APP_VERSION,
  EMAIL_ENABLED,
  postmark,
  mongoDb,
  dbUnified,
  getToken,

  // Rate limiters
  authLimiter,
  strictAuthLimiter,
  passwordResetLimiter,
  writeLimiter,
  healthCheckLimiter,

  // Authentication & authorization middleware
  authRequired,
  roleRequired,
  requireVerifiedUser,
  requireApprovedSupplier,
  getUserFromCookie,
  featureRequired,

  // Security middleware
  csrfProtection,
  auditLog,

  // Services & systems
  searchSystem,
  reviewsSystem,
  photoUpload,
  uploadValidation,
  cache,

  // Utilities
  uid,
  logger,
  sentry,
  sendMail,
  verifyAltcha,
  geocoding,
  calculateLeadScore,
  supplierIsProActive,
  seed,
  AI_ENABLED,
  getWebSocketServer,

  // Node.js built-ins for package routes
  path,
  fs,
  DATA_DIR,

  // Analytics
  supplierAnalytics: require('./utils/supplierAnalytics'),
});

// ---------- API Documentation & 404 Handler ----------
// API Documentation (Swagger UI)
// Only served when explicitly enabled via env flag or in non-production environments.
// Set ENABLE_API_DOCS=true to expose docs in production (combine with auth/IP allowlist).

// Rate-limit and log all bot-probe paths regardless of environment
app.use(['/api-docs', '/swagger', '/swagger.json', '/openapi', '/openapi.json'], apiDocsLimiter);

const apiDocsEnabled = process.env.ENABLE_API_DOCS === 'true' || !isProduction;

if (apiDocsEnabled) {
  app.use(
    '/api-docs',
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      customCss: '.swagger-ui .topbar { display: none }',
      customSiteTitle: 'NowTrades API Documentation',
      swaggerOptions: {
        // Disable "Try it out" in production even when docs are explicitly enabled
        supportedSubmitMethods: isProduction ? [] : ['get', 'post', 'put', 'patch', 'delete'],
      },
    })
  );
} else {
  // In production (docs disabled): return 404 and log the probe attempt
  app.use(['/api-docs', '/swagger', '/swagger.json', '/openapi', '/openapi.json'], (req, res) => {
    logger.warn('Swagger/OpenAPI probe path accessed in production (docs disabled)', {
      method: req.method,
      path: req.path,
      ip: req.ip,
      userAgent: req.headers['user-agent'] || '',
      referer: req.headers.referer || '',
    });
    return res.status(404).json({ error: 'Not found', status: 404 });
  });
}

// Sentry error handler (must be before other error handlers)
sentry.setupExpressErrorHandler(app);

// Use centralized error handler
app.use(errorHandler);

// Catch-all 404 handler (must be the LAST middleware)
// This will only be reached if no static files or routes matched
app.use((req, res) => {
  const { method, url, headers } = req;
  const isApiRequest = url.startsWith('/api');
  const acceptsJson = headers.accept?.includes('application/json');

  // Log 404 for debugging (but not for common static assets)
  if (!/\.(ico|png|jpg|jpeg|gif|svg|css|js|woff|woff2|ttf)$/i.test(url)) {
    logger.warn(`404 Not Found: [${logSafe(method)}] ${logSafe(url)}`);
  }

  // Return JSON for API requests or if client accepts JSON
  if (isApiRequest || acceptsJson) {
    return res.status(404).json({
      error: 'Not found',
      message: `The requested resource ${url} was not found on this server`,
      status: 404,
    });
  }

  // Return HTML for regular page requests
  return res.status(404).send(`
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>404 - Page Not Found</title>
      <style>
        body {
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          display: flex;
          align-items: center;
          justify-content: center;
          min-height: 100vh;
          margin: 0;
          background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
          color: white;
        }
        .container {
          text-align: center;
          padding: 2rem;
        }
        h1 {
          font-size: 6rem;
          margin: 0;
          font-weight: 700;
        }
        p {
          font-size: 1.5rem;
          margin: 1rem 0;
        }
        a {
          display: inline-block;
          margin-top: 2rem;
          padding: 1rem 2rem;
          background: white;
          color: #667eea;
          text-decoration: none;
          border-radius: 8px;
          font-weight: 600;
          transition: transform 0.2s;
        }
        a:hover {
          transform: translateY(-2px);
        }
      </style>
    </head>
    <body>
      <div class="container">
        <h1>404</h1>
        <p>Page Not Found</p>
        <p style="font-size: 1rem; opacity: 0.9;">The page you're looking for doesn't exist.</p>
        <a href="/">Return to Homepage</a>
      </div>
    </body>
    </html>
  `);
});

// ---------- Start ----------
const http = require('http');
const server = http.createServer(app);

// Validate and configure WebSocket mode
// WEBSOCKET_MODE determines which WebSocket server to use:
// - 'v2': Modern WebSocket server with real-time messaging (default, recommended)
// - 'v1': Legacy WebSocket server for backwards compatibility
// - 'off': Disable WebSocket servers (not recommended - disables real-time features)
let WEBSOCKET_MODE = (process.env.WEBSOCKET_MODE || 'v2').toLowerCase();
const WEBSOCKET_PATH = process.env.WEBSOCKET_PATH || '/socket.io';
const VALID_WEBSOCKET_MODES = ['v1', 'v2', 'off'];

if (!VALID_WEBSOCKET_MODES.includes(WEBSOCKET_MODE)) {
  logger.error(
    `❌ Invalid WEBSOCKET_MODE: ${WEBSOCKET_MODE}. Must be one of: ${VALID_WEBSOCKET_MODES.join(', ')}`
  );
  logger.error('   Defaulting to v2 (recommended)');
  WEBSOCKET_MODE = 'v2'; // Update the constant, not just process.env
}

logger.info('🔌 WebSocket Configuration:');
logger.info(`   Mode: ${WEBSOCKET_MODE}`);
logger.info(`   Path: ${WEBSOCKET_PATH}`);

// Initialize WebSocket servers based on WEBSOCKET_MODE
// CRITICAL: Only ONE Socket.IO server can be attached to the HTTP server
// to prevent "server.handleUpgrade() was called more than once" errors
const WebSocketServer = require('./websocket-server');
const WebSocketServerV2 = require('./websocket-server-v2');
let wsServer = null;
let wsServerV2 = null;

// Initialize v1 WebSocket Server (legacy notifications)
if (WEBSOCKET_MODE === 'v1') {
  try {
    wsServer = new WebSocketServer(server);
    global.wsServer = wsServer;
    app.set('wsServer', wsServer);
    logger.info('✅ WebSocket Server v1 initialized (legacy mode)');
    logger.info('   Real-time notifications enabled');
    logger.info('   ℹ️  Consider migrating to v2 for enhanced features');
  } catch (error) {
    logger.error('❌ Failed to initialize WebSocket Server v1', { error: error.message });
    logger.error('   Real-time notifications will not be available');
  }
}

// Will be initialized after MongoDB is connected (only in v2 mode)
function initializeWebSocketV2(db) {
  // Only initialize v2 if mode is v2 and not already initialized
  if (WEBSOCKET_MODE === 'v2' && !wsServerV2 && db) {
    try {
      const { NotificationService } = require('./services/notificationService');

      // v2 MessagingService has been removed; pass null so websocket-server-v2
      // falls back gracefully for any remaining v2 socket events while still
      // serving all v4 real-time events (join-conversation, typing, etc.)
      wsServerV2 = new WebSocketServerV2(server, null, null);

      // Attach the MongoDB handle so the WS server can authorize
      // conversation:v4 room joins (participant check on join).
      wsServerV2.db = db;

      // Create notification service with v2 WebSocket server
      const notificationService = new NotificationService(db, wsServerV2);

      // Set the notification service on the v2 server
      wsServerV2.notificationService = notificationService;

      global.wsServerV2 = wsServerV2;
      app.set('wsServerV2', wsServerV2);
      app.locals.db = db;

      logger.info('✅ WebSocket Server v2 initialized (modern mode)');
      logger.info('   Real-time messaging and notifications enabled');
      logger.info('   Enhanced features: presence tracking, typing indicators, read receipts');
    } catch (error) {
      logger.error('❌ Failed to initialize WebSocket Server v2', { error: error.message });
      logger.error('   Real-time messaging will not be available');
      logger.error('   Server will continue running with reduced functionality');
    }
  } else if (WEBSOCKET_MODE === 'off') {
    logger.warn('⚠️  WebSocket servers disabled (WEBSOCKET_MODE=off)');
    logger.warn('   Real-time features will not be available');
  }
}

function startContentReviewScheduler() {
  // This persistent queue must still start when git-based policy diagnostics
  // are unavailable in the deployed image.
  try {
    const contentReviewSchedule = require('./services/contentReviewScheduler').start();
    logger.info(
      `   ✅ Persistent content review task checks scheduled: ${contentReviewSchedule.scheduled ? 'Yes' : 'No'}`
    );
  } catch (contentReviewError) {
    logger.warn(
      '   Persistent content review task checks failed to initialize:',
      contentReviewError.message
    );
  }
}

function startNotificationCleanupScheduler() {
  // Nothing else prunes the notifications collection, so without this job
  // fire-and-forget senders (e.g. notifyAdmins) grow it forever.
  try {
    const notificationCleanupSchedule = require('./services/notificationCleanupScheduler').start();
    logger.info(
      `   ✅ Notification cleanup scheduled: ${notificationCleanupSchedule.scheduled ? 'Yes' : 'No'}`
    );
  } catch (notificationCleanupError) {
    logger.warn(
      '   Notification cleanup scheduler failed to initialize:',
      notificationCleanupError.message
    );
  }
}

function startReviewRequestMaintenanceScheduler() {
  // Previously started as a side effect of utils/reviewRequestOperations.js
  // being required by a route file, so it never appeared in the startup log
  // and its scheduling depended on route-loading order. Moved into the same
  // guarded boot sequence as every other scheduler.
  try {
    const result = require('./utils/reviewRequestOperations').initialiseReviewRequestMaintenance();
    logger.info(`   ✅ Review request maintenance scheduled: ${result?.scheduled ? 'Yes' : 'No'}`);
  } catch (rrmErr) {
    logger.warn('   Review request maintenance scheduler failed to initialize:', rrmErr.message);
  }
}

// All shutdown requests share one drain. A signal cannot downgrade a fatal
// rollback to success or interrupt dependency cleanup already in progress.
let shutdownPromise = null;
let databaseStartupPending = false;
let startupWatchdog = null;
let badgeEvaluationTimer;
const runningBadgeEvaluations = new Set();

function requestServerShutdown(code, startupTimeout) {
  process.exitCode = Math.max(Number(process.exitCode) || 0, code);
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = drainServer({ fatal: code !== 0, startupTimeout });
  return shutdownPromise;
}

async function drainScheduledWork() {
  clearInterval(badgeEvaluationTimer);
  badgeEvaluationTimer = undefined;

  const actionPrompts = require('./services/actionPromptScheduler');
  // Stop the action-prompt rescheduler synchronously before node-schedule
  // takes its snapshot. Both groups may still need the database to finish.
  const actionPromptDrain = actionPrompts.stopActionPromptScheduling();
  const scheduledJobDrain = require('node-schedule').gracefulShutdown();
  const results = await Promise.allSettled([
    actionPromptDrain,
    scheduledJobDrain,
    ...runningBadgeEvaluations,
  ]);
  for (const result of results) {
    if (result.status === 'rejected') {
      logger.error('Failed to drain scheduled server work', { type: result.reason?.name });
    }
  }
}

async function drainServer({ fatal, startupTimeout }) {
  // A fatal startup already has an armed 30s watchdog. An ordinary signal
  // gets the same maximum drain window, without keeping a clean process alive.
  const shutdownTimeout = startupTimeout || setTimeout(() => {
    logger.error('Server shutdown exceeded 30 seconds');
    process.exit(Number(process.exitCode) || 1);
  }, 30000);
  shutdownTimeout.unref();
  const httpClosed = new Promise((resolve, reject) => {
    server.close(error => {
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
      else resolve();
    });
    if (fatal) server.closeAllConnections();
    else server.closeIdleConnections();
  });
  const socketsClosed = Promise.resolve().then(() =>
    wsServerV2 ? wsServerV2.shutdown() : wsServer?.io?.close()
  );
  try {
    const results = await Promise.allSettled([httpClosed, socketsClosed, drainScheduledWork()]);
    for (const result of results) {
      if (result.status === 'rejected') {
        logger.error('Failed to drain server work', { type: result.reason?.name });
      }
    }
  } finally {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => require('./services/queue').shutdownQueues()),
      Promise.resolve().then(() => cache.close()),
      Promise.resolve().then(() => mongoDb.close()),
      Promise.resolve().then(() => sentry.flush(2000)),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        logger.error('Failed to close a server dependency', { type: result.reason?.name });
      }
    }
  }
  if (!startupTimeout) {
    // Normal shutdown may still have legacy scheduled timers. Exit only once
    // after the shared drain, with any fatal code that arrived during cleanup.
    clearTimeout(shutdownTimeout);
    process.exit(Number(process.exitCode) || 0);
  }
}

/**
 * Initialize all services and start the server
 * This ensures proper startup and health checks before accepting requests
 * Includes 30 second startup timeout to prevent hanging
 */
function startServer() {
  // Set startup timeout to prevent hanging
  const startupTimeout = setTimeout(() => {
    logger.error('');
    logger.error('='.repeat(60));
    logger.error('❌ STARTUP TIMEOUT');
    logger.error('='.repeat(60));
    logger.error('Server startup or database rollback took longer than 30 seconds');
    logger.error('This usually indicates:');
    logger.error('  - Database connection hanging');
    logger.error('  - Email service not responding');
    logger.error('  - Network connectivity issues');
    logger.error('');
    logger.error('Check your configuration and try again.');
    logger.error('='.repeat(60));
    process.exit(1);
  }, 30000); // 30 seconds
  startupWatchdog = startupTimeout;

  try {
    logger.info('='.repeat(60));
    logger.info(`Event-Flow.co.uk ${APP_VERSION} - Starting Server`);
    logger.info('='.repeat(60));
    logger.info('');

    // 1. Validate critical environment variables
    logger.info('📋 Checking configuration...');
    const baseUrl = resolveBaseUrl();
    logger.info(`   BASE_URL: ${baseUrl}`);
    logger.info(`   NODE_ENV: ${process.env.NODE_ENV || 'development'}`);
    logger.info(`   PORT: ${PORT}`);

    if (isProduction && baseUrl.includes('localhost')) {
      logger.warn('⚠️  Warning: BASE_URL points to localhost in production');
      logger.warn('   Set BASE_URL to your actual domain (e.g., https://event-flow.co.uk)');
    }

    const missingCriticalConfig = getMissingCriticalProductionConfig(baseUrl);
    const allowDegradedStartup = process.env.ALLOW_DEGRADED_STARTUP === 'true';

    // In production, ALLOW_DEGRADED_STARTUP must never be set — it bypasses critical safety checks.
    if (isProduction && allowDegradedStartup) {
      logger.error('');
      logger.error('❌ ALLOW_DEGRADED_STARTUP=true is not permitted in production.');
      logger.error('   Remove this environment variable before deploying.');
      throw new Error('Unsafe degraded startup in production');
    }

    if (missingCriticalConfig.length > 0) {
      logger.error('');
      logger.error('❌ CRITICAL PRODUCTION CONFIGURATION MISSING');
      logger.error(`   Missing/invalid: ${missingCriticalConfig.join(', ')}`);
      logger.error('   Set the required environment variables and restart.');
      if (!allowDegradedStartup) {
        throw new Error('Critical production configuration missing');
      }
      logger.warn(
        '   ALLOW_DEGRADED_STARTUP enabled; continuing with degraded startup (dev/test only).'
      );
    }

    // Fail before any listener or background startup for malformed privilege configuration.
    logger.info('');
    logger.info('🔐 Validating admin authentication configuration...');
    const domainAdmin = require('./middleware/domain-admin');

    // Validate ADMIN_DOMAINS format
    const domainsValidation = domainAdmin.validateAdminDomainsFormat();
    if (!domainsValidation.valid) {
      logger.error('');
      logger.error('❌ CRITICAL: Invalid ADMIN_DOMAINS configuration');
      logger.error(`   ${domainsValidation.error}`);
      logger.error('');
      logger.error('Fix the ADMIN_DOMAINS environment variable and restart.');
      throw new Error('Invalid ADMIN_DOMAINS configuration');
    }

    // Log admin configuration
    domainAdmin.logAdminAuthConfig();

    // 2. Pre-flight database validation (before initialization)
    logger.info('');
    logger.info('🔌 Validating database configuration...');

    // Check if MongoDB is configured and validate the URI format
    if (process.env.MONGODB_URI) {
      logger.info('   MongoDB URI detected - validating format...');

      // The validation will happen in db.js getConnectionUri(), but we can provide
      // early feedback here if we detect obvious issues
      const uri = process.env.MONGODB_URI;

      if (!uri.startsWith('mongodb://') && !uri.startsWith('mongodb+srv://')) {
        logger.error('');
        logger.error('❌ INVALID MONGODB_URI FORMAT');
        logger.error('   Your connection string must start with:');
        logger.error('   • mongodb:// or mongodb+srv://');
        logger.error('');
        logger.error('   Current value starts with:', `${uri.substring(0, 10)}...`);
        logger.error('');
        logger.error('📚 Setup guide: See MONGODB_SETUP_SIMPLE.md');
        logger.error('');
        throw new Error('Invalid database connection URI format');
      }

      // Basic check for obvious placeholder values (detailed validation in db.js)
      const uriHasPlaceholder =
        uri.includes('username:password') ||
        uri.includes('your-') ||
        uri.includes('YourCluster') ||
        uri.includes('<password>') ||
        uri.includes('<username>');

      if (uriHasPlaceholder) {
        logger.error('');
        logger.error('❌ MONGODB_URI CONTAINS PLACEHOLDER VALUES');
        logger.error(
          '   You must replace the example values with your actual MongoDB credentials.'
        );
        logger.error('');
        logger.error('   Current MONGODB_URI contains placeholder text that needs to be replaced.');
        logger.error('');
        logger.error('📚 Step-by-step setup guide: MONGODB_SETUP_SIMPLE.md');
        logger.error('   Get your real connection string from: https://cloud.mongodb.com/');
        logger.error('');
        throw new Error('Database connection URI contains placeholder values');
      }

      logger.info('   ✅ MongoDB URI format looks valid');
    }

    // 3. Start the server IMMEDIATELY (before database initialization)
    // This ensures Railway healthchecks can reach /api/health without waiting for database
    logger.info('');
    logger.info('🚀 Starting server...');

    server.listen(PORT, '0.0.0.0', () => {
      logger.info('');
      logger.info('='.repeat(60));
      logger.info('✅ HTTP listener started');
      logger.info('='.repeat(60));
      logger.info(`   Server: http://0.0.0.0:${PORT}`);
      logger.info(`   Local:  http://localhost:${PORT}`);
      if (!baseUrl.includes('localhost')) {
        logger.info(`   Public: ${baseUrl}`);
      }
      logger.info(`   Health: ${baseUrl}/api/health`);
      logger.info(`   Docs:   ${baseUrl}/api-docs`);
      logger.info('='.repeat(60));
      logger.info('');

      // Log WebSocket status based on mode
      if (WEBSOCKET_MODE === 'v1' && wsServer) {
        logger.info('✅ WebSocket v1 (legacy) initialized for real-time notifications');
      } else if (WEBSOCKET_MODE === 'v2') {
        logger.info('✅ WebSocket v2 (modern) will initialize after database connection');
      } else if (WEBSOCKET_MODE === 'off') {
        logger.info('⚠️  WebSocket disabled (WEBSOCKET_MODE=off) - real-time features unavailable');
      } else {
        logger.info('⚠️  WebSocket server not available - real-time features disabled');
      }

      logger.info('Server is now accepting requests');
      logger.info('');
      logger.info('🔌 Database initialization running in background...');
    });

    // 4. Initialize database connection in background (non-blocking)
    // This allows the server to respond to healthchecks while database initializes
    // Note: In production, the app will exit if MongoDB is not properly configured
    (async () => {
      const requiredDatabase =
        isProduction ||
        Boolean(process.env.DATABASE_URL) ||
        process.env.NOWTRADES_PRIVATE_DEMO === 'true' ||
        process.env.NOWTRADES_LOCAL_ACCEPTANCE === 'true';
      databaseStartupPending = true;
      try {
        logger.info('   Connecting to database...');
        await dbUnified.initializeDatabase();
        if (requiredDatabase) {
          const dbStatus = await dbUnified.getStatus();
          // 'mongodb' is the existing compatibility label, not the physical engine.
          if (dbStatus.backend !== 'mongodb' || dbStatus.engine !== 'postgresql' || !dbStatus.connected) {
            throw new Error('Required PostgreSQL connection is not ready');
          }
          logger.info('   ✅ PostgreSQL configured and connected');
        }
      } catch (error) {
        if (requiredDatabase) {
          logger.error('Required PostgreSQL startup failed; closing the server', {
            type: error.code || error.name,
          });
          await requestServerShutdown(1, startupTimeout);
          return;
        }
        logger.warn('Optional development database unavailable; continuing without it', {
          type: error.code || error.name,
        });
      } finally {
        databaseStartupPending = false;
      }
      if (shutdownPromise) return;
      clearTimeout(startupTimeout);

      try {
        // Initialize WebSocket v2 with MongoDB
        try {
          const db = await mongoDb.getDb();
          if (shutdownPromise) return;
          initializeWebSocketV2(db);
        } catch {
          logger.warn('   ⚠️  WebSocket v2 initialization deferred (database not available yet)');
        }

        if (shutdownPromise) return;
        // Create database indexes for query optimization
        logger.info('');
        logger.info('🔍 Creating database indexes...');
        try {
          await addDatabaseIndexes();
          logger.info('   ✅ Database indexes created');
        } catch (indexError) {
          logger.warn('   ⚠️  Could not create all database indexes:', indexError.message);
          logger.warn('   Server will continue running, but queries may be slower');
        }

        if (shutdownPromise) return;
        // Messenger v4 indexes (conversations_v4, chat_messages_v4).
        // These collections are not part of the legacy `addDatabaseIndexes`
        // sweep and would otherwise go un-indexed until a deployment happens
        // to touch them manually — causing collection scans for every
        // messenger query in a fresh environment.
        try {
          const db = await mongoDb.getDb();
          if (shutdownPromise) return;
          const {
            createConversationV4Indexes,
            createChatMessagesV4Indexes,
          } = require('./models/ConversationV4');
          await createConversationV4Indexes(db);
          if (shutdownPromise) return;
          await createChatMessagesV4Indexes(db);
          logger.info('   ✅ Messenger v4 indexes created');
        } catch (v4IndexError) {
          logger.warn('   ⚠️  Could not create Messenger v4 indexes:', v4IndexError.message);
          logger.warn('   Messenger queries may be slower until this is resolved');
        }

        if (shutdownPromise) return;
        // EventFlow Community indexes and the idempotent category seed. Seeding
        // only ever adds missing categories — it never creates users, discussions
        // or replies, so no synthetic content can reach production.
        // UK location page indexes. Kept separate from the community bootstrap
        // so a failure in one does not hide the other.
        try {
          await require('./services/locationIndexes.service').ensureIndexes();
          logger.info('   ✅ Location page indexes created');
        } catch (locationIndexError) {
          logger.warn('   ⚠️  Could not create location indexes:', locationIndexError.message);
        }

        if (shutdownPromise) return;
        try {
          await require('./services/communityIndexes.service').ensureIndexes();
          if (shutdownPromise) return;
          const seedResult = await require('./services/community.service').seedCategories();
          logger.info(
            `   ✅ Community ready (${seedResult.created} categories seeded, ${seedResult.existing} already present)`
          );
        } catch (communityError) {
          logger.warn('   ⚠️  Could not initialise the community:', communityError.message);
        }

        if (shutdownPromise) return;
        // Auto-migrate v1 threads and messages to MongoDB (if needed)
        // DEPRECATED: This migration is from the v1→MongoDB transition.
        // It is disabled by default. Set LEGACY_STARTUP_MIGRATION=true to re-enable.
        setImmediate(async () => {
          if (shutdownPromise) return;
          if (process.env.LEGACY_STARTUP_MIGRATION !== 'true') {
            // Migration has been completed; skip unless explicitly re-enabled.
            return;
          }

          logger.warn(
            '⚠️  [DEPRECATED] Running legacy v1→MongoDB startup migration ' +
              '(LEGACY_STARTUP_MIGRATION=true). ' +
              'Disable by removing this env var once migration is complete.'
          );

          try {
            logger.info('');
            logger.info('🔄 Checking for v1 threads to migrate to MongoDB...');

            const dbStatus = await dbUnified.getStatus();
            if (dbStatus.backend !== 'mongodb') {
              logger.info('   ⏭️  Skipping migration (not using MongoDB)');
              return;
            }

            const db = await mongoDb.getDb();
            if (shutdownPromise) return;
            const threadsCollection = db.collection('threads');
            const messagesCollection = db.collection('messages');

            // Read all threads from local storage
            const localThreads = store.read('threads') || [];
            let migratedThreads = 0;

            for (const thread of localThreads) {
              if (!thread.id) {
                continue;
              }

              // Check if thread already exists in MongoDB
              const exists = await threadsCollection.findOne({ id: thread.id });
              if (shutdownPromise) return;
              if (exists) {
                continue;
              }

              // Synthesize participants array for v2 compatibility
              const participants = [];
              if (thread.customerId) {
                participants.push(thread.customerId);
              }
              if (thread.recipientId && !participants.includes(thread.recipientId)) {
                participants.push(thread.recipientId);
              }
              const cleanParticipants = participants.filter(Boolean);

              // Insert thread with participants array
              const threadDoc = {
                ...thread,
                participants: cleanParticipants,
                status: thread.status || 'open',
              };

              await threadsCollection.insertOne(threadDoc);
              migratedThreads++;
            }

            // Read all messages from local storage
            const localMessages = store.read('messages') || [];
            let migratedMessages = 0;

            for (const message of localMessages) {
              if (!message.id) {
                continue;
              }

              // Check if message already exists in MongoDB
              const exists = await messagesCollection.findOne({ id: message.id });
              if (shutdownPromise) return;
              if (exists) {
                continue;
              }

              // Transform message with v2 field aliases
              const messageDoc = {
                ...message,
                senderId: message.senderId || message.fromUserId,
                content: message.content || message.text,
                sentAt: message.sentAt || message.createdAt,
                readBy: message.readBy || [],
                status: message.status || 'sent',
              };

              await messagesCollection.insertOne(messageDoc);
              migratedMessages++;
            }

            if (migratedThreads > 0 || migratedMessages > 0) {
              logger.info(
                `   ✅ Migrated ${migratedThreads} threads and ${migratedMessages} messages to MongoDB`
              );
            } else {
              logger.info('   ✅ No v1 threads to migrate (all up to date)');
            }
          } catch (error) {
            // Log error but don't block server startup
            logger.error('   ⚠️  Auto-migration failed (non-fatal):', error.message);
          }
        });

        if (shutdownPromise) return;
        // Profile-view events written before they had an expiry get one, in the background and in
        // small batches (utils/profileViewRetention.js). Idempotent; repeats at most weekly.
        // PROFILE_VIEW_RETENTION_BACKFILL=off disables it, =force ignores the completion record.
        require('./utils/profileViewRetention').startProfileViewExpiryBackfill();

        // 4a. Seed database with initial data
        logger.info('');
        logger.info('📊 Seeding database...');
        await seed({
          skipIfExists: isProduction,
          seedUsers: true,
          seedSuppliers: !isProduction,
          seedPackages: !isProduction,
          autoMigrateFromLocal: false, // Deployment never imports filesystem data automatically.
        });
        logger.info('   ✅ Database seeding complete');

        if (shutdownPromise) return;
        // 4a-2. Initialize default badge definitions
        try {
          const badgeManagement = require('./utils/badgeManagement');
          await badgeManagement.initializeDefaultBadges();
          if (shutdownPromise) return;
          logger.info('   ✅ Badge definitions initialized');

          // 4a-3. Schedule periodic badge evaluation
          const BADGE_EVAL_INTERVAL =
            (parseInt(process.env.BADGE_EVAL_INTERVAL_HOURS, 10) || 24) * 60 * 60 * 1000;
          badgeEvaluationTimer = setInterval(() => {
            if (shutdownPromise) return;
            const run = Promise.resolve()
              .then(() => badgeManagement.evaluateAllSupplierBadges())
              .then(results => logger.info('Scheduled badge evaluation complete:', results))
              .catch(error => logger.error('Scheduled badge evaluation failed:', error));
            runningBadgeEvaluations.add(run);
            void run.then(
              () => runningBadgeEvaluations.delete(run),
              () => runningBadgeEvaluations.delete(run)
            );
          }, BADGE_EVAL_INTERVAL);
          logger.info(
            `   ✅ Badge evaluation scheduled every ${process.env.BADGE_EVAL_INTERVAL_HOURS || 24}h`
          );
        } catch (badgeInitError) {
          logger.warn('   ⚠️  Badge initialization failed:', badgeInitError.message);
        }

        if (shutdownPromise) return;
        // Check owner password in production
        if (process.env.NODE_ENV === 'production') {
          const ownerPassword = process.env.OWNER_PASSWORD;
          if (!ownerPassword || ownerPassword === 'Admin123!') {
            logger.info(
              '   ℹ️  OWNER_PASSWORD not set (only required when bootstrapping owner account).'
            );
          } else {
            logger.info('   ✅ Owner password configured');
          }
        }

        logger.info('   ✅ Admin authentication configuration valid');

        // 4c. Initialize Date Management Service
        logger.info('');
        logger.info('📅 Initializing Date Management Service...');
        try {
          const DateManagementService = require('./services/dateManagementService');
          const dateService = new DateManagementService(dbUnified, logger);

          // Schedule monthly review reminders. These checks never change the
          // dates shown on a policy.
          const scheduleResult = dateService.scheduleMonthlyUpdate();

          // Make available to routes via app.locals
          app.locals.dateService = dateService;

          logger.info('   ✅ Date Management Service initialized');
          logger.info(`   ✅ Monthly checks scheduled: ${scheduleResult.scheduled ? 'Yes' : 'No'}`);
          if (scheduleResult.nextRun) {
            logger.info(`   ⏰ Next scheduled check: ${scheduleResult.nextRun.toISOString()}`);
          }
        } catch (dateServiceError) {
          logger.warn(
            '   ⚠️  Date Management Service failed to initialize:',
            dateServiceError.message
          );
          logger.warn('   Date automation features will not be available');
        }

        startContentReviewScheduler();
        startNotificationCleanupScheduler();

        // 4d. Initialize System Check Scheduler
        logger.info('');
        logger.info('🩺 Initializing System Check Scheduler...');
        try {
          const { scheduleChecks } = require('./services/systemCheckService');
          const scheduleResult = scheduleChecks();

          if (scheduleResult.scheduled) {
            logger.info('   ✅ System checks scheduled');
            logger.info(`   ✅ Cron: ${scheduleResult.cronExpr}`);
            if (scheduleResult.nextRun) {
              logger.info(`   ⏰ Next run: ${scheduleResult.nextRun.toISOString()}`);
            }
          } else {
            logger.info('   ℹ️  System checks scheduler disabled');
            logger.info('   Set SYSTEM_CHECKS_ENABLED=true to enable');
          }
        } catch (scsErr) {
          logger.warn('   ⚠️  System Check Scheduler failed to initialize:', scsErr.message);
          logger.warn('   Daily system checks will not run automatically');
        }

        // 4e. Initialize Action Prompt Scheduler
        logger.info('');
        logger.info('📬 Initializing Action Prompt Scheduler...');
        try {
          const { scheduleActionPrompts } = require('./services/actionPromptScheduler');
          const apResult = scheduleActionPrompts();

          if (apResult.scheduled) {
            logger.info('   ✅ Action prompt emails scheduled');
            logger.info(`   ✅ Cron: ${apResult.cronExpr}`);
            if (apResult.nextRun) {
              logger.info(`   ⏰ Next run: ${apResult.nextRun.toISOString()}`);
            }
          } else {
            logger.info('   ℹ️  Action prompt scheduler disabled');
            logger.info('   Set ACTION_PROMPTS_ENABLED=true to enable');
          }
        } catch (apErr) {
          logger.warn('   ⚠️  Action Prompt Scheduler failed to initialize:', apErr.message);
          logger.warn('   Automated action-prompt emails will not run');
        }

        // 4f. Initialize Location Auto-Publish Scheduler
        try {
          require('./services/locationAutoPublish.service').logSchedulerStartup();
        } catch (lapErr) {
          logger.warn(
            '   ⚠️  Location Auto-Publish Scheduler failed to initialize:',
            lapErr.message
          );
        }

        // 4g. Initialize Community Digest Scheduler
        try {
          require('./services/communityDigest.service').logSchedulerStartup();
        } catch (cdErr) {
          logger.warn('   ⚠️  Community Digest Scheduler failed to initialize:', cdErr.message);
        }

        // 4h. Initialize Email Verification Reminder Scheduler
        try {
          const result = require('./services/emailVerificationReminderScheduler').start();
          logger.info(
            `   ✅ Verification reminder emails scheduled: ${result.scheduled ? 'Yes' : 'No'}`
          );
        } catch (vrErr) {
          logger.warn(
            '   ⚠️  Verification Reminder Scheduler failed to initialize:',
            vrErr.message
          );
        }

        // 4i. Initialize Customer Browse-Supplier Nudge Scheduler
        try {
          const result = require('./services/customerBrowseNudgeScheduler').start();
          logger.info(`   ✅ Browse-supplier nudges scheduled: ${result.scheduled ? 'Yes' : 'No'}`);
        } catch (bnErr) {
          logger.warn('   ⚠️  Browse-Nudge Scheduler failed to initialize:', bnErr.message);
        }

        // 4j. Initialize Newsletter Cadence Scheduler
        try {
          const result = require('./services/newsletterCadenceScheduler').start();
          logger.info(
            `   ✅ Newsletter cadence checks scheduled: ${result.scheduled ? 'Yes' : 'No'}`
          );
        } catch (ncErr) {
          logger.warn('   ⚠️  Newsletter Cadence Scheduler failed to initialize:', ncErr.message);
        }

        // 4k. Initialize Review Request Maintenance Scheduler
        startReviewRequestMaintenanceScheduler();
      } catch (error) {
        logger.error('Background service initialization failed', {
          type: error.code || error.name,
        });
      }

      // 5. Check email service
      logger.info('');
      logger.info('📧 Checking email configuration...');
      if (EMAIL_ENABLED) {
        if (postmark.isPostmarkEnabled()) {
          const postmarkStatus = postmark.getPostmarkStatus();
          logger.info(`   ✅ Email: Postmark configured (${postmarkStatus.domain})`);
          logger.info('   ✅ Postmark ready to send emails');
        } else {
          logger.warn('   ⚠️  Email enabled but Postmark not configured');
          logger.warn('   Set POSTMARK_API_KEY and POSTMARK_FROM in your .env file');
          logger.warn('   Emails will be saved to /outbox folder instead');
        }
      } else {
        logger.info('   ℹ️  Email disabled (EMAIL_ENABLED=false)');
        logger.info('   Emails will be saved to /outbox folder');
      }

      // 6. Check optional services
      logger.info('');
      logger.info('🔧 Checking optional services...');
      logIntegrationStartupSummary();
      if (STRIPE_ENABLED) {
        logger.info('   ✅ Stripe: Configured');
      } else {
        logger.info('   ℹ️  Stripe: Not configured (optional)');
      }

      if (AI_ENABLED) {
        logger.info('   ✅ OpenAI: Configured');
      } else {
        logger.info('   ℹ️  OpenAI: Not configured (optional)');
      }

      // Check Pexels API configuration
      const { getPexelsService } = require('./utils/pexels-service');
      const pexels = getPexelsService();
      if (pexels.isConfigured()) {
        logger.info('   ✅ Pexels API: Configured');
        logger.info('   Use admin settings to test connection and enable dynamic collage');
      } else {
        logger.info('   ℹ️  Pexels API: Not configured (optional)');
        logger.info('   Set PEXELS_API_KEY to enable stock photo integration');
      }

      logger.info('');
      logger.info('🎉 Background initialization complete!');
    })();
  } catch (error) {
    logger.error('');
    logger.error('='.repeat(60));
    logger.error('❌ STARTUP FAILED');
    logger.error('='.repeat(60));
    logger.error(`Error: ${logSafe(error.message)}`);
    logger.error('');
    logger.error('Please fix the configuration issues and try again.');
    logger.error('See the documentation for setup instructions.');
    logger.error('='.repeat(60));
    void requestServerShutdown(1, startupTimeout);
  }
}

// Export the app for testing (without starting the server)
module.exports = app;
// Also expose selected startup helpers so tests can exercise their
// try/catch and logging paths without invoking the full startServer() flow.
module.exports.startNotificationCleanupScheduler = startNotificationCleanupScheduler;
module.exports.startReviewRequestMaintenanceScheduler = startReviewRequestMaintenanceScheduler;

// Only start the server if this file is run directly (not imported by tests)
if (require.main === module) {
  startServer();
}

// Global error handlers
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
  sentry.captureException(reason);
});

process.on('uncaughtException', error => {
  logger.error('Uncaught exception during server operation', { type: error?.name || typeof error });
  sentry.captureException(error);
  void requestServerShutdown(1, databaseStartupPending ? startupWatchdog : undefined);
});

// Use the same promise as startup rollback. If a signal interrupts an
// unverified database boot, it is not a successful server start.
function handleServerSignal(signal) {
  logger.info(`${signal} signal received: closing HTTP server`);
  const interruptedStartup = databaseStartupPending;
  void requestServerShutdown(
    Number(interruptedStartup),
    interruptedStartup ? startupWatchdog : undefined
  );
}

process.on('SIGTERM', handleServerSignal.bind(null, 'SIGTERM'));
process.on('SIGINT', handleServerSignal.bind(null, 'SIGINT'));
