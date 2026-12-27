'use strict';

// Exercise the real password and authenticator HTTP handlers with isolated
// fictional persisted accounts. No external service or real user is touched.
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const request = require('supertest');
const speakeasy = require('speakeasy');
const jwt = require('jsonwebtoken');

jest.mock('../../db-unified', () => ({ findOne: jest.fn(), updateOne: jest.fn() }));
const initialEnv = { ...process.env };
const password = 'Synthetic-local-login-fixture-123!';
const csrf = 'a'.repeat(64);
const endpoint = '/api/v1/auth';
let app, firstFactor, fixtures;

async function configure(env) {
  jest.resetModules();
  process.env.NODE_ENV = 'development';
  process.env.EXCHANGE_MODE = 'sandbox';
  process.env.EXCHANGE_LOCAL_PREVIEW = 'true';
  delete process.env.E2E_MODE;
  Object.assign(process.env, env);
  const db = require('../../db-unified');
  const { encrypt } = require('../../utils/encryption');
  const passwordHash = await bcrypt.hash(password, 4);
  fixtures = Array.from({ length: 8 }, (_, i) => {
    const id = `local-test-role-${i}`;
    return {
      id,
      name: `Fictional role ${i}`,
      email: `${id}@example.invalid`,
      role: 'customer',
      passwordHash,
      verified: true,
      twoFactorEnabled: true,
      factor: speakeasy.generateSecret({ length: 20 }).base32,
    };
  });
  const stored = fixtures.map(({ factor, ...user }) => ({
    ...user,
    twoFactorSecret: encrypt(factor),
  }));
  db.findOne.mockImplementation(
    async (_collection, filter) =>
      stored.find(user =>
        Object.entries(filter).every(([field, value]) => user[field] === value)
      ) || null
  );
  db.updateOne.mockResolvedValue(true);
  app = express()
    .use(express.json())
    .use(cookieParser())
    .use(endpoint, require('../../routes/auth'));
  firstFactor = (user, supplied = password) =>
    request(app).post(`${endpoint}/login`).send({ email: user.email, password: supplied });
}

function secondFactor(challenge, token) {
  return request(app)
    .post(`${endpoint}/login-2fa`)
    .set('Cookie', `csrf=${csrf}`)
    .set('X-CSRF-Token', csrf)
    .send({ tempToken: challenge, token });
}

afterEach(() => {
  for (const name of ['NODE_ENV', 'EXCHANGE_MODE', 'EXCHANGE_LOCAL_PREVIEW', 'E2E_MODE']) {
    if (initialEnv[name] === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = initialEnv[name];
    }
  }
});

describe('local preview login failure bucket', () => {
  test('eight distinct actual password challenges and verified authenticator sessions succeed from one loopback IP', async () => {
    await configure({});
    for (const fixture of fixtures) {
      const challenge = await firstFactor(fixture).expect(200);
      expect(challenge.body.requires2FA).toBe(true);
      expect(challenge.headers['set-cookie']).toBeUndefined();
      const authenticated = await secondFactor(
        challenge.body.tempToken,
        speakeasy.totp({ secret: fixture.factor, encoding: 'base32' })
      ).expect(200);
      expect(authenticated.body.user.id).toBe(fixture.id);
      const cookie = authenticated.headers['set-cookie'].find(value => value.startsWith('token='));
      const token = cookie.split(';', 1)[0].slice('token='.length);
      const claims = jwt.verify(token, process.env.JWT_SECRET);
      expect(claims.amr).toEqual(['otp']);
      expect(claims.id).toBe(fixture.id);
    }
  });

  test('five unsuccessful password/OTP attempts still exhaust the shared local bucket, despite successful challenges', async () => {
    await configure({});
    const fixture = fixtures[0];
    const challenge = await firstFactor(fixture).expect(200);
    for (let i = 0; i < 3; i++) {
      await firstFactor(fixtures[i], 'wrong-fixture-password').expect(401);
    }
    // The deliberately invalid strings are syntactically valid OTPs, but cannot
    // accidentally be valid for this time-window: choose one outside all codes.
    const current = Math.floor(Date.now() / 1000);
    const possibilities = new Set(
      [-3, -2, -1, 0, 1, 2, 3].map(delta =>
        speakeasy.totp({ secret: fixture.factor, encoding: 'base32', time: current + delta * 30 })
      )
    );
    const invalid = [
      '000000',
      '111111',
      '222222',
      '333333',
      '444444',
      '555555',
      '666666',
      '777777',
      '888888',
      '999999',
    ].find(value => !possibilities.has(value));
    expect(invalid).toBeDefined();
    for (let i = 0; i < 2; i++) {
      await secondFactor(challenge.body.tempToken, invalid).expect(401);
    }
    await firstFactor(fixtures[6]).expect(429);
  });

  test.each([
    { EXCHANGE_LOCAL_PREVIEW: 'false' },
    { NODE_ENV: 'production' },
    { EXCHANGE_MODE: 'disabled' },
  ])('ordinary auth keeps the original total-request limit %j', async env => {
    await configure(env);
    for (const fixture of fixtures.slice(0, 5)) {
      await firstFactor(fixture).expect(200);
    }
    await firstFactor(fixtures[5]).expect(429);
  });

  test('forged proxy, host or foreign browser origin cannot reach local credential handlers', async () => {
    await configure({});
    for (const fixture of fixtures.slice(0, 5)) {
      await firstFactor(fixture).set('X-Forwarded-For', '127.0.0.1').expect(404);
    }
    await firstFactor(fixtures[5]).set('Host', 'example.invalid').expect(404);
    await firstFactor(fixtures[5]).set('Origin', 'http://127.0.0.1:39001').expect(404);
    await firstFactor(fixtures[5]).set('Sec-Fetch-Site', 'same-site').expect(404);
    const challenge = await firstFactor(fixtures[5]).expect(200);
    await secondFactor(challenge.body.tempToken, '123456')
      .set('Origin', 'https://foreign.example.invalid')
      .expect(404);
    // The direct, guarded local bucket is still usable and counts only real failures.
    await secondFactor(
      challenge.body.tempToken,
      speakeasy.totp({ secret: fixtures[5].factor, encoding: 'base32' })
    ).expect(200);
  });
});
