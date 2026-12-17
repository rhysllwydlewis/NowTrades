'use strict';
// The NowTrades document interface is PostgreSQL-only. These tests exercise
// configuration and failed startup without contacting any external database.
describe('NowTrades PostgreSQL configuration', () => {
  const original = process.env;
  beforeEach(() => {
    jest.resetModules();
    process.env = { ...original, NODE_ENV: 'production' };
    delete process.env.DATABASE_URL;
    delete process.env.NOWTRADES_LOCAL_ACCEPTANCE;
  });
  afterEach(() => {
    process.env = original;
  });

  test('imports offline without connecting', () => {
    const db = require('../../db');
    expect(db.isConnected()).toBe(false);
    expect(db.getConnectionState()).toBe('disconnected');
    expect(db.getConnectionError()).toBeNull();
  });
  test.each(['production', 'development', 'test'])(
    'never connects to retired MongoDB in %s',
    async mode => {
      process.env.NODE_ENV = mode;
      process.env.MONGODB_URI = 'mongodb+srv://cluster.invalid/old';
      process.env.MONGODB_LOCAL_URI = 'mongodb://localhost/old';
      const db = require('../../db');
      expect(db.isMongoAvailable()).toBe(false);
      await expect(db.connect()).rejects.toThrow(/DATABASE_URL/);
      expect(db.isConnected()).toBe(false);
      expect(db.getConnectionState()).toBe('error');
      expect(db.getConnectionError()).toMatch(/DATABASE_URL/);
    }
  );
  test.each([
    ['not a URL', /Invalid PostgreSQL/],
    ['mongodb://cluster.invalid/db', /PostgreSQL URL required/],
    ['mysql://cluster.invalid/db', /PostgreSQL URL required/],
    ['postgres://localhost/db', /Local database/],
    ['postgres://127.0.0.1/db', /Local database/],
    ['postgres://[::1]/db', /Local database/],
    ['postgres://<username>:<password>@example.invalid/db', /Placeholder/],
    ['postgres://example.invalid/', /database name/],
    ['postgres://example.invalid/db/path', /database name/],
  ])('rejects invalid production configuration: %s', async (url, reason) => {
    process.env.DATABASE_URL = url;
    const db = require('../../db');
    expect(db.isMongoAvailable()).toBe(false);
    await expect(db.connect()).rejects.toThrow(reason);
    expect(db.getConnectionState()).toBe('error');
  });
  test.each(['postgres', 'postgresql'])(
    'accepts %s with TLS and does not disclose credentials',
    scheme => {
      process.env.DATABASE_URL = `${scheme}://user:fixture@example.invalid/projects?sslmode=disable`;
      const db = require('../../db');
      expect(db.isMongoAvailable()).toBe(true);
      expect(db.getConnectionDetails()).toEqual({
        host: 'example.invalid',
        dbName: 'projects',
        engine: 'postgresql',
      });
      expect(require('../../scripts/neon-adapter/config')().url.searchParams.get('sslmode')).toBe(
        'verify-full'
      );
      expect(db.isConnected()).toBe(false);
    }
  );
  test('permits a loopback URL only with TLS by default in development', () => {
    process.env.NODE_ENV = 'development';
    process.env.DATABASE_URL = 'postgresql://127.0.0.1/dev';
    expect(require('../../db').isMongoAvailable()).toBe(true);
    expect(require('../../scripts/neon-adapter/config')().url.searchParams.get('sslmode')).toBe(
      'verify-full'
    );
  });
  test.each([
    { NODE_ENV: 'production' },
    { CI: 'false' },
    { E2E_MODE: 'partial' },
    { DATABASE_URL: 'postgres://example.invalid/nowtrades_e2e' },
    { DATABASE_URL: 'postgres://127.0.0.1/other' },
    { DATABASE_URL: 'postgres://127.0.0.1/nowtrades_e2e?sslmode=disable' },
    {},
  ])('isolated CI opt-in enforces service boundaries: %j', overrides => {
    Object.assign(
      process.env,
      {
        NODE_ENV: 'test',
        CI: 'true',
        E2E_MODE: 'full',
        NOWTRADES_LOCAL_ACCEPTANCE: 'true',
        DATABASE_URL: 'postgresql://127.0.0.1/nowtrades_e2e',
      },
      overrides
    );
    const config = require('../../scripts/neon-adapter/config');
    if (Object.keys(overrides).length) {
      expect(() => config()).toThrow(/Local/);
    } else {
      expect(config().url.searchParams.get('sslmode')).toBe('disable');
    }
  });
});
