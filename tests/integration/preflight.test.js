/**
 * Integration tests for `scripts/preflight.mjs`.
 *
 * Effort 8.3 — config hygiene. Verifies that the preflight validator:
 *   - Warns (but exits 0) in non-production when placeholders / short secrets exist.
 *   - Fails hard (exits 1) in NODE_ENV=production with the same misconfiguration.
 *   - Exits 0 when all required config is set and placeholder-free.
 */

'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

const PREFLIGHT = path.join(__dirname, '../../scripts/preflight.mjs');

function runPreflight(env) {
  // Start from a clean slate so the parent process's env doesn't leak in
  // (e.g. a real JWT_SECRET from .env would mask missing-secret tests).
  const cleanEnv = { PATH: process.env.PATH, HOME: process.env.HOME, ...env };
  return spawnSync('node', [PREFLIGHT], {
    encoding: 'utf8',
    env: cleanEnv,
  });
}

describe('scripts/preflight.mjs', () => {
  const baseProductionEnv = {
    NODE_ENV: 'production',
    JWT_SECRET: 'a'.repeat(40),
    DATABASE_URL: 'postgresql://ci_user:ci_pass@db.example.invalid/nowtrades',
    BASE_URL: 'https://nowtrades.com',
    REDIS_URL: 'redis://127.0.0.1:6379',
    POSTMARK_API_KEY: 'test-postmark-token',
    ...require('../fixtures/operator-publication.cjs'),
    BUSINESS_PHONE: '+44 20 7946 0000',
  };

  it('exits 0 in development when config is missing (warns only)', () => {
    const result = runPreflight({ NODE_ENV: 'development' });
    expect(result.status).toBe(0);
    // Missing JWT_SECRET should be flagged as a warning
    expect(result.stderr).toMatch(/JWT_SECRET/);
  });

  it('exits 1 in production when JWT_SECRET is missing', () => {
    const result = runPreflight({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://ci_user:ci_pass@db.example.invalid/nowtrades',
      BASE_URL: 'https://nowtrades.com',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/JWT_SECRET/);
    expect(result.stderr).toMatch(/Refusing to start/);
  });

  it('exits 1 in production when a placeholder value is in env', () => {
    const result = runPreflight({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(40),
      DATABASE_URL: 'postgresql://ci_user:ci_pass@db.example.invalid/nowtrades',
      BASE_URL: 'https://nowtrades.com',
      STRIPE_SECRET_KEY: 'REPLACE_ME_stripe_key',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/placeholder/i);
    expect(result.stderr).toMatch(/STRIPE_SECRET_KEY/);
  });

  it('exits 1 in production when a secret is too short', () => {
    const result = runPreflight({
      NODE_ENV: 'production',
      JWT_SECRET: 'short',
      DATABASE_URL: 'postgresql://ci_user:ci_pass@db.example.invalid/nowtrades',
      BASE_URL: 'https://nowtrades.com',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/at least 32 characters/);
  });

  it('exits 1 in production when a forbidden default secret is used', () => {
    const result = runPreflight({
      NODE_ENV: 'production',
      JWT_SECRET: 'change-me-in-production',
      DATABASE_URL: 'postgresql://ci_user:ci_pass@db.example.invalid/nowtrades',
      BASE_URL: 'https://nowtrades.com',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/forbidden default/);
  });

  it('permits an approved sole trader without a company number or registered office', () => {
    expect(runPreflight(baseProductionEnv).status).toBe(0);
  });

  it.each([
    ['PUBLIC_OPERATOR_TYPE', 'limited-company'],
    ['PUBLIC_OPERATOR_TYPE', ''],
    ['PUBLIC_OPERATOR_DETAILS_APPROVED', 'false'],
    ['PUBLIC_OPERATOR_LEGAL_NAME', ''],
    ['PUBLIC_OPERATOR_BUSINESS_ADDRESS_LINE1', ''],
    ['PUBLIC_OPERATOR_BUSINESS_ADDRESS_LINE1', 'PO Box 42'],
    ['PUBLIC_OPERATOR_BUSINESS_CITY', ''],
    ['PUBLIC_OPERATOR_BUSINESS_POSTCODE', 'not a postcode'],
    ['PUBLIC_OPERATOR_BUSINESS_EMAIL', ''],
    ['PUBLIC_OPERATOR_BUSINESS_EMAIL', 'not-an-address'],
    ['PUBLIC_OPERATOR_BUSINESS_EMAIL', 'operator@example.invalid'],
    ['PUBLIC_OPERATOR_BUSINESS_EMAIL', 'operator@child.example.org'],
  ])(
    'blocks production for invalid %s even when legacy corporate data is supplied',
    (key, value) => {
      const result = runPreflight({
        ...baseProductionEnv,
        COMPANY_NUMBER: '12345678',
        REGISTERED_OFFICE: 'Private legacy office',
        BUSINESS_ADDRESS_LINE1: 'Private legacy address',
        [key]: value,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(key);
      expect(result.stderr).not.toContain('Private legacy');
    }
  );

  it.each([
    '',
    'mongodb://db.example.invalid/nowtrades',
    'postgresql://localhost/nowtrades',
    'postgresql://ci_user:%3Cpassword%3E@db.example.invalid/nowtrades',
  ])('rejects a missing or invalid production PostgreSQL URL', DATABASE_URL => {
    const result = runPreflight({ ...baseProductionEnv, DATABASE_URL });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/DATABASE_URL/);
    if (DATABASE_URL) {
      expect(result.stderr).not.toContain(DATABASE_URL);
    }
  });

  it('does not print a configuration value even if it matches a placeholder pattern', () => {
    const value = 'REPLACE_ME_sensitive_test_value_42';
    const result = runPreflight({
      ...baseProductionEnv,
      STRIPE_SECRET_KEY: value,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/STRIPE_SECRET_KEY contains a placeholder/);
    expect(result.stderr).not.toContain(value);
  });

  it('exits 1 in production when REDIS_URL is missing', () => {
    const result = runPreflight({
      ...baseProductionEnv,
      REDIS_URL: '',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/REDIS_URL/);
  });

  it('exits 1 in production when POSTMARK_API_KEY is missing', () => {
    const result = runPreflight({
      ...baseProductionEnv,
      POSTMARK_API_KEY: '',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/POSTMARK_API_KEY/);
  });

  it.each(['POSTMARK_API_TEST', ' postmark_api_test '])(
    'rejects the non-delivering Postmark API test token only in production',
    token => {
      const result = runPreflight({ ...baseProductionEnv, POSTMARK_API_KEY: token });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('POSTMARK_API_KEY');
      expect(result.stderr.toUpperCase()).not.toContain(token.trim().toUpperCase());
      expect(runPreflight({ NODE_ENV: 'development', POSTMARK_API_KEY: token }).status).toBe(0);
    }
  );

  it.each([
    'https://event-flow.co.uk',
    'https://nowtrades-demo.onrender.com',
    'http://nowtrades.com',
    'https://nowtrades.com.invalid',
    'https://someone@nowtrades.com',
    'https://nowtrades.com/path',
  ])('rejects a non-production origin without printing the value', BASE_URL => {
    const result = runPreflight({ ...baseProductionEnv, BASE_URL });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/BASE_URL/);
    expect(result.stderr).not.toContain(BASE_URL);
  });

  it('permits either first-party HTTPS origin and requires the same canonical origin', () => {
    const base = baseProductionEnv;
    expect(
      runPreflight({
        ...base,
        BASE_URL: 'https://www.nowtrades.com/',
        CANONICAL_BASE_URL: 'https://www.nowtrades.com',
      }).status
    ).toBe(0);
    expect(runPreflight({ ...base, CANONICAL_BASE_URL: 'https://www.nowtrades.com' }).status).toBe(
      1
    );
  });

  it.each([
    ['NOWTRADES_PRIVATE_DEMO', 'true'],
    ['NOWTRADES_LOCAL_ACCEPTANCE', 'true'],
    ['EXCHANGE_HOSTED_PREVIEW', 'true'],
    ['EXCHANGE_LOCAL_PREVIEW', 'true'],
    ['EXCHANGE_MODE', 'sandbox'],
    ['EXCHANGE_MODE', 'live'],
    ['EXCHANGE_SIMULATOR', 'enabled'],
    ['ALLOW_DEGRADED_STARTUP', 'true'],
  ])('fails production preflight for isolated preview or bypass configuration %s', (key, value) => {
    const result = runPreflight({ ...baseProductionEnv, [key]: value });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(key);
  });

  it('rejects an unsafe production queue namespace', () => {
    const result = runPreflight({
      ...baseProductionEnv,
      EVENTFLOW_QUEUE_NAMESPACE: 'eventflow production with spaces',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/EVENTFLOW_QUEUE_NAMESPACE/);
  });
});
