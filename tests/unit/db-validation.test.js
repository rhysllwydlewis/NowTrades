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
    delete process.env.EXCHANGE_LOCAL_PREVIEW;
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
  describe('isolated local Exchange preview', () => {
    beforeEach(() => {
      Object.assign(process.env, {
        NODE_ENV: 'development',
        EXCHANGE_MODE: 'sandbox',
        EXCHANGE_LOCAL_PREVIEW: 'true',
        DATABASE_URL:
          'postgresql://nt_exchange_local:fictional-local-password-example@127.0.0.1:55434/nowtrades_exchange_local',
      });
    });
    test('permits only the dedicated fresh loopback database without TLS', () => {
      const result = require('../../scripts/neon-adapter/config')();
      expect(result.localPreview).toBe(true);
      expect(result.localAcceptance).toBe(false);
      expect(result.url.searchParams.get('sslmode')).toBe('disable');
    });
    test('does not reuse a locally cached pool after destination or mode changes', async () => {
      const db = require('../../db');
      expect(() => db.assertLocalPreviewConnection()).not.toThrow();
      expect(db.isConnected()).toBe(false);
      process.env.DATABASE_URL = process.env.DATABASE_URL.replace(':55434', ':55435');
      expect(() => db.assertLocalPreviewConnection()).toThrow(/another environment/);
      await expect(db.connect()).rejects.toThrow(/another environment/);
      expect(db.isConnected()).toBe(false);
      delete process.env.EXCHANGE_LOCAL_PREVIEW;
      await expect(db.connect()).rejects.toThrow(/outside its isolated environment/);
      expect(db.isConnected()).toBe(false);
      await db.close();
    });
    test('refuses a cached remote configuration with the same database name before connecting', () => {
      const localUrl = process.env.DATABASE_URL;
      delete process.env.EXCHANGE_LOCAL_PREVIEW;
      process.env.DATABASE_URL =
        'postgres://nt_exchange_local:fictional-local-password-example@remote.invalid:55434/nowtrades_exchange_local';
      // Loading the adapter creates a pool, but no connection is opened.
      const cached = require('../../scripts/neon-adapter');
      expect(cached.isConnected()).toBe(false);
      process.env.EXCHANGE_LOCAL_PREVIEW = 'true';
      process.env.DATABASE_URL = localUrl;
      const db = require('../../db');
      expect(() => db.assertLocalPreviewConnection()).toThrow(/another environment/);
      expect(cached.isConnected()).toBe(false);
    });
    test.each([
      { NODE_ENV: 'production' },
      { EXCHANGE_MODE: 'disabled' },
      { EXCHANGE_SIMULATOR: 'enabled' },
      { MONGODB_URI: 'mongodb://another.invalid/db' },
      { MONGODB_LOCAL_URI: 'mongodb://localhost/other' },
      { PGHOSTADDR: '127.0.0.2' },
      { PGOPTIONS: '-c search_path=other' },
      { pgSslMode: 'disable' },
      {
        DATABASE_URL:
          'postgres://nt_exchange_local:fictional-local-password-example@127.0.0.1:0/nowtrades_exchange_local',
      },
      {
        DATABASE_URL:
          'postgres://nt_exchange_local:fictional-local-password-example@external.invalid:55434/nowtrades_exchange_local',
      },
      {
        DATABASE_URL:
          'postgres://nt_exchange_local:fictional-local-password-example@127.0.0.1:5432/nowtrades_exchange_local',
      },
      {
        DATABASE_URL:
          'postgres://nt_exchange_local:fictional-local-password-example@127.0.0.1:55434/other',
      },
      {
        DATABASE_URL:
          'postgres://other:fictional-local-password-example@127.0.0.1:55434/nowtrades_exchange_local',
      },
      {
        DATABASE_URL: 'postgres://nt_exchange_local:short@127.0.0.1:55434/nowtrades_exchange_local',
      },
      {
        DATABASE_URL:
          'postgres://nt_exchange_local:fictional-local-password-example@127.0.0.1:55434/nowtrades_exchange_local?sslmode=disable',
      },
    ])('rejects unsafe isolated runtime configuration: %j', override => {
      Object.assign(process.env, override);
      expect(() => require('../../scripts/neon-adapter/config')()).toThrow(/Local/);
    });
  });
});
