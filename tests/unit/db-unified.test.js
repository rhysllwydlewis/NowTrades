/**
 * Unit tests for database unified layer status caching
 */

describe('Database Unified - Status Caching', () => {
  // Mock the dependencies
  let dbUnified;
  let mockDb;
  let mockStore;
  let previousEnv;

  beforeEach(() => {
    // These cases deliberately exercise unconfigured offline development
    // storage, even when the outer CI job supplies a required PostgreSQL URL.
    previousEnv = process.env;
    process.env = { ...previousEnv, NODE_ENV: 'test' };
    delete process.env.DATABASE_URL;
    delete process.env.NOWTRADES_PRIVATE_DEMO;
    delete process.env.NOWTRADES_LOCAL_ACCEPTANCE;

    // Clear the module cache to reset state between tests
    jest.resetModules();

    // Mock the dependencies
    mockDb = {
      isMongoAvailable: jest.fn(() => false),
      connect: jest.fn(),
    };
    mockStore = {
      uid: jest.fn(prefix => `${prefix}_test_123`),
    };

    // Mock the required modules
    jest.mock('../../db', () => mockDb);
    jest.mock('../../store', () => mockStore);

    // Require the module under test after mocking
    dbUnified = require('../../db-unified');
  });

  afterEach(() => {
    process.env = previousEnv;
    jest.clearAllMocks();
  });

  describe('getDatabaseStatus', () => {
    it('should return not_started state before initialization', () => {
      const status = dbUnified.getDatabaseStatus();

      expect(status).toBeDefined();
      expect(status.state).toBe('not_started');
      expect(status.type).toBe('unknown');
      expect(status.connected).toBe(false);
      expect(status.error).toBeNull();
    });

    it('should return completed state after successful initialization', async () => {
      // Initialize the database (will use local fallback)
      await dbUnified.initializeDatabase();

      const status = dbUnified.getDatabaseStatus();

      expect(status.state).toBe('completed');
      expect(status.type).toBe('local');
      expect(status.connected).toBe(true);
      expect(status.error).toBeNull();
    });

    it('should return same status on multiple calls without re-initializing', async () => {
      // Initialize once
      await dbUnified.initializeDatabase();

      // Get status multiple times
      const status1 = dbUnified.getDatabaseStatus();
      const status2 = dbUnified.getDatabaseStatus();
      const status3 = dbUnified.getDatabaseStatus();

      // All should be identical
      expect(status1).toEqual(status2);
      expect(status2).toEqual(status3);

      // All should show completed/connected state
      expect(status1.state).toBe('completed');
      expect(status1.connected).toBe(true);
      expect(status2.state).toBe('completed');
      expect(status2.connected).toBe(true);
      expect(status3.state).toBe('completed');
      expect(status3.connected).toBe(true);
    });

    it('should cache the database type correctly', async () => {
      await dbUnified.initializeDatabase();

      const status = dbUnified.getDatabaseStatus();
      const type = dbUnified.getDatabaseType();

      expect(status.type).toBe(type);
      expect(status.type).toBe('local');
    });
  });

  it.each([{ requireRollback: true }, { lockCollections: ['community_discussions'] }])(
    'refuses transaction guarantees on local JSON storage: %j',
    async options => {
      const work = jest.fn();
      await expect(dbUnified.withTransaction(work, options)).rejects.toMatchObject({
        code: 'TRANSACTION_REQUIRED',
        status: 503,
      });
      expect(work).not.toHaveBeenCalled();
    }
  );

  describe('initializeDatabase caching', () => {
    it('should only initialize once on multiple calls', async () => {
      // Call initialize multiple times
      const result1 = await dbUnified.initializeDatabase();
      await expect(dbUnified.initializeDatabase()).resolves.toBe('local');
      const result3 = await dbUnified.initializeDatabase();

      // All should return the same type
      expect(result1).toBe('local');
      expect(result3).toBe('local');
      expect(mockDb.connect).not.toHaveBeenCalled();

      // Status should show completed state
      const status = dbUnified.getDatabaseStatus();
      expect(status.state).toBe('completed');
      expect(status.connected).toBe(true);
    });
  });
});

describe('Database Unified - fail-closed reads and fallback counter', () => {
  const loadWithPostgres = readError => {
    jest.resetModules();
    const collection = {
      createIndex: jest.fn(async () => undefined),
      find: jest.fn(() => ({
        toArray: readError
          ? jest.fn(async () => Promise.reject(readError))
          : jest.fn(async () => []),
      })),
    };
    jest.doMock('../../db', () => ({
      isMongoAvailable: () => true,
      connect: jest.fn(async () => ({ collection: () => collection })),
    }));
    jest.doMock('../../store', () => ({ read: jest.fn(() => []), uid: jest.fn() }));
    return require('../../db-unified');
  };

  it('rejects failed reads without switching to local storage', async () => {
    const dbUnified = loadWithPostgres(new Error('connection lost'));
    expect(dbUnified.getReadFallbackCount()).toBe(0);
    await expect(dbUnified.read('suppliers')).rejects.toThrow('connection lost');
    expect(require('../../store').read).not.toHaveBeenCalled();
    // The legacy backend discriminator is retained, but no read fell back.
    expect(dbUnified.getDatabaseStatus()).toMatchObject({ type: 'mongodb', connected: true });
    expect(dbUnified.getReadFallbackCount()).toBe(0);
  });

  it('does not count successful PostgreSQL adapter reads', async () => {
    const dbUnified = loadWithPostgres(null);
    await dbUnified.read('suppliers');
    expect(dbUnified.getReadFallbackCount()).toBe(0);
  });
});
