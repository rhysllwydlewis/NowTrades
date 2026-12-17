'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '../..');
let fixtureDirectory;

beforeEach(() => {
  fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nowtrades-audit-'));
  fs.writeFileSync(
    path.join(fixtureDirectory, 'mock-fetch.cjs'),
    `global.fetch = async (url, options) => {
      if (options.redirect !== 'manual') throw Error('Expected manual redirect handling');
      const parsed = new URL(url);
      if (parsed.protocol === 'http:') return new Response('', {status: 308, headers: {location: 'https://' + parsed.hostname + '/'}});
      const status = parsed.pathname === '/this-should-404' ? 404 :
        parsed.pathname === '/api/ready' && process.env.FIXTURE_NOT_READY === '1' ? 503 : 200;
      return new Response('{}', {status, headers: {
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'content-security-policy': "frame-ancestors 'none'",
        'permissions-policy': 'geolocation=(), camera=()',
        'strict-transport-security': 'max-age=31536000; includeSubDomains',
      }});
    };`
  );
  fs.writeFileSync(
    path.join(fixtureDirectory, 'npm'),
    `#!/usr/bin/env node
    console.error('npm warn config example warning on stderr');
    console.log(process.env.FIXTURE_AUDIT);
    process.exit(Number(process.env.FIXTURE_AUDIT_STATUS || '0'));
    `,
    { mode: 0o755 }
  );
});

afterEach(() => fs.rmSync(fixtureDirectory, { recursive: true, force: true }));

function run(overrides = {}, args = ['--remote']) {
  const { AUDIT_TARGET: _unused, ...parentEnv } = process.env;
  return spawnSync(
    process.execPath,
    [
      '--require',
      path.join(fixtureDirectory, 'mock-fetch.cjs'),
      'scripts/go-live-audit.mjs',
      ...args,
    ],
    {
      cwd: root,
      env: {
        ...parentEnv,
        PATH: `${fixtureDirectory}${path.delimiter}${process.env.PATH}`,
        FIXTURE_AUDIT: JSON.stringify({
          metadata: { vulnerabilities: { critical: 0, high: 0, moderate: 0, low: 0 } },
        }),
        NODE_USE_ENV_PROXY: '0',
        ...overrides,
      },
      encoding: 'utf8',
      timeout: 10_000,
    }
  );
}

test('remote audits refuse to assume the legacy production target or accept credentials in URLs', () => {
  expect(run().stderr).toContain('explicit HTTPS origin');
  for (const AUDIT_TARGET of [
    'https://www.event-flow.co.uk',
    'https://event-flow.co.uk.',
    'https://user:secret@example.test',
    'https://example.test/path',
  ]) {
    const result = run({ AUDIT_TARGET });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('AUDIT_TARGET must be an HTTPS origin');
    expect(result.stdout).not.toContain('Target :');
    expect(result.stderr).not.toContain('user:secret');
  }
});

test('a healthy preview and valid audit report pass, with a 308 HTTPS redirect', () => {
  const result = run({ AUDIT_TARGET: 'https://example.test' });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('/api/ready → 200');
  expect(result.stdout).toContain('HTTP→HTTPS redirect (308');
  expect(result.stdout).toContain('All checks for this audit mode passed');
});

test('a 503 readiness response is a failure for a hosted target', () => {
  const result = run({ AUDIT_TARGET: 'https://example.test', FIXTURE_NOT_READY: '1' });
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('expected 200, got 503');
});

test.each([
  ['invalid output', 'not-json', '1'],
  ['registry response', '{"error":{"code":"E503"},"metadata":{"vulnerabilities":{}}}', '1'],
  [
    'unexpected exit status with seemingly valid data',
    '{"metadata":{"vulnerabilities":{"critical":0,"high":0,"moderate":0,"low":0}}}',
    '42',
  ],
])('fails closed with %s from npm audit', (_label, FIXTURE_AUDIT, FIXTURE_AUDIT_STATUS) => {
  const result = run({ AUDIT_TARGET: 'https://example.test', FIXTURE_AUDIT, FIXTURE_AUDIT_STATUS });
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('no valid vulnerability report received');
});

test('local audit refuses a non-fixture database before starting the application', () => {
  const result = run(
    {
      NODE_ENV: 'test',
      JWT_SECRET: 'local-fixture-audit-secret-not-production',
      BASE_URL: 'http://localhost:3600',
      DATABASE_URL: 'postgresql://fixture:secret@example.test/app',
      NOWTRADES_LOCAL_ACCEPTANCE: 'false',
    },
    []
  );
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('only accept the isolated PostgreSQL test fixture');
  expect(result.stdout).not.toContain('Local Server Startup');
  expect(result.stderr).not.toContain('fixture:secret');
});
