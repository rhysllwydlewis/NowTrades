'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../../db-unified', () => ({ findOne: jest.fn() }));

const secret = 'local-navigation-isolated-test-session-secret-643';
const environmentKeys = [
  'NODE_ENV',
  'EXCHANGE_LOCAL_PREVIEW',
  'EXCHANGE_MODE',
  'EXCHANGE_SANDBOX_USER_IDS',
  'EXCHANGE_ADMIN_USER_IDS',
  'JWT_SECRET',
];
const original = Object.fromEntries(environmentKeys.map(key => [key, process.env[key]]));
const base = '/api/exchange/v1';
const makeUser = (id, role = 'customer', extra = {}) => ({
  id,
  role,
  email: `${id}@example.invalid`,
  verified: true,
  twoFactorEnabled: true,
  ...extra,
});
let server, database, store, emptyWorkspace;
const users = new Map();
const signed = (id, extras = {}) =>
  jwt.sign(
    {
      id,
      role: 'admin',
      email: 'stale@example.invalid',
      amr: ['otp'],
      auth_time: Math.floor(Date.now() / 1000),
      ...extras,
    },
    secret,
    { expiresIn: '1h' }
  );

beforeAll(async () => {
  process.env.JWT_SECRET = secret;
  jest.resetModules();
  database = require('../../db-unified');
  const { createExchangeRouter } = require('../../routes/exchange');
  const { createMemoryStore } = require('../../services/exchange/store');
  const { configureCORSMiddleware } = require('../../middleware/security');
  emptyWorkspace = await createMemoryStore().read();
  store = { read: jest.fn(), change: jest.fn() };
  const app = express();
  // Exercise the actual permissive development CORS configuration, not
  // only a standalone router with no access-control headers.
  app.use(configureCORSMiddleware(false));
  app.use(cookieParser());
  app.use(base, createExchangeRouter({ store }));
  await new Promise(resolve => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
});

beforeEach(() => {
  Object.assign(process.env, {
    NODE_ENV: 'development',
    EXCHANGE_LOCAL_PREVIEW: 'true',
    EXCHANGE_MODE: 'sandbox',
    EXCHANGE_SANDBOX_USER_IDS:
      'preview-member,preview-stale,preview-enrol,preview-suspended,preview-unverified',
    EXCHANGE_ADMIN_USER_IDS: 'preview-staff',
    JWT_SECRET: secret,
  });
  users.clear();
  users.set('preview-member', makeUser('preview-member'));
  users.set('preview-stale', makeUser('preview-stale'));
  users.set('preview-enrol', makeUser('preview-enrol', 'customer', { twoFactorEnabled: false }));
  users.set('preview-staff', makeUser('preview-staff', 'admin'));
  users.set('preview-suspended', makeUser('preview-suspended', 'customer', { suspended: true }));
  users.set('preview-unverified', makeUser('preview-unverified', 'customer', { verified: false }));
  users.set('ordinary', makeUser('ordinary'));
  database.findOne
    .mockReset()
    .mockImplementation(async (_collection, query) => users.get(query.id) || null);
  store.read.mockReset().mockImplementation(async () => structuredClone(emptyWorkspace));
  store.change.mockReset();
});
afterAll(async () => {
  if (server) {
    await new Promise(resolve => server.close(resolve));
  }
  for (const key of environmentKeys) {
    if (original[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = original[key];
    }
  }
});
const nav = token => {
  const req = request(server).get(`${base}/navigation`);
  return token ? req.set('Cookie', `token=${token}`) : req;
};
const denied = async req => {
  const response = await req;
  expect(response.status).toBe(404);
  expect(response.body).toEqual({ eligible: false });
  expect(response.headers['cache-control']).toBe('private, no-store');
};
test('local availability exposes only a boolean when the explicit loopback preview is active', async () => {
  await request(server)
    .get(`${base}/availability`)
    .expect(200, { available: true })
    .expect('Cache-Control', 'private, no-store');
  await request(server)
    .get(`${base}/availability`)
    .set('Host', 'not-loopback.example.invalid')
    .expect(404, { available: false });
  process.env.EXCHANGE_LOCAL_PREVIEW = 'false';
  await request(server).get(`${base}/availability`).expect(404, { available: false });
  expect(database.findOne).not.toHaveBeenCalled();
  expect(store.read).not.toHaveBeenCalled();
});
test('navigation is a private same-origin hint for actual verified local preview actors only', async () => {
  await nav(signed('preview-member'))
    .expect(200, { eligible: true, target: '/exchange', requiresReauth: false })
    .expect('Cache-Control', 'private, no-store');
  await nav(signed('preview-staff')).expect(200, {
    eligible: true,
    target: '/exchange-admin',
    requiresReauth: false,
  });
  await nav(signed('preview-member')).set('Host', `localhost:${server.address().port}`).expect(200);
  await denied(nav());
  for (const id of ['ordinary', 'preview-suspended', 'preview-unverified', 'missing']) {
    await denied(nav(signed(id)));
  }
  users.get('preview-staff').role = 'customer';
  await denied(nav(signed('preview-staff')));
  expect(store.read).not.toHaveBeenCalled();
  expect(store.change).not.toHaveBeenCalled();
});
test('stale OTP or absent enrollment reveals only the canonical reauthentication target, never a workspace', async () => {
  const stale = signed('preview-stale', { auth_time: Math.floor(Date.now() / 1000) - 901 });
  await nav(stale).expect(200, { eligible: true, target: '/exchange', requiresReauth: true });
  await nav(signed('preview-enrol', { amr: ['pwd'] })).expect(200, {
    eligible: true,
    target: '/exchange',
    requiresReauth: true,
  });
  await nav(signed('preview-staff', { amr: ['pwd'] })).expect(200, {
    eligible: true,
    target: '/exchange-admin',
    requiresReauth: true,
  });
  await request(server).get(`${base}/session`).set('Cookie', `token=${stale}`).expect(403);
  await request(server).get(`${base}/workspace`).set('Cookie', `token=${stale}`).expect(403);
  expect(store.read).not.toHaveBeenCalled();
  for (const extra of [
    { requires2FA: true },
    { purpose: 'password-reset' },
    { purpose: 'email-verification' },
  ]) {
    await denied(nav(signed('preview-member', extra)));
  }
  await denied(nav('not-a-token'));
  for (const changedField of ['passwordChangedAt', 'twoFactorChangedAt']) {
    users.get('preview-member')[changedField] = new Date(Date.now() + 60000).toISOString();
    await nav(signed('preview-member')).expect(200, {
      eligible: true,
      target: '/exchange',
      requiresReauth: true,
    });
    await request(server)
      .get(`${base}/workspace`)
      .set('Cookie', `token=${signed('preview-member')}`)
      .expect(403);
    delete users.get('preview-member')[changedField];
  }
});
test('forged, external, proxy and cross-origin requests fail closed before account lookup', async () => {
  const token = signed('preview-member');
  for (const headers of [
    { Host: 'evil.example.invalid' },
    { Host: 'localhost:1' },
    { 'X-Forwarded-For': '127.0.0.1' },
    { 'X-Forwarded-Proto': 'https' },
    { Forwarded: 'for=127.0.0.1' },
    { Origin: 'https://example.invalid' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Site': 'same-site' },
  ]) {
    await denied(nav(token).set(headers));
  }
  expect(database.findOne).not.toHaveBeenCalled();
  const escapedWorkspace = await request(server)
    .get(`${base}/workspace`)
    .set('Host', 'evil.example.invalid')
    .set('Cookie', `token=${token}`);
  expect(escapedWorkspace.status).toBe(404);
  expect(store.read).not.toHaveBeenCalled();
});
test('every local Exchange API read and write rejects a foreign loopback port before authentication even under development CORS', async () => {
  const token = signed('preview-member');
  const localOrigin = `http://127.0.0.1:${server.address().port}`;
  const foreignOrigin = `http://127.0.0.1:${server.address().port === 34567 ? 34568 : 34567}`;
  const csrf = 'a'.repeat(64);
  const cookies = `token=${token}; csrf=${csrf}`;
  const exchangeRequest = (method, resource) =>
    request(server)[method](`${base}${resource}`).set('Cookie', cookies);

  for (const route of [
    '/session',
    '/workspace',
    '/document-samples/evidence.pdf',
    '/documents/evidence-foreign',
  ]) {
    for (const originHeaders of [
      { Origin: foreignOrigin, 'Sec-Fetch-Site': 'same-site' },
      { Origin: foreignOrigin },
      { 'Sec-Fetch-Site': 'same-site' },
      { Origin: 'null' },
      { 'Sec-Fetch-Site': 'cross-site' },
    ]) {
      const response = await exchangeRequest('get', route).set(originHeaders);
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ code: 'NOT_FOUND', error: 'Exchange route not found.' });
      expect(response.headers['cache-control']).toBe('private, no-store');
      if (originHeaders.Origin === foreignOrigin) {
        // Our independently guarded router remains fail-closed even if the
        // enclosing development app emits credentialed CORS for this port.
        expect(response.headers['access-control-allow-origin']).toBe(foreignOrigin);
        expect(response.headers['access-control-allow-credentials']).toBe('true');
      }
    }
  }
  for (const path of ['/commands', '/documents']) {
    await exchangeRequest('post', path)
      .set({ Origin: foreignOrigin, 'X-CSRF-Token': csrf, 'X-Exchange-Actor': 'preview-member' })
      .send({
        type: 'UPDATE_PREFERENCES',
        payload: { emailUpdates: true },
        requestId: 'cross-port-001',
      })
      .expect(404);
  }
  await exchangeRequest('head', '/documents/evidence-foreign')
    .set('Origin', foreignOrigin)
    .expect(404);
  // If the router is mounted without the app-level CORS middleware, even
  // an OPTIONS preflight cannot cross the local boundary. The actual full
  // app has its independent shared pre-CORS gate as well.
  const { createExchangeRouter } = require('../../routes/exchange');
  const standalone = express().use(base, createExchangeRouter({ store }));
  await request(standalone)
    .options(`${base}/workspace`)
    .set({ Origin: foreignOrigin, 'Access-Control-Request-Method': 'GET' })
    .expect(404);
  expect(database.findOne).not.toHaveBeenCalled();
  expect(store.read).not.toHaveBeenCalled();
  expect(store.change).not.toHaveBeenCalled();

  // A legitimate same-origin session and workspace continue to work. No
  // authorization relaxation is required for direct browser downloads.
  await exchangeRequest('get', '/session')
    .set({ Origin: localOrigin, 'Sec-Fetch-Site': 'same-origin' })
    .expect(200);
  await exchangeRequest('get', '/workspace').set('Sec-Fetch-Site', 'same-origin').expect(200);
  await exchangeRequest('get', '/document-samples/evidence.pdf')
    .set('Sec-Fetch-Site', 'none')
    .expect(200)
    .expect('Content-Type', /application\/pdf/);
  expect(store.read).toHaveBeenCalledTimes(2);
  expect(store.change).not.toHaveBeenCalled();
});
test('production, ordinary sandbox and unconfigured local modes never expose the navigation hint', async () => {
  const token = signed('preview-member');
  for (const env of [
    { NODE_ENV: 'production' },
    { NODE_ENV: 'test' },
    { NODE_ENV: 'development', EXCHANGE_MODE: 'disabled' },
    { EXCHANGE_MODE: 'sandbox', EXCHANGE_LOCAL_PREVIEW: 'false' },
  ]) {
    Object.assign(process.env, env);
    await denied(nav(token));
  }
  expect(database.findOne).not.toHaveBeenCalled();
  expect(store.read).not.toHaveBeenCalled();
});
test('lookups that fail never leak identity or error text', async () => {
  database.findOne.mockRejectedValue(Error('internal fixture error'));
  const result = await nav(signed('preview-member'));
  expect(result.status).toBe(503);
  expect(result.body).toEqual({ eligible: false });
  expect(store.read).not.toHaveBeenCalled();
});
