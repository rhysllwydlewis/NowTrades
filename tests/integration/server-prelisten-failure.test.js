/** @jest-environment node */
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '../..');

test.each([
  [
    'production degraded startup',
    { NODE_ENV: 'production', ALLOW_DEGRADED_STARTUP: 'true' },
    'Unsafe degraded startup in production',
  ],
  [
    'production legacy MongoDB-only configuration',
    { NODE_ENV: 'production', MONGODB_URI: 'mongodb://127.0.0.1:1/fixture' },
    'Missing/invalid: DATABASE_URL (valid PostgreSQL connection URL)',
  ],
  [
    'production rejects an invalid PostgreSQL URL',
    { NODE_ENV: 'production', DATABASE_URL: 'mysql://127.0.0.1:1/fixture' },
    'Missing/invalid: DATABASE_URL (valid PostgreSQL connection URL)',
  ],
  [
    'invalid legacy database URI',
    { NODE_ENV: 'development', MONGODB_URI: 'not-a-database-uri' },
    'Invalid database connection URI format',
  ],
  [
    'placeholder legacy database URI',
    { NODE_ENV: 'development', MONGODB_URI: 'mongodb://username:password@127.0.0.1:1/fixture' },
    'Database connection URI contains placeholder values',
  ],
])(
  'fails %s before opening HTTP and reports the original reason',
  (_label, config, reason) => {
    const child = spawnSync(process.execPath, ['server.js'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 7000,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'development',
        JWT_SECRET: 'isolated-prelisten-fixture-secret-not-production',
        BASE_URL: 'https://nowtrades.example.invalid',
        EMAIL_ENABLED: 'false',
        WEBSOCKET_MODE: 'off',
        PORT: '0',
        ...config,
      },
    });
    const logs = child.stdout + child.stderr;
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(logs).toContain(reason);
    expect(logs).not.toContain('Server is now accepting requests');
  },
  9000
);

test.each([
  ['production', ''],
  ['development', ''],
  ['production', 'SIGTERM'],
  ['production', 'SIGINT'],
])(
  'the %s server preserves failed configured PostgreSQL startup during rollback (signal: %s)',
  (NODE_ENV, signal) => {
    const child = spawnSync(
      process.execPath,
      ['--require', './tests/fixtures/server-startup-db-failure.cjs', 'server.js'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 15000,
        env: {
          PATH: process.env.PATH,
          NODE_ENV,
          FIXTURE_SIGNAL_DURING_ROLLBACK: signal,
          DATABASE_URL: 'postgresql://synthetic@reserved.example.invalid/fixture',
          JWT_SECRET: 'isolated-db-launch-fixture-secret-not-production',
          BASE_URL: 'https://nowtrades.example.invalid',
          EMAIL_ENABLED: 'false',
          WEBSOCKET_MODE: 'off',
          PORT: '0',
        },
      }
    );
    const logs = child.stdout + child.stderr;
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(logs).toContain('Server is now accepting requests');
    expect(logs).toContain('Required PostgreSQL startup failed; closing the server');
    expect(logs.match(/Synthetic database cleanup completed/g)).toHaveLength(1);
    if (signal) {
      expect(logs).toContain(`${signal} signal received: closing HTTP server`);
      expect(logs.indexOf('Synthetic database cleanup started')).toBeLessThan(
        logs.indexOf(`${signal} signal received`)
      );
    }
    expect(logs).not.toContain('Background initialization complete');
  },
  17000
);

test('a signal cancels optional WebSocket and scheduler startup after the database is verified', () => {
  const child = spawnSync(
    process.execPath,
    ['--require', './tests/fixtures/server-signal-before-websocket.cjs', 'server.js'],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 7000,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://synthetic@reserved.example.invalid/fixture',
        JWT_SECRET: 'isolated-db-launch-fixture-secret-not-production',
        BASE_URL: 'https://nowtrades.example.invalid',
        EMAIL_ENABLED: 'false',
        WEBSOCKET_MODE: 'v2',
        PORT: '0',
      },
    }
  );
  expect(child.error).toBeUndefined();
  const logs = child.stdout + child.stderr;
  expect(child.status).toBe(0);
  expect(logs).toContain('Synthetic WebSocket acquisition pending');
  expect(logs).toContain('SIGTERM signal received: closing HTTP server');
  expect(logs).toContain('Synthetic post-verification shutdown completed');
  expect(logs).not.toContain('Unexpected WebSocket initialisation');
  expect(logs).not.toContain('Database seeding complete');
}, 9000);
