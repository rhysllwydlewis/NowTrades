'use strict';

const express = require('express');
const request = require('supertest');
jest.mock('../../services/queue', () => ({ getQueueHealth: jest.fn() }));
const { getQueueHealth } = require('../../services/queue');
const system = require('../../routes/system');

describe('public NowTrades PostgreSQL health and readiness contract', () => {
  const originalEnv = process.env;
  const privateDiagnostic =
    'postgresql://private-user:secret-password@private-db.example/secret-db';
  let app;
  let db;
  let unified;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://fixture:fixture-password@fixture.example/nowtrades',
      BASE_URL: 'https://nowtrades.com',
      JWT_SECRET: 'synthetic-long-secret-key-for-health-only',
      REDIS_URL: 'redis://fixture.example:6379',
      POSTMARK_API_KEY: 'fixture-not-a-real-provider-key',
    };
    delete process.env.MONGODB_URI;
    jest.clearAllMocks();
    db = {
      isConnected: jest.fn(() => true),
      getConnectionState: jest.fn(() => 'connected'),
      getConnectionError: jest.fn(() => null),
    };
    unified = {
      getDatabaseStatus: jest.fn(() => ({
        type: 'mongodb', // compatibility adapter's internal name
        state: 'completed',
        connected: true,
        error: null,
      })),
      read: jest.fn(async () => ({})),
    };
    getQueueHealth.mockResolvedValue({
      ready: true,
      mode: 'redis',
      producer: 'ready',
      worker: 'healthy',
      workerHeartbeatAgeMs: 500,
      reason: null,
    });
    system.initializeDependencies({
      APP_VERSION: 'fixture',
      EMAIL_ENABLED: true,
      postmark: { isPostmarkEnabled: () => true },
      mongoDb: db,
      dbUnified: unified,
      getToken: () => 'token',
      authLimiter: (_req, _res, next) => next(),
      healthCheckLimiter: (_req, _res, next) => next(),
    });
    app = express();
    app.use('/api', system);
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  test('healthy PostgreSQL deployment needs no legacy MongoDB configuration', async () => {
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.guardrails.missingCritical).toEqual([]);
    expect(health.body.integrations.databaseConfig).toBe('configured');
    expect(health.body.services).toMatchObject({
      database: 'connected',
      activeBackend: 'postgresql',
      databaseInitialized: true,
    });
    const ready = await request(app).get('/api/ready').expect(200);
    expect(ready.body.services).toMatchObject({
      database: 'connected',
      activeBackend: 'postgresql',
    });
    expect(ready.headers['cache-control']).toContain('no-store');
  });

  test('non-ready DB does not disclose raw driver or initializer error strings', async () => {
    db.isConnected.mockReturnValue(false);
    db.getConnectionState.mockReturnValue('error');
    db.getConnectionError.mockReturnValue(privateDiagnostic);
    unified.getDatabaseStatus.mockReturnValue({
      type: 'mongodb',
      connected: false,
      state: 'failed',
      error: privateDiagnostic,
      initializationState: 'failed',
      initializationError: privateDiagnostic,
    });
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.status).toBe('degraded');
    expect(health.body.services.database).toBe('disconnected');
    expect(health.text).not.toContain(privateDiagnostic);
    const ready = await request(app).get('/api/ready').expect(503);
    expect(ready.body.reason).toBe('Database not connected');
    expect(ready.text).not.toContain(privateDiagnostic);
    expect(ready.body.debug).toBeUndefined();
    expect(getQueueHealth).toHaveBeenCalledTimes(1); // health, not readiness
  });

  test('missing PostgreSQL config cannot be replaced by a legacy MongoDB URI', async () => {
    delete process.env.DATABASE_URL;
    process.env.MONGODB_URI = 'mongodb://legacy.example/old';
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.status).toBe('degraded');
    expect(health.body.guardrails.missingCritical).toContain('DATABASE_URL');
    expect(health.body.integrations.databaseConfig).toBe('missing_or_invalid');
    await request(app).get('/api/ready').expect(503);
  });

  test('a connected adapter cannot bypass failed initialization or local fallback', async () => {
    unified.getDatabaseStatus.mockReturnValue({
      type: 'local',
      connected: true,
      state: 'completed',
      error: null,
    });
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.status).toBe('degraded');
    expect(health.body.services.activeBackend).toBe('local');
    await request(app).get('/api/ready').expect(503);
  });

  test('production configuration guardrails cannot be bypassed by a ready queue', async () => {
    delete process.env.POSTMARK_API_KEY;
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.status).toBe('degraded');
    expect(health.body.guardrails.missingCritical).toContain('POSTMARK_API_KEY');
    const ready = await request(app).get('/api/ready').expect(503);
    expect(ready.body.reason).toBe('Production configuration incomplete');
  });

  test('does not report ready if PostgreSQL disconnects while the queue probe is pending', async () => {
    getQueueHealth.mockImplementationOnce(async () => {
      db.isConnected.mockReturnValue(false);
      db.getConnectionState.mockReturnValue('disconnected');
      return { ready: true, mode: 'redis', producer: 'ready', worker: 'healthy' };
    });
    const ready = await request(app).get('/api/ready').expect(503);
    expect(ready.body.services.database).toBe('disconnected');
  });

  test('disconnected and throwing probes degrade safely without exposing diagnostics', async () => {
    db.isConnected.mockImplementation(() => {
      throw Error(privateDiagnostic);
    });
    db.getConnectionState.mockImplementation(() => {
      throw Error(privateDiagnostic);
    });
    unified.getDatabaseStatus.mockImplementation(() => {
      throw Error(privateDiagnostic);
    });
    const health = await request(app).get('/api/health').expect(200);
    expect(health.body.status).toBe('degraded');
    expect(health.text).not.toContain(privateDiagnostic);
    const ready = await request(app).get('/api/ready').expect(503);
    expect(ready.text).not.toContain(privateDiagnostic);
  });
});
