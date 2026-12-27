'use strict';

// Gate tests use real signed sessions and the site's authentication/CSRF logic;
// only the persisted account lookup is replaced by its isolated test record.
const express = require('express'),
  cookieParser = require('cookie-parser'),
  request = require('supertest'),
  jwt = require('jsonwebtoken');
const secret = 'integration-tests-only-not-a-deploy-secret-406b';
let priorSecret, app;
const users = new Map();
jest.mock('../../db-unified', () => ({ findOne: jest.fn() }));

beforeAll(() => {
  priorSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  jest.resetModules();
  require('../../db-unified').findOne.mockImplementation(
    async (_name, query) => users.get(query.id) || null
  );
  const { createExchangeRouter } = require('../../routes/exchange'),
    { createMemoryStore } = require('../../services/exchange/store');
  app = express()
    .use(cookieParser())
    .use(
      '/api/exchange/v1',
      createExchangeRouter({
        getMode: () => 'sandbox',
        memberUserIds: ['member', 'signer'],
        adminUserIds: ['staff'],
        adminScopes: { staff: ['verify'] },
        store: createMemoryStore(),
      })
    );
  users.set('member', {
    id: 'member',
    email: 'approved@example.invalid',
    verified: true,
    twoFactorEnabled: true,
    role: 'customer',
  });
  users.set('signer', {
    id: 'signer',
    email: 'current@example.invalid',
    verified: true,
    twoFactorEnabled: true,
    role: 'customer',
  });
  users.set('staff', {
    id: 'staff',
    email: 'staff@example.invalid',
    verified: true,
    twoFactorEnabled: true,
    role: 'admin',
  });
});
afterAll(() => {
  if (priorSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = priorSecret;
  }
});
const claim = (id, extra = {}) =>
  jwt.sign(
    {
      id,
      email: 'old@example.invalid',
      role: 'admin',
      amr: ['otp'],
      auth_time: Math.floor(Date.now() / 1000),
      ...extra,
    },
    secret,
    { expiresIn: '1h' }
  );
const session = token =>
  request(app).get('/api/exchange/v1/session').set('Cookie', `token=${token}`);
test('completed OTP with fresh DB role is required; hand-off, incomplete, stale, future and password-only sessions do not gain private access', async () => {
  expect((await request(app).get('/api/exchange/v1/session')).body.authenticated).toBe(false);
  const valid = await session(claim('member'));
  expect(valid.status).toBe(200);
  expect(valid.body.actor.role).toBe('member');
  expect((await session(claim('staff'))).body.actor.scopes).toEqual(['verify']);
  const old = Math.floor(Date.now() / 1000) - 901,
    future = Math.floor(Date.now() / 1000) + 120;
  for (const same of [
    { requires2FA: true },
    { purpose: 'password-reset' },
    { amr: ['pwd'] },
    { auth_time: old },
    { auth_time: future },
  ]) {
    const result = await session(claim('member', same));
    expect([401, 403]).toContain(result.status);
  }
  users.get('member').verified = false;
  expect((await session(claim('member'))).body.code).toBe('VERIFIED_EMAIL_REQUIRED');
  users.get('member').verified = true;
  users.get('member').twoFactorEnabled = false;
  expect((await session(claim('member'))).body.code).toBe('MFA_REQUIRED');
  users.get('member').twoFactorEnabled = true;
});
test('privileged commands do not accept an admin JWT claim without a fresh DB admin role and explicit allowlist', async () => {
  users.get('staff').role = 'customer';
  expect((await session(claim('staff'))).status).toBe(403);
  users.get('staff').role = 'admin';
  const a = await session(claim('member'));
  const token = a.body.csrfToken;
  const r = await request(app)
    .post('/api/exchange/v1/commands')
    .set('Cookie', [`token=${claim('member')}`, `csrf=${token}`])
    .set('X-CSRF-Token', token)
    .send({
      type: 'VERIFY_ORG',
      requestId: 'auth-test-001',
      payload: { orgId: 'org', approved: true, reference: 'fixture' },
    });
  expect(r.status).toBe(403);
});

test('a freshly changed password revokes earlier Exchange OTP and the later DB role/restriction check wins', async () => {
  const old = Math.floor(Date.now() / 1000) - 30;
  const member = users.get('member');
  users.set('member', { ...member, passwordChangedAt: new Date().toISOString() });
  expect((await session(claim('member', { auth_time: old }))).body.code).toBe('AUTH_REQUIRED');
  users.set('member', { ...member, twoFactorChangedAt: new Date().toISOString() });
  expect((await session(claim('member', { auth_time: old }))).body.code).toBe('AUTH_REQUIRED');
  users.set('member', member);
  expect((await session('not-a-valid-cookie')).status).toBe(401);
  const find = require('../../db-unified').findOne;
  const staff = users.get('staff');
  try {
    find.mockResolvedValueOnce(staff).mockResolvedValueOnce({ ...staff, role: 'customer' });
    expect((await session(claim('staff'))).status).toBe(403);
    find.mockResolvedValueOnce(staff).mockResolvedValueOnce({ ...staff, banned: true });
    expect((await session(claim('staff'))).status).toBe(403);
  } finally {
    find.mockImplementation(async (_name, query) => users.get(query.id) || null);
  }
});
