/** @jest-environment node */
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '../..');
const fixtureOperator = require('../fixtures/operator-publication.cjs');

test.each([
  [
    'production sole trader without permission to disclose',
    {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://synthetic@reserved.example.invalid/fixture',
      BASE_URL: 'https://nowtrades.com',
      ...fixtureOperator,
      PUBLIC_OPERATOR_DETAILS_APPROVED: 'false',
    },
    'Missing/invalid: PUBLIC_OPERATOR_DETAILS_APPROVED',
  ],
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
    'development invalid PostgreSQL URI',
    { NODE_ENV: 'development', DATABASE_URL: 'not-a-database-uri' },
    'Invalid PostgreSQL database configuration',
  ],
  [
    'development placeholder PostgreSQL URI',
    {
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://<username>:<password>@127.0.0.1:1/fixture',
    },
    'Invalid PostgreSQL database configuration',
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
    if (config.DATABASE_URL) {
      expect(logs).not.toContain(config.DATABASE_URL);
    }
  },
  9000
);

test.each(['legacy-sensitive-value-not-a-uri', 'mongodb://username:password@127.0.0.1:1/unused'])(
  'valid PostgreSQL startup ignores the unused legacy connection value %s',
  legacy => {
    const child = spawnSync(
      process.execPath,
      ['--require', './tests/fixtures/server-startup-db-failure.cjs', 'server.js'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 15000,
        env: {
          PATH: process.env.PATH,
          ...fixtureOperator,
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://synthetic@reserved.example.invalid/fixture',
          MONGODB_URI: legacy,
          JWT_SECRET: 'isolated-db-launch-fixture-secret-not-production',
          BASE_URL: 'https://nowtrades.com',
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
    expect(logs).not.toContain(legacy);
    expect(logs).not.toContain(`${legacy.substring(0, 10)}...`);
  },
  17000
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
          ...fixtureOperator,
          NODE_ENV,
          FIXTURE_SIGNAL_DURING_ROLLBACK: signal,
          DATABASE_URL: 'postgresql://synthetic@reserved.example.invalid/fixture',
          JWT_SECRET: 'isolated-db-launch-fixture-secret-not-production',
          BASE_URL: 'https://nowtrades.com',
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

test('a signal after database verification but before traffic admission cancels remaining startup', () => {
  const child = spawnSync(
    process.execPath,
    ['--require', './tests/fixtures/server-signal-before-websocket.cjs', 'server.js'],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 7000,
      env: {
        PATH: process.env.PATH,
        ...fixtureOperator,
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://synthetic@reserved.example.invalid/fixture',
        JWT_SECRET: 'isolated-db-launch-fixture-secret-not-production',
        BASE_URL: 'https://nowtrades.com',
        EMAIL_ENABLED: 'false',
        WEBSOCKET_MODE: 'v2',
        PORT: '0',
      },
    }
  );
  expect(child.error).toBeUndefined();
  const logs = child.stdout + child.stderr;
  expect(child.status).toBe(1);
  expect(logs).toContain('Synthetic WebSocket acquisition pending');
  expect(logs).toContain('SIGTERM signal received: closing HTTP server');
  expect(logs).toContain('Synthetic post-verification shutdown completed');
  expect(logs).not.toContain('Unexpected WebSocket initialisation');
  expect(logs).not.toContain('Database seeding complete');
}, 9000);

test.each([
  [false, false],
  [true, false],
  [false, true],
])(
  'signals drain job and badge work once (failure: %s, legacy opt in: %s)',
  (throwDuringDrain, migrateLegacy) => {
    const child = spawnSync(
      process.execPath,
      ['--require', './tests/fixtures/server-signal-scheduler-drain.cjs', 'server.js'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 9000,
        env: {
          PATH: process.env.PATH,
          ...fixtureOperator,
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://synthetic@reserved.example.invalid/fixture',
          JWT_SECRET: 'isolated-db-launch-fixture-secret-not-production',
          BASE_URL: 'https://nowtrades.com',
          EMAIL_ENABLED: 'false',
          WEBSOCKET_MODE: 'off',
          PORT: '0',
          BADGE_EVAL_INTERVAL_HOURS: '97',
          FIXTURE_THROW_DURING_DRAIN: String(throwDuringDrain),
          FIXTURE_VERIFY_LEGACY_MIGRATION: String(migrateLegacy),
          LEGACY_STARTUP_MIGRATION: String(migrateLegacy),
        },
      }
    );
    const logs = child.stdout + child.stderr;
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(throwDuringDrain ? 1 : 0);
    expect(logs).toContain(`Event loop drained naturally: ${throwDuringDrain ? 1 : 0}`);
    if (migrateLegacy) {
      const writes = [...logs.matchAll(/Synthetic legacy insert (threads|messages) (.+)/g)];
      expect(writes.map(([, table, doc]) => [table, JSON.parse(doc)])).toEqual([
        [
          'threads',
          expect.objectContaining({
            id: 'new-thread',
            participants: ['customer', 'trader'],
            status: 'open',
          }),
        ],
        [
          'messages',
          expect.objectContaining({
            id: 'new-message',
            senderId: 'trader',
            content: 'Synthetic message',
            readBy: [],
            status: 'sent',
          }),
        ],
      ]);
      expect(logs).toContain('Migrated 1 threads and 1 messages');
    } else {
      expect(logs).not.toContain('Running legacy');
    }
    if (throwDuringDrain) {
      expect(logs).toContain('Uncaught exception during server operation');
    }
    for (const mark of [
      'Badge evaluation entered',
      'Tracked badge timer cleared',
      'Action prompt drain started',
      'Startup registry drain started',
      'Synthetic startup work entered',
      'Synthetic startup work completed',
      'Real scheduled job entered',
      'Real scheduled job completed',
      'Global scheduled job drain started',
      'Global scheduled job drain completed',
      'Database cleanup started',
      'Cache cleanup started',
    ]) {
      expect(logs.split(mark)).toHaveLength(2);
    }
    expect(logs).toContain('SIGTERM signal received');
    expect(logs).toContain('SIGINT signal received');
    expect(logs).toContain('Startup registry admitted after shutdown: false');
    expect(logs).not.toContain('Unexpected startup work after shutdown');
    expect(logs.indexOf('Action prompt drain started')).toBeLessThan(
      logs.indexOf('Global scheduled job drain started')
    );
    for (const mark of ['Database cleanup started', 'Cache cleanup started']) {
      expect(logs.indexOf('Global scheduled job drain completed')).toBeLessThan(logs.indexOf(mark));
      expect(logs.indexOf('Scheduled badge evaluation complete')).toBeLessThan(logs.indexOf(mark));
      expect(logs.indexOf('Synthetic startup work completed')).toBeLessThan(logs.indexOf(mark));
    }
  },
  11000
);
