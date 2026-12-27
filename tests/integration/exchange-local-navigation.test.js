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
let server, database, store;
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
  store = { read: jest.fn(), change: jest.fn() };
  const app = express();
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
  store.read.mockClear();
  store.change.mockClear();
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
