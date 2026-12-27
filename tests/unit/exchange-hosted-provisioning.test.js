'use strict';
const {
  fixtureAccounts,
  configureHostedPreview,
  gatewayRequestAllowed,
  initialData,
} = require('../../scripts/exchange-hosted-preview.cjs');
const { dedicatedUrl } = require('../../services/exchange/hosted-store');
const ORIGIN = 'https://exchange-preview.example.invalid';
const env = () => ({
  EXCHANGE_HOSTED_PREVIEW: 'true',
  NOWTRADES_PRIVATE_DEMO: 'true',
  NODE_ENV: 'development',
  DEMO_JWT_SECRET: 'a'.repeat(48),
  JWT_SECRET: 'a'.repeat(48),
  TRUST_PROXY: 'true',
  BASE_URL: ORIGIN,
  DATABASE_URL: 'postgresql://fixture:fixture@db.example.invalid/nowtrades?sslmode=require',
  EXCHANGE_HOSTED_SEED_KEY: 'b'.repeat(64),
});
test('fixture secrets stable, independent and never stored in domain', async () => {
  const accounts = fixtureAccounts('b'.repeat(64));
  expect(accounts).toEqual(fixtureAccounts('b'.repeat(64)));
  expect(new Set(accounts.map(a => a.password)).size).toBe(8);
  expect(accounts.every(a => /^[A-Z2-7]{32}$/u.test(a.totpSecret))).toBe(true);
  const data = await initialData(accounts, '2026-12-27T20:00:00Z');
  const serialized = JSON.stringify(data);
  expect(Object.keys(data.domain.deals)).toHaveLength(2);
  for (const account of accounts) {
    expect(serialized).not.toContain(account.password);
    expect(serialized).not.toContain(account.totpSecret);
  }
});
test('hosted setup derives only distinct logical database and flag remains opt in', () => {
  const config = env();
  expect(configureHostedPreview(config)).toHaveLength(8);
  expect(new URL(config.EXCHANGE_HOSTED_DATABASE_URL).pathname).toBe('/nowtrades_exchange_preview');
  expect(config.EXCHANGE_MODE).toBe('sandbox');
  expect(config.EXCHANGE_SIMULATOR).toBe('disabled');
  expect(config.EXCHANGE_ADMIN_USER_IDS.split(',')).toHaveLength(2);
  expect(config.EXCHANGE_SANDBOX_USER_IDS.split(',')).toHaveLength(5);
  expect(configureHostedPreview({ ...env(), EXCHANGE_HOSTED_PREVIEW: 'false' })).toBeNull();
  for (const change of [
    { NODE_ENV: 'production' },
    { EXCHANGE_LOCAL_PREVIEW: 'true' },
    { DEMO_JWT_SECRET: '' },
    { TRUST_PROXY: 'false' },
    { DATABASE_URL: 'postgresql://fixture:fixture@db.example.invalid/production' },
    { BASE_URL: 'http://exchange-preview.example.invalid' },
    { EXCHANGE_HOSTED_SEED_KEY: 'short' },
  ]) {
    expect(() => configureHostedPreview({ ...env(), ...change })).toThrow();
  }
});
test('hosted DB validates name, primary distinction, secure TLS and removes override params', () => {
  const primary = env().DATABASE_URL;
  const valid =
    'postgresql://fixture:fixture@db.example.invalid/nowtrades_exchange_preview?sslmode=disable&host=evil.invalid';
  const url = new URL(dedicatedUrl(valid, primary));
  expect(url.searchParams.get('sslmode')).toBe('verify-full');
  expect(url.searchParams.has('host')).toBe(false);
  for (const value of [
    primary,
    'postgresql://fixture@db.example.invalid/nowtrades_exchange_preview',
    'postgresql://fixture:fixture@db.example.invalid/nowtrades_exchange_preview#bad',
  ]) {
    expect(() => dedicatedUrl(value, primary)).toThrow();
  }
  expect(() => dedicatedUrl(valid, valid)).toThrow();
});
test('HTTPS gateway rejects foreign/sibling origins before CORS and preserves top-level link and internal health checks', () => {
  const req = {
    url: '/',
    method: 'GET',
    headers: { host: new URL(ORIGIN).host },
    socket: { remoteAddress: '192.0.2.10' },
  };
  expect(gatewayRequestAllowed(req, ORIGIN, 3000)).toBe(true);
  expect(
    gatewayRequestAllowed(
      { ...req, headers: { ...req.headers, origin: 'https://evil.example.invalid' } },
      ORIGIN,
      3000
    )
  ).toBe(false);
  expect(
    gatewayRequestAllowed(
      {
        ...req,
        headers: { ...req.headers, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors' },
      },
      ORIGIN,
      3000
    )
  ).toBe(false);
  expect(
    gatewayRequestAllowed(
      {
        ...req,
        headers: {
          ...req.headers,
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        },
      },
      ORIGIN,
      3000
    )
  ).toBe(true);
  expect(
    gatewayRequestAllowed(
      { ...req, headers: { host: '127.0.0.1:3000', origin: ORIGIN } },
      ORIGIN,
      3000
    )
  ).toBe(false);
  expect(
    gatewayRequestAllowed(
      {
        ...req,
        headers: { host: '127.0.0.1:3000', origin: ORIGIN },
        socket: { remoteAddress: '127.0.0.1' },
      },
      ORIGIN,
      3000
    )
  ).toBe(true);
});

test('credential rotation revokes old MFA sessions and backup codes without replacing unrelated accounts', async () => {
  const { provisionHostedAccounts } = require('../../scripts/exchange-hosted-preview.cjs');
  const { hasCurrentOtpAccount } = require('../../middleware/exchangeSession');
  const account = fixtureAccounts('c'.repeat(64))[0];
  const now = '2026-12-27T20:01:00Z';
  const before = Date.parse('2026-12-27T20:00:00Z');
  const prior = {
    id: account.id,
    email: account.email,
    role: account.role,
    verified: true,
    twoFactorEnabled: true,
    exchangeHostedPreviewOnly: true,
    passwordHash: 'invalid-old-hash',
    twoFactorBackupCodes: ['old-recovery'],
    twoFactorSetupSessionId: 'old-setup',
  };
  const db = {
    withTransaction: async fn => fn(),
    findOne: jest.fn(async () => prior),
    updateOne: jest.fn(async () => true),
    insertOne: jest.fn(),
  };
  const oldClaim = {
    id: account.id,
    amr: ['pwd', 'otp'],
    auth_time: before / 1000,
    auth_time_ms: before,
  };
  expect(hasCurrentOtpAccount(oldClaim, prior, before + 1000)).toBe(true);
  await provisionHostedAccounts(db, [account], now);
  const [collection, filter, update] = db.updateOne.mock.calls[0];
  expect(collection).toBe('users');
  expect(filter).toMatchObject({ id: account.id, exchangeHostedPreviewOnly: true });
  expect(update.$unset).toEqual({ twoFactorBackupCodes: '', twoFactorSetupSessionId: '' });
  expect(update.$set.passwordChangedAt).toBe(now);
  expect(update.$set.twoFactorChangedAt).toBe(now);
  expect(hasCurrentOtpAccount(oldClaim, { ...prior, ...update.$set }, Date.parse(now) + 1000)).toBe(
    false
  );
  db.findOne.mockResolvedValue({ ...prior, exchangeHostedPreviewOnly: false });
  await expect(provisionHostedAccounts(db, [account], now)).rejects.toThrow('collision');
  expect(db.updateOne).toHaveBeenCalledTimes(1);
  expect(db.insertOne).not.toHaveBeenCalled();
});

test('cross-site direct document navigation never reaches API or traversal aliases', () => {
  const req = {
    method: 'GET',
    headers: {
      host: new URL(ORIGIN).host,
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    },
    socket: { remoteAddress: '192.0.2.10' },
  };
  for (const url of [
    '/api/v1/auth/me',
    '/%61pi/exchange/v1/workspace',
    '/public/../api',
    '/internal/test',
    '/%252e%252e/admin',
  ]) {
    expect(gatewayRequestAllowed({ ...req, url }, ORIGIN, 3000)).toBe(false);
  }
  expect(gatewayRequestAllowed({ ...req, url: '/exchange-info' }, ORIGIN, 3000)).toBe(true);
});
