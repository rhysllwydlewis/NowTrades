'use strict';

// Actual HTTP password, OTP, session and role handlers with synthetic users and
// an in-process document fixture. No provider or live database is used.
const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const speakeasy = require('speakeasy');

jest.mock('../../db-unified', () => ({ findOne: jest.fn(), updateOne: jest.fn() }));
jest.mock('../../utils/postmark', () => ({
  sendPasswordResetConfirmation: jest.fn().mockResolvedValue(true),
  sendPasswordResetEmail: jest.fn().mockResolvedValue(true),
}));
const db = require('../../db-unified');
const { JWT_SECRET, authRequired, roleRequired } = require('../../middleware/auth');
const { sessionCredentialsCurrent } = require('../../utils/sessionClaims');
const auth = require('../../routes/auth');
const twoFactor = require('../../routes/twoFactor');
const tokenUtils = require('../../utils/token');
let user, app;
const initialPassword = 'FixturePassword123!';
const nextPassword = 'AnotherFixturePassword456!';
const priorMode = process.env.E2E_MODE;
let priorSocket;

function matches(filter, account) {
  if (typeof filter === 'function') {
    return filter(account);
  }
  return Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === 'object' && Object.hasOwn(value, '$ne')) {
      return account[key] !== value.$ne;
    }
    if (value && typeof value === 'object' && Object.hasOwn(value, '$exists')) {
      return Object.hasOwn(account, key) === value.$exists;
    }
    return account[key] === value;
  });
}
function withCookie(query, token) {
  return query.set('Cookie', `token=${token}`);
}
function cookieFrom(response) {
  const cookie = response.headers['set-cookie']?.find(value => value.startsWith('token='));
  expect(cookie).toBeDefined();
  return cookie.split(';', 1)[0].slice('token='.length);
}
function logoutCookie(response) {
  expect(response.headers['set-cookie']).toEqual(
    expect.arrayContaining([expect.stringMatching(/^token=;/u)])
  );
}

beforeAll(() => {
  process.env.E2E_MODE = 'full'; // isolated test server only, never an ordinary runtime
  priorSocket = global.wsServerV2;
  app = express().use(express.json()).use(cookieParser());
  app.use('/api/auth', auth);
  app.use('/api/me/2fa', twoFactor);
  app.get('/api/private', authRequired, (req, res) =>
    res.json({ role: req.user.role, email: req.user.email })
  );
  app.get('/api/admin/fixture', authRequired, roleRequired('admin'), (_req, res) =>
    res.json({ ok: true })
  );
});
afterAll(() => {
  if (priorMode === undefined) {
    delete process.env.E2E_MODE;
  } else {
    process.env.E2E_MODE = priorMode;
  }
  global.wsServerV2 = priorSocket;
});
beforeEach(async () => {
  user = {
    id: 'synthetic-rotation-account',
    email: 'fixture@example.invalid',
    name: 'Synthetic account',
    role: 'admin',
    verified: true,
    passwordHash: await bcrypt.hash(initialPassword, 4),
    twoFactorEnabled: false,
  };
  db.findOne
    .mockReset()
    .mockImplementation(async (_collection, filter) =>
      matches(filter, user) ? structuredClone(user) : null
    );
  db.updateOne.mockReset().mockImplementation(async (_collection, id, update) => {
    const filter = typeof id === 'string' ? { id } : id;
    if (!matches(filter, user)) {
      return false;
    }
    Object.assign(user, update.$set || {});
    for (const key of Object.keys(update.$unset || {})) {
      delete user[key];
    }
    return true;
  });
  global.wsServerV2 = { disconnectUser: jest.fn() };
});

async function login(password = initialPassword) {
  const response = await request(app)
    .post('/api/auth/login')
    .send({ email: user.email, password })
    .expect(200);
  return response;
}

describe('credential changes revoke previously issued cookies', () => {
  test('password reset consumes the link, revokes old admin JWT and current profile, and new password login works', async () => {
    const old = cookieFrom(await login());
    await withCookie(request(app).get('/api/admin/fixture'), old).expect(200);
    const resetToken = tokenUtils.generatePasswordResetToken(user.email);
    user.resetToken = resetToken;
    user.resetTokenExpiresAt = new Date(Date.now() + 60000).toISOString();
    const reset = await withCookie(request(app).post('/api/auth/reset-password'), old)
      .send({ token: resetToken, password: nextPassword })
      .expect(200);
    logoutCookie(reset);
    expect(user.resetToken).toBeUndefined();
    expect(global.wsServerV2.disconnectUser).toHaveBeenCalledWith(user.id);
    const denied = await withCookie(request(app).get('/api/admin/fixture'), old).expect(401);
    expect(denied.body.code).toBe('AUTH_REQUIRED');
    logoutCookie(denied);
    await withCookie(request(app).get('/api/auth/me'), old).expect(200, { user: null });
    await request(app)
      .post('/api/auth/reset-password')
      .send({ token: resetToken, password: initialPassword })
      .expect(400);
    const current = cookieFrom(await login(nextPassword));
    await withCookie(request(app).get('/api/admin/fixture'), current).expect(200);
  });

  test('authenticated password change verifies exact old hash, invalidates pending reset link and requires new login', async () => {
    const old = cookieFrom(await login());
    const originalHash = user.passwordHash;
    const resetToken = tokenUtils.generatePasswordResetToken(user.email);
    user.resetToken = resetToken;
    user.resetTokenExpiresAt = new Date(Date.now() + 60000).toISOString();
    const changed = await withCookie(request(app).post('/api/auth/change-password'), old)
      .send({ currentPassword: initialPassword, newPassword: nextPassword })
      .expect(200);
    expect(changed.body.reauthRequired).toBe(true);
    logoutCookie(changed);
    expect(db.updateOne).toHaveBeenCalledWith(
      'users',
      { id: user.id, passwordHash: originalHash },
      expect.objectContaining({ $unset: { resetToken: '', resetTokenExpiresAt: '' } }),
      { throwOnError: true }
    );
    expect(user.resetToken).toBeUndefined();
    await withCookie(request(app).get('/api/private'), old).expect(401);
    await request(app)
      .post('/api/auth/reset-password')
      .send({ token: resetToken, password: initialPassword })
      .expect(400);
    await withCookie(
      request(app).get('/api/private'),
      cookieFrom(await login(nextPassword))
    ).expect(200);
  });

  test('a concurrent password update fails closed rather than reporting a password change or issuing a new session', async () => {
    const old = cookieFrom(await login());
    // Simulate losing the compare-and-set after the current password was checked.
    db.updateOne.mockResolvedValueOnce(false);
    await withCookie(request(app).post('/api/auth/change-password'), old)
      .send({ currentPassword: initialPassword, newPassword: nextPassword })
      .expect(409);
    expect(await bcrypt.compare(initialPassword, user.passwordHash)).toBe(true);
    expect(global.wsServerV2.disconnectUser).not.toHaveBeenCalled();
  });

  test('pending setup can be verified by its original password session; enabling and disabling MFA revoke earlier sessions', async () => {
    const passwordSession = cookieFrom(await login());
    const setup = await withCookie(request(app).post('/api/me/2fa/setup'), passwordSession)
      .send({})
      .expect(200);
    expect(user.twoFactorChangedAt).toBeUndefined();
    expect(setup.body.manualKey).toBeDefined();
    await withCookie(request(app).get('/api/private'), passwordSession).expect(200);
    const code = () => speakeasy.totp({ secret: setup.body.manualKey, encoding: 'base32' });
    await withCookie(request(app).post('/api/me/2fa/verify'), passwordSession)
      .send({ token: code() })
      .expect(200);
    expect(user.twoFactorEnabled).toBe(true);
    await withCookie(request(app).get('/api/private'), passwordSession).expect(401);
    await withCookie(request(app).get('/api/auth/me'), passwordSession).expect(200, { user: null });
    const challenge = await login();
    expect(challenge.body.requires2FA).toBe(true);
    const newCookie = cookieFrom(
      await request(app)
        .post('/api/auth/login-2fa')
        .send({ tempToken: challenge.body.tempToken, token: code() })
        .expect(200)
    );
    await withCookie(request(app).get('/api/private'), newCookie).expect(200);
    await withCookie(request(app).post('/api/me/2fa/disable'), newCookie)
      .send({ token: code() })
      .expect(200);
    expect(user.twoFactorEnabled).toBe(false);
    await withCookie(request(app).get('/api/private'), newCookie).expect(401);
    await withCookie(request(app).get('/api/private'), cookieFrom(await login())).expect(200);
    expect(global.wsServerV2.disconnectUser).toHaveBeenCalledTimes(2);
  });

  test('enabling MFA cannot commit after a concurrent password reset changed the credential proof', async () => {
    const passwordSession = cookieFrom(await login());
    const setup = await withCookie(request(app).post('/api/me/2fa/setup'), passwordSession)
      .send({})
      .expect(200);
    const originalWrite = db.updateOne.getMockImplementation();
    db.updateOne.mockImplementationOnce(async (...args) => {
      user.passwordHash = await bcrypt.hash(nextPassword, 4);
      user.passwordChangedAt = new Date().toISOString();
      return originalWrite(...args);
    });
    await withCookie(request(app).post('/api/me/2fa/verify'), passwordSession)
      .send({ token: speakeasy.totp({ secret: setup.body.manualKey, encoding: 'base32' }) })
      .expect(409);
    expect(user.twoFactorEnabled).toBe(false);
  });

  test('the current DB role and email, not stale signed claims, determine ordinary access', async () => {
    const previous = cookieFrom(await login());
    user.email = 'new-fixture@example.invalid';
    user.role = 'customer';
    await withCookie(request(app).get('/api/private'), previous).expect(200, {
      role: 'customer',
      email: user.email,
    });
    await withCookie(request(app).get('/api/admin/fixture'), previous).expect(403);
  });

  test('legacy JWT issue time is sufficient for unchanged credentials and fails closed after a newer or malformed rotation', async () => {
    const issuedAt = Math.floor(Date.now() / 1000) - 20;
    const legacy = jwt.sign(
      { id: user.id, role: 'admin', email: user.email, iat: issuedAt },
      JWT_SECRET
    );
    await withCookie(request(app).get('/api/private'), legacy).expect(200);
    user.passwordChangedAt = new Date((issuedAt + 1) * 1000).toISOString();
    await withCookie(request(app).get('/api/private'), legacy).expect(401);
    user.passwordChangedAt = new Date((issuedAt - 1) * 1000).toISOString();
    await withCookie(request(app).get('/api/private'), legacy).expect(200);
    user.twoFactorChangedAt = 'not-a-timestamp';
    await withCookie(request(app).get('/api/private'), legacy).expect(401);
    expect(sessionCredentialsCurrent({ id: user.id }, user)).toBe(false);
  });
});
