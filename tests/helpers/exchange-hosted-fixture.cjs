'use strict';

// Test-only hosted gateway equivalent. Browser requests to the reserved .invalid
// HTTPS origin are intercepted to an isolated loopback HTTP listener. Real
// page/router/session/CSRF code executes behind synthetic gateway markers. The
// identity lookup and password/OTP challenge are fixtures; the existing
// PostgreSQL real-app suite independently covers genuine authentication.
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const path = require('node:path');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const speakeasy = require('speakeasy');
const { once } = require('node:events');

const root = path.resolve(__dirname, '../..');
const publicDir = path.join(root, 'public');
const origin = 'https://exchange-hosted-test.example.invalid';
const host = new URL(origin).host;
const secret = 'fixture-hosted-exchange-isolated-jwt-not-a-deployment-secret-782';
const password = 'SyntheticHosted42!password';
const api = '/api/exchange/v1';
const scopeList = [
  'verify',
  'match',
  'review',
  'escrow',
  'support',
  'audit',
  'rules',
  'access',
  'finance',
];
const reviewerIds = {
  'review-one': 'exchange-hosted-reviewer-one-v1',
  'review-two': 'exchange-hosted-reviewer-two-v1',
};

async function hostedFixture() {
  const values = {
    NODE_ENV: 'development',
    NOWTRADES_PRIVATE_DEMO: 'true',
    EXCHANGE_MODE: 'sandbox',
    EXCHANGE_HOSTED_PREVIEW: 'true',
    EXCHANGE_LOCAL_PREVIEW: undefined,
    EXCHANGE_SIMULATOR: 'disabled',
    EXCHANGE_HOSTED_ORIGIN: origin,
    BASE_URL: origin,
    CANONICAL_BASE_URL: origin,
    JWT_SECRET: secret,
    DEMO_JWT_SECRET: secret,
    TRUST_PROXY: 'true',
    MONGODB_URI: undefined,
    MONGODB_LOCAL_URI: undefined,
    EXCHANGE_HOSTED_DATABASE_URL:
      'postgresql://fixture_preview:fictional@preview-db.example.invalid:5432/nowtrades_exchange_preview?sslmode=require',
    DATABASE_URL:
      'postgresql://fixture_site:fictional@site-db.example.invalid:5432/nowtrades_site_staging?sslmode=require',
    EXCHANGE_SANDBOX_USER_IDS: 'buyer,seller,non-synthetic',
    EXCHANGE_ADMIN_USER_IDS: Object.values(reviewerIds).join(','),
    EXCHANGE_ADMIN_SCOPES: JSON.stringify(
      Object.fromEntries(Object.values(reviewerIds).map(id => [id, scopeList]))
    ),
    EMAIL_ENABLED: 'false',
    WEBSOCKET_MODE: 'off',
  };
  for (const key of Object.keys(process.env)) {
    if (
      /^(POSTMARK_|STRIPE_|OPENAI_|PEXELS_|SENTRY_|GOOGLE_|FACEBOOK_|APPLE_|REDIS_|AWS_)/u.test(key)
    ) {
      values[key] = undefined;
    }
  }
  const previous = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  const configure = overrides => {
    for (const [key, value] of Object.entries({ ...values, ...overrides })) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };

  const users = new Map(
    ['buyer', 'seller', 'ordinary', 'non-synthetic', 'site-admin', 'review-one', 'review-two'].map(
      id => [
        id,
        {
          id: reviewerIds[id] || id,
          email: `${id}@exchange-test.example.invalid`,
          role: id.startsWith('review-') || id === 'site-admin' ? 'admin' : 'customer',
          verified: true,
          twoFactorEnabled: true,
          exchangeHostedPreviewOnly: !['non-synthetic', 'site-admin'].includes(id),
          secret: speakeasy.generateSecret({ length: 20 }).base32,
        },
      ]
    )
  );
  const userById = id => [...users.values()].find(user => user.id === id);
  const databasePath = require.resolve('../../db-unified');
  const originalModule = require.cache[databasePath];
  let lookups = 0;
  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: {
      async findOne(collection, query) {
        if (collection !== 'users') {
          throw new Error('Unexpected fixture database collection');
        }
        lookups += 1;
        return userById(query.id) || [...users.values()].find(u => u.email === query.email) || null;
      },
    },
  };

  // The memory store factory is deliberately restricted to test mode.
  configure({ NODE_ENV: 'test' });
  const memory = require('../../services/exchange/store').createMemoryStore();
  configure({});
  const { createExchangeRouter } = require('../../routes/exchange');
  const { exchangePageBoundary } = require('../../middleware/exchangePages');
  const { exchangeHostedReviewerBoundary } = require('../../middleware/exchangeHostedReviewer');
  const { getUserFromCookie } = require('../../middleware/auth');
  const { csrfProtection, getToken } = require('../../middleware/csrf');
  const { enforcePreviewResponse } = require('../../scripts/nowtrades-preview-response.cjs');
  const { execute, parseCommand } = require('../../services/exchange/service');
  const { SCHEME_RULE } = require('../../lib/exchange-domain');
  const now = '2026-12-27T12:00:00.000Z';
  const identity = id => ({
    id: users.get(id).id,
    email: users.get(id).email,
    isStaff: users.get(id).role === 'admin',
    scopes: users.get(id).role === 'admin' ? scopeList : [],
    mfa: true,
  });
  const command = async (id, type, payload) =>
    (
      await memory.change(data =>
        execute(data, identity(id), parseCommand({ type, payload, requestId: randomUUID() }), now)
      )
    ).result;
  const organisations = {};
  for (const side of ['buyer', 'seller']) {
    organisations[side] = (
      await command(side, 'APPLY_ORG', {
        legalName: `Synthetic Hosted ${side} organisation`,
        registryId: `SIM-HOSTED-${side.toUpperCase()}`,
        eligibility: side === 'buyer' ? 'participant' : 'certificateHolder',
        companyNumber: 'SIM-COMP',
        country: 'United Kingdom',
        contactEmail: users.get(side).email,
        representative: 'Synthetic Representative',
        jobTitle: 'Compliance officer',
        evidenceRef: 'SIM-HOSTED-EVIDENCE',
        privacyConsent: true,
      })
    ).id;
    await command('review-one', 'SUBMIT_ORG_REVIEW', {
      orgId: organisations[side],
      reference: 'SIM-HOSTED-REVIEW',
      notes: 'Synthetic review only.',
      legalChecked: true,
      eligibilityChecked: true,
      authorityChecked: true,
    });
    await command('review-two', 'VERIFY_ORG', {
      orgId: organisations[side],
      approved: true,
      reference: 'SIM-HOSTED-DECISION',
    });
  }
  const schemeYear = SCHEME_RULE.schemeYear;
  await command('review-one', 'VERIFY_HOLDING', {
    orgId: organisations.seller,
    schemeYear,
    quantityHalfUnits: 2000,
    reference: 'SIM-HOSTED-HOLDING',
  });
  const terms = { schemeYear, quantityHalfUnits: 2000, minLotHalfUnits: 1, unitPricePence: 30000 };
  const buyOrderId = (await command('buyer', 'CREATE_ORDER', { ...terms, side: 'buy' })).id;
  const sellOrderId = (await command('seller', 'CREATE_ORDER', { ...terms, side: 'sell' })).id;
  const dealId = (
    await command('review-one', 'MATCH', {
      buyOrderId,
      sellOrderId,
      quantityHalfUnits: 2000,
      unitPricePence: 30000,
      escrowFeePence: 59232,
    })
  ).id;

  const state = {
    gateway: true,
    ready: true,
    storeReady: true,
    reads: 0,
    changes: 0,
    ordinaryAccess: 0,
  };
  const store = {
    read() {
      state.reads += 1;
      return memory.read();
    },
    change(transform) {
      state.changes += 1;
      return memory.change(transform);
    },
  };
  // The production router must select the dedicated hosted-store path, never
  // the ordinary application store. This fixture replaces that one boundary
  // only; the separate disposable PostgreSQL suite checks real CAS storage.
  const hostedStorePath = require.resolve('../../services/exchange/hosted-store');
  const originalHostedModule = require.cache[hostedStorePath];
  require.cache[hostedStorePath] = {
    id: hostedStorePath,
    filename: hostedStorePath,
    loaded: true,
    exports: { hostedStoreReady: () => state.storeReady, createHostedStore: () => store },
  };
  const ordinaryStore = {
    read() {
      state.ordinaryAccess += 1;
      throw new Error('Ordinary store accessed by hosted preview');
    },
    change() {
      state.ordinaryAccess += 1;
      throw new Error('Ordinary store accessed by hosted preview');
    },
  };
  const token = (id, extra = {}) =>
    jwt.sign(
      {
        id: users.get(id).id,
        role: users.get(id).role,
        email: users.get(id).email,
        amr: ['otp'],
        auth_time: Math.floor(Date.now() / 1000),
        auth_time_ms: Date.now(),
        ...extra,
      },
      secret,
      { expiresIn: '1h' }
    );
  const challenges = new Map();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use((req, res, next) => {
    // Only fixtures create server-side markers; no request header can set them.
    req.privateDemoAuthorized = state.gateway;
    req.exchangeHostedPreviewReady = state.ready;
    enforcePreviewResponse(res);
    next();
  });
  app.use(cookieParser());
  app.use(exchangeHostedReviewerBoundary());
  app.use(express.json({ limit: '64kb' }));
  app.use(exchangePageBoundary());
  app.use(api, createExchangeRouter({ store: ordinaryStore, now: () => now }));
  app.get('/api/v1/auth/me', (req, res) => {
    const claims = getUserFromCookie(req);
    const user = claims && userById(claims.id);
    if (!user) {
      return res.status(401).json({ user: null });
    }
    return res.json({
      user: { id: user.id, email: user.email, role: user.role, verified: user.verified },
    });
  });
  app.get('/api/v1/csrf-token', (req, res) => res.json({ csrfToken: getToken(req, res) }));
  app.post('/api/v1/auth/login', (req, res) => {
    const user = [...users.values()].find(u => u.email === req.body.email);
    if (!user || req.body.password !== password) {
      return res.status(401).json({ error: 'Invalid synthetic credentials' });
    }
    const tempToken = randomUUID();
    challenges.set(tempToken, user.id);
    return res.json({ ok: false, requires2FA: true, tempToken });
  });
  app.post('/api/v1/auth/login-2fa', csrfProtection, (req, res) => {
    const user = userById(challenges.get(req.body.tempToken));
    if (
      !user ||
      !speakeasy.totp.verify({
        secret: user.secret,
        encoding: 'base32',
        token: req.body.token,
        window: 1,
      })
    ) {
      return res.status(401).json({ error: 'Invalid synthetic authenticator code' });
    }
    challenges.delete(req.body.tempToken);
    return res
      .cookie('token', token([...users.keys()].find(key => users.get(key) === user)), {
        secure: true,
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
      })
      .json({ ok: true, user: { id: user.id, role: user.role, email: user.email } });
  });
  app.post('/api/v1/auth/logout', csrfProtection, (_req, res) =>
    res.clearCookie('token', { secure: true, path: '/' }).json({ ok: true })
  );
  // Sentinel ordinary admin routes would otherwise accept any real admin
  // session. They prove the actual reserved-reviewer middleware refuses
  // general-site authority, not just an unmounted route's 404.
  const ordinaryAdmin = (req, res) => {
    const claims = getUserFromCookie(req);
    return userById(claims?.id)?.role === 'admin'
      ? res.json({ ordinaryAdmin: true })
      : res.status(403).json({ ordinaryAdmin: false });
  };
  app.get(['/admin', '/admin.html', '/admin-users', '/api/v1/admin/status'], ordinaryAdmin);
  app.post('/api/v1/admin/status', ordinaryAdmin);
  for (const [route, filename] of [
    ['/', 'index.html'],
    ['/auth', 'auth.html'],
    ['/suppliers', 'suppliers.html'],
    ['/marketplace', 'marketplace.html'],
    ['/pricing', 'pricing.html'],
    ['/exchange-info', 'exchange-info.html'],
  ]) {
    app.get(route, (_req, res) => res.sendFile(path.join(publicDir, filename)));
  }
  app.use('/assets', express.static(path.join(publicDir, 'assets')));
  app.use((_req, res) => res.status(404).json({ error: 'No such local fixture route' }));
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({
      code: error.code || 'FIXTURE_FAILURE',
      error: error.status ? error.message : 'Local fixture failed',
    })
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const local = `http://127.0.0.1:${server.address().port}`;

  async function request(endpoint, { id, extra, method = 'GET', headers = {}, body } = {}) {
    if (!endpoint.startsWith('/') || endpoint.startsWith('//')) {
      throw new Error('Only local fixture paths');
    }
    // Node fetch normalises the Host field to its destination. Use a direct
    // loopback HTTP transport to deliberately simulate the exact proxy Host.
    return new Promise((resolve, reject) => {
      const payload = body ? Buffer.from(JSON.stringify(body)) : null;
      const outbound = http.request(
        local + endpoint,
        {
          method,
          headers: {
            Host: host,
            'X-Forwarded-Proto': 'https',
            ...(id ? { Cookie: `token=${token(id, extra)}` } : {}),
            ...(payload
              ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
              : {}),
            ...headers,
          },
          timeout: 10000,
        },
        response => {
          const chunks = [];
          response.on('data', chunk => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: response.statusCode,
              ok: response.statusCode >= 200 && response.statusCode < 300,
              headers: { get: name => response.headers[name.toLowerCase()] },
              json: async () => JSON.parse(text),
              text: async () => text,
            });
          });
        }
      );
      outbound.on('error', reject);
      outbound.on('timeout', () => outbound.destroy(new Error('Local fixture request timed out')));
      outbound.end(payload || undefined);
    });
  }

  async function browserContext(browser, width = 390) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      serviceWorkers: 'block',
    });
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: origin, secure: true },
    ]);
    // Keep interception active until the context is actually closed, so an
    // unfinished page fetch can never escape to an external origin. Closing
    // the fixture disposes context.request responses; that expected local
    // cancellation must not fail the next independently created persona.
    let closing = false;
    const closeContext = context.close.bind(context);
    context.close = options => {
      closing = true;
      return closeContext(options);
    };
    await context.route('**/*', async route => {
      try {
        const url = new URL(route.request().url());
        if (closing || url.origin !== origin) {
          return await route.abort();
        }
        const req = route.request();
        const response = await context.request.fetch(local + url.pathname + url.search, {
          method: req.method(),
          headers: { ...(await req.allHeaders()), Host: host, 'X-Forwarded-Proto': 'https' },
          data: req.postDataBuffer() || undefined,
          maxRedirects: 0,
        });
        // Browser sees the HTTPS reserved origin; no requests ever leave loopback.
        return await route.fulfill({ response });
      } catch (error) {
        if (!closing) {
          throw error;
        }
      }
    });
    if (typeof context.routeWebSocket === 'function') {
      await context.routeWebSocket(/^wss?:\/\//, ws =>
        ws.close({ code: 1008, reason: 'Hosted fixture local-only' })
      );
    }
    return context;
  }

  async function close() {
    await new Promise(resolve => server.close(resolve));
    if (originalModule) {
      require.cache[databasePath] = originalModule;
    } else {
      delete require.cache[databasePath];
    }
    if (originalHostedModule) {
      require.cache[hostedStorePath] = originalHostedModule;
    } else {
      delete require.cache[hostedStorePath];
    }
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
  return {
    origin,
    host,
    api,
    users,
    password,
    token,
    dealId,
    state,
    store: memory,
    lookups: () => lookups,
    configure,
    request,
    browserContext,
    close,
  };
}

module.exports = { hostedFixture };
