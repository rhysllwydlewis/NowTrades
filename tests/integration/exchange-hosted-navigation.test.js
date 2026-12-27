'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../../db-unified', () => ({ findOne: jest.fn() }));
jest.mock('../../services/exchange/hosted-store', () => ({
  hostedStoreReady: jest.fn(),
  createHostedStore: jest.fn(),
}));

const secret = 'isolated-hosted-preview-test-secret-not-a-deployment-key';
const host = 'exchange-staging.example.invalid';
const origin = `https://${host}`;
const base = '/api/exchange/v1';
const config = {
  NODE_ENV: 'development',
  NOWTRADES_PRIVATE_DEMO: 'true',
  EXCHANGE_HOSTED_PREVIEW: 'true',
  EXCHANGE_LOCAL_PREVIEW: 'false',
  EXCHANGE_MODE: 'sandbox',
  EXCHANGE_SIMULATOR: 'disabled',
  EXCHANGE_HOSTED_ORIGIN: origin,
  BASE_URL: origin,
  CANONICAL_BASE_URL: origin,
  EXCHANGE_HOSTED_DATABASE_URL:
    'postgresql://fixture:fixture@db.example.invalid/nowtrades_exchange_preview?sslmode=verify-full',
  DATABASE_URL: 'postgresql://fixture:fixture@db.example.invalid/staging_demo',
  EXCHANGE_SANDBOX_USER_IDS: 'member,ordinary,unverified,restricted',
  EXCHANGE_ADMIN_USER_IDS: 'staff',
  EXCHANGE_ADMIN_SCOPES: '{"staff":["verify","review"]}',
  JWT_SECRET: secret,
  DEMO_JWT_SECRET: secret,
  TRUST_PROXY: 'true',
  EMAIL_ENABLED: 'false',
  WEBSOCKET_MODE: 'off',
};
const providerKeys = [
  'MONGODB_URI',
  'MONGODB_LOCAL_URI',
  ...Object.keys(process.env).filter(key =>
    /^(?:POSTMARK_|STRIPE_|OPENAI_|PEXELS_|SENTRY_|GOOGLE_|FACEBOOK_|APPLE_|REDIS_|AWS_)/u.test(key)
  ),
  'STRIPE_SECRET_KEY',
];
const original = Object.fromEntries(
  [...Object.keys(config), ...providerKeys].map(key => [key, process.env[key]])
);
const account = (id, extra = {}) => ({
  id,
  role: 'customer',
  email: `${id}@example.invalid`,
  verified: true,
  twoFactorEnabled: true,
  exchangeHostedPreviewOnly: true,
  ...extra,
});
const signed = (id, extra = {}) =>
  jwt.sign(
    {
      id,
      role: 'admin',
      email: 'stale@example.invalid',
      amr: ['otp'],
      auth_time: Math.floor(Date.now() / 1000),
      ...extra,
    },
    secret,
    { expiresIn: '1h' }
  );
const users = new Map();
let database, hosted, app, withoutGateway, ordinaryStore, memoryStore, mode;

beforeAll(() => {
  process.env.JWT_SECRET = secret;
  jest.resetModules();
  database = require('../../db-unified');
  hosted = require('../../services/exchange/hosted-store');
  const { createExchangeRouter, getMode } = require('../../routes/exchange');
  const { exchangePageBoundary } = require('../../middleware/exchangePages');
  const { configureCORSMiddleware } = require('../../middleware/security');
  mode = getMode;
  ordinaryStore = {
    read: jest.fn(() => {
      throw Error('Unintended ordinary store');
    }),
    change: jest.fn(),
  };
  const makeApp = gateway => {
    const server = express();
    server.use(configureCORSMiddleware(false));
    server.use(cookieParser());
    if (gateway) {
      server.use((req, _res, next) => {
        req.privateDemoAuthorized = true;
        req.exchangeHostedPreviewReady = true;
        next();
      });
    }
    server.use(exchangePageBoundary());
    server.use(base, createExchangeRouter({ store: ordinaryStore }));
    server.use((_req, res) => res.sendStatus(404));
    return server;
  };
  app = makeApp(true);
  withoutGateway = makeApp(false);
});

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  memoryStore = require('../../services/exchange/store').createMemoryStore();
  hosted.createHostedStore.mockReset().mockReturnValue({
    read: jest.fn(() => memoryStore.read()),
    change: jest.fn(transform => memoryStore.change(transform)),
  });
  // The router retains its selected wrapper; every wrapper delegates to the
  // current test's isolated aggregate and the readiness check runs per request.
  hosted.hostedStoreReady.mockReset().mockReturnValue(true);
  for (const key of providerKeys) {
    delete process.env[key];
  }
  Object.assign(process.env, config);
  users.clear();
  users.set('member', account('member'));
  users.set('staff', account('staff', { role: 'admin' }));
  users.set('ordinary', account('ordinary', { exchangeHostedPreviewOnly: false }));
  users.set('unverified', account('unverified', { verified: false }));
  users.set('restricted', account('restricted', { banned: true }));
  users.set('unlisted', account('unlisted'));
  database.findOne
    .mockReset()
    .mockImplementation(async (_collection, query) => users.get(query.id) || null);
  ordinaryStore.read.mockClear();
  ordinaryStore.change.mockClear();
});

afterAll(() => {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

const get = (route, token, target = app) => {
  const result = request(target).get(route).set('Host', host);
  return token ? result.set('Cookie', `token=${token}`) : result;
};
const member = () => signed('member');
const nav = token => get(`${base}/navigation`, token);
const avail = () => get(`${base}/availability`);

test('guest public availability reveals one boolean; member/staff navigation uses current synthetic identity and canonical target', async () => {
  await avail().expect(200, { available: true }).expect('Cache-Control', 'private, no-store');
  await nav().expect(404, { eligible: false });
  await nav(member()).expect(200, { eligible: true, target: '/exchange', requiresReauth: false });
  await nav(signed('staff')).expect(200, {
    eligible: true,
    target: '/exchange-admin',
    requiresReauth: false,
  });
  for (const id of ['ordinary', 'restricted', 'unverified', 'unlisted', 'unknown']) {
    await nav(signed(id)).expect(404, { eligible: false });
    const denied = await get(`${base}/workspace`, signed(id));
    expect([401, 403]).toContain(denied.status);
  }
  await nav(signed('member', { requires2FA: true })).expect(404, { eligible: false });
  users.get('staff').role = 'customer';
  await nav(signed('staff')).expect(404, { eligible: false });
  expect(ordinaryStore.read).not.toHaveBeenCalled();
});

test('stale OTP can discover only the real reauthentication target; protected page aliases and roles remain isolated', async () => {
  await get('/exchange')
    .expect(302)
    .expect('Location', '/auth?reason=unauthenticated&redirect=%2Fexchange');
  const stale = signed('member', { auth_time: Math.floor(Date.now() / 1000) - 901 });
  await nav(stale).expect(200, { eligible: true, target: '/exchange', requiresReauth: true });
  await get(`${base}/workspace`, stale).expect(403);
  for (const changedField of ['passwordChangedAt', 'twoFactorChangedAt']) {
    users.get('member')[changedField] = new Date(Date.now() + 60000).toISOString();
    await nav(member()).expect(404, { eligible: false });
    await get(`${base}/workspace`, member()).expect(401);
    delete users.get('member')[changedField];
  }
  await get('/exchange.html', stale)
    .expect(302)
    .expect('Location', /reauth=exchange/);
  await get('/exchange', member()).expect(200).expect('Cache-Control', 'private, no-store');
  await get('/%65xchange-admin.html', member()).expect(404);
  await get('/exchange-admin', signed('staff')).expect(200);
  await get('/exchange', signed('staff')).expect(404);
  await get('/exchange', signed('ordinary')).expect(404);
  // Top-level links to real shells are allowed, never cross-origin API fetches.
  await get('/exchange')
    .set({
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Dest': 'document',
    })
    .expect(302);
  await get('/exchange', member())
    .set({
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Dest': 'iframe',
    })
    .expect(404);
});

test('malformed or disabled hosted configuration, unready storage, production and spoofed headers fail closed before identity lookup', async () => {
  for (const invalid of [
    { EXCHANGE_HOSTED_PREVIEW: 'false' },
    { EXCHANGE_HOSTED_PREVIEW: '' },
    { EXCHANGE_HOSTED_PREVIEW: 'TRUE' },
    { NODE_ENV: 'production' },
    { NODE_ENV: 'test' },
    { EXCHANGE_MODE: 'disabled' },
    { EXCHANGE_SIMULATOR: 'enabled' },
    { EXCHANGE_LOCAL_PREVIEW: 'true' },
    { EXCHANGE_HOSTED_ORIGIN: 'http://exchange-staging.example.invalid' },
    { BASE_URL: 'https://elsewhere.example.invalid' },
    {
      EXCHANGE_HOSTED_ORIGIN: 'https://nowtrades.com',
      BASE_URL: 'https://nowtrades.com',
      CANONICAL_BASE_URL: 'https://nowtrades.com',
    },
    { EXCHANGE_HOSTED_DATABASE_URL: config.DATABASE_URL },
    { EXCHANGE_HOSTED_DATABASE_URL: '' },
    { DATABASE_URL: config.EXCHANGE_HOSTED_DATABASE_URL },
    { DATABASE_URL: 'postgresql://fixture:fixture@db.example.invalid/%bad' },
    { EXCHANGE_ADMIN_SCOPES: '{}' },
    { EXCHANGE_SANDBOX_USER_IDS: 'member,staff' },
    { DEMO_JWT_SECRET: 'different' },
    { TRUST_PROXY: 'false' },
    { EMAIL_ENABLED: 'true' },
    { WEBSOCKET_MODE: 'v2' },
    { STRIPE_SECRET_KEY: 'not-a-real-key' },
  ]) {
    Object.assign(process.env, config, invalid);
    expect(mode()).toBe('disabled');
    await avail().expect(404, { available: false });
    await nav(member()).expect(404, { eligible: false });
    await get(`${base}/workspace`, member()).expect(404);
    await get('/exchange.html', member()).expect(404);
    delete process.env.STRIPE_SECRET_KEY;
  }
  Object.assign(process.env, config);
  hosted.hostedStoreReady.mockReturnValue(false);
  await avail().expect(404, { available: false });
  await nav(member()).expect(404, { eligible: false });
  hosted.hostedStoreReady.mockReturnValue(true);
  await get(`${base}/navigation`, member(), withoutGateway)
    .set({ 'X-Exchange-Hosted-Preview-Ready': 'true', 'X-Private-Demo-Authorized': 'true' })
    .expect(404, { eligible: false });
  expect(database.findOne).not.toHaveBeenCalled();
  expect(hosted.createHostedStore).not.toHaveBeenCalled();
});

test('actual staged HTTPS origin (behind plain HTTP proxy) supports CSRF protected writes only against the dedicated aggregate', async () => {
  const token = member();
  const session = await get(`${base}/session`, token)
    .set({ Origin: origin, 'Sec-Fetch-Site': 'same-origin' })
    .expect(200);
  const csrf = session.body.csrfToken;
  expect(session.body.actor.role).toBe('member');
  expect(csrf).toMatch(/^[a-f0-9]{64}$/);
  const write = (headers = {}) =>
    request(app)
      .post(`${base}/commands`)
      .set({
        Host: host,
        Cookie: `token=${token}; csrf=${csrf}`,
        'X-CSRF-Token': csrf,
        'X-Exchange-Actor': 'member',
        Origin: origin,
        'Sec-Fetch-Site': 'same-origin',
        ...headers,
      })
      .send({
        type: 'UPDATE_PREFERENCES',
        requestId: 'hosted-test-write-001',
        payload: { emailUpdates: true },
      });
  await write({ Origin: `http://${host}` }).expect(404);
  await write({ Origin: 'https://outside.example.invalid' }).expect(404);
  await write({ 'X-CSRF-Token': 'b'.repeat(64) }).expect(403);
  await write({ 'X-Exchange-Actor': 'staff' }).expect(409);
  await write().expect(200);
  const persisted = await memoryStore.read();
  expect(persisted.extras.preferences).toEqual([
    expect.objectContaining({
      userId: 'member',
      value: expect.objectContaining({ emailUpdates: true }),
    }),
  ]);
  expect(ordinaryStore.read).not.toHaveBeenCalled();
  expect(ordinaryStore.change).not.toHaveBeenCalled();
});

test('hosted read endpoints refuse foreign origin, invalid host and cross-site metadata even with development CORS', async () => {
  const token = member();
  for (const route of [
    '/session',
    '/workspace',
    '/documents/evidence-foreign',
    '/document-samples/evidence.pdf',
  ]) {
    for (const headers of [
      { Origin: 'https://outside.example.invalid' },
      { Origin: `http://${host}` },
      { 'Sec-Fetch-Site': 'same-site' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { Host: 'elsewhere.example.invalid' },
      { Origin: 'null' },
    ]) {
      const response = await get(`${base}${route}`, token).set(headers).expect(404);
      expect(response.body.code).toBe('NOT_FOUND');
      expect(response.headers['cache-control']).toBe('private, no-store');
    }
  }
  expect(database.findOne).not.toHaveBeenCalled();
  expect(ordinaryStore.read).not.toHaveBeenCalled();
});

test('existing ordinary test sandbox remains functional without hosted markers; public availability still closed', async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    EXCHANGE_HOSTED_PREVIEW: 'false',
    NOWTRADES_PRIVATE_DEMO: 'true',
  });
  expect(mode()).toBe('sandbox');
  await avail().expect(404, { available: false });
  await nav(member()).expect(404, { eligible: false });
  await get('/exchange').expect(200);
});
