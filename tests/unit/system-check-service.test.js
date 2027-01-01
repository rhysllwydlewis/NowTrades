/**
 * Unit tests for services/systemCheckService
 */
'use strict';

// Mock db-unified before requiring the service so no real DB connection happens
jest.mock('../../db-unified', () => ({
  insertOne: jest.fn().mockResolvedValue(undefined),
  findWithOptions: jest.fn().mockResolvedValue([]),
}));

// Mock node-schedule
jest.mock('node-schedule', () => ({
  scheduleJob: jest.fn().mockReturnValue({
    nextInvocation: () => new Date('2099-01-01T03:00:00Z'),
  }),
}));

jest.mock('../../utils/sentry', () => ({ captureException: jest.fn() }));

const schedule = require('node-schedule');
const dbUnified = require('../../db-unified');
const sentry = require('../../utils/sentry');
const {
  resolveBaseUrl,
  getCatalog,
  buildChecks,
  runCheck,
  runSystemChecks,
  runCatchUpIfMissed,
  scheduleChecks,
  getRecentRuns,
} = require('../../services/systemCheckService');

const { previewReadiness } = require('../../scripts/nowtrades-preview-readiness.cjs');

const applicationReadiness = {
  status: 'ready',
  services: {
    server: 'running',
    database: 'connected',
    activeBackend: 'postgresql',
    databaseInitialized: true,
    messagingQueue: { ready: true, mode: 'in_process', producer: 'ready', worker: 'not_required' },
  },
};

// ── helpers ──────────────────────────────────────────────────────────────────

/** Create a minimal fetch mock that returns the given status */
function mockFetch(status = 200, body = {}) {
  return jest.fn().mockResolvedValue({
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: jest.fn().mockResolvedValue(body),
  });
}

// ── resolveBaseUrl ────────────────────────────────────────────────────────────

describe('resolveBaseUrl', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.SYSTEM_CHECKS_BASE_URL;
    delete process.env.BASE_URL;
    delete process.env.PORT;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('returns SYSTEM_CHECKS_BASE_URL when set (trailing slash stripped)', () => {
    process.env.SYSTEM_CHECKS_BASE_URL = 'https://example.com/';
    expect(resolveBaseUrl()).toBe('https://example.com');
  });

  it('falls back to BASE_URL', () => {
    process.env.BASE_URL = 'https://event-flow.co.uk';
    expect(resolveBaseUrl()).toBe('https://event-flow.co.uk');
  });

  it('falls back to http://localhost:PORT', () => {
    process.env.PORT = '4000';
    expect(resolveBaseUrl()).toBe('http://localhost:4000');
  });

  it('uses port 3000 when PORT not set', () => {
    delete process.env.PORT;
    expect(resolveBaseUrl()).toBe('http://localhost:3000');
  });
});

// ── getCatalog ────────────────────────────────────────────────────────────────

describe('getCatalog', () => {
  it('returns an array of catalog descriptors', () => {
    const catalog = getCatalog();
    expect(Array.isArray(catalog)).toBe(true);
    expect(catalog.length).toBeGreaterThan(10);
  });

  it('each descriptor has name, type, path, group, description', () => {
    getCatalog().forEach(item => {
      expect(typeof item.name).toBe('string');
      expect(typeof item.type).toBe('string');
      expect(typeof item.path).toBe('string');
      expect(item.path).toMatch(/^\//);
      expect(typeof item.group).toBe('string');
      expect(typeof item.description).toBe('string');
    });
  });

  it('includes infrastructure checks', () => {
    const catalog = getCatalog();
    expect(catalog.some(c => c.name === 'health-api')).toBe(true);
    expect(catalog.some(c => c.name === 'ready-api')).toBe(true);
  });

  it('includes public page checks', () => {
    const catalog = getCatalog();
    expect(catalog.some(c => c.name === 'homepage')).toBe(true);
    expect(catalog.some(c => c.name === 'auth-page')).toBe(true);
    expect(catalog.some(c => c.name === 'suppliers-page')).toBe(true);
    expect(catalog.some(c => c.name === 'pricing-page')).toBe(true);
  });

  it('includes protected page checks with expectedStatuses containing 302', () => {
    const catalog = getCatalog();
    const dashboardCheck = catalog.find(c => c.name === 'dashboard-page');
    expect(dashboardCheck).toBeDefined();
    expect(Array.isArray(dashboardCheck.expectedStatuses)).toBe(true);
    expect(dashboardCheck.expectedStatuses).toContain(302);
  });

  it('includes admin page checks with expectedStatuses containing 302', () => {
    const catalog = getCatalog();
    const adminCheck = catalog.find(c => c.name === 'admin-page');
    expect(adminCheck).toBeDefined();
    expect(adminCheck.expectedStatuses).toContain(302);
  });

  it('includes public API checks', () => {
    const catalog = getCatalog();
    expect(catalog.some(c => c.name === 'search-suppliers-api')).toBe(true);
  });

  it('includes auth-required API checks with expectedStatuses containing 401', () => {
    const catalog = getCatalog();
    const authMe = catalog.find(c => c.name === 'auth-me-api');
    expect(authMe).toBeDefined();
    expect(authMe.expectedStatuses).toContain(401);
  });

  it('has no duplicate names', () => {
    const catalog = getCatalog();
    const names = catalog.map(c => c.name);
    const unique = new Set(names);
    expect(unique.size).toBe(names.length);
  });
});

// ── buildChecks ───────────────────────────────────────────────────────────────

describe('buildChecks', () => {
  it('returns an array of check descriptors', () => {
    const checks = buildChecks('http://localhost:3000');
    expect(Array.isArray(checks)).toBe(true);
    expect(checks.length).toBeGreaterThanOrEqual(4);
  });

  it('each check has name, type, path, target, group, description', () => {
    const checks = buildChecks('http://localhost:3000');
    checks.forEach(c => {
      expect(typeof c.name).toBe('string');
      expect(typeof c.type).toBe('string');
      expect(typeof c.target).toBe('string');
      expect(c.target).toMatch(/^http/);
    });
  });

  it('builds targets by prepending baseUrl to path', () => {
    const checks = buildChecks('https://example.com');
    const health = checks.find(c => c.name === 'health-api');
    expect(health).toBeDefined();
    expect(health.target).toBe('https://example.com/api/health');
  });

  it('includes the /api/health check', () => {
    const checks = buildChecks('http://localhost:3000');
    expect(checks.some(c => c.name === 'health-api')).toBe(true);
  });

  it('includes the homepage check', () => {
    const checks = buildChecks('http://localhost:3000');
    expect(checks.some(c => c.name === 'homepage')).toBe(true);
  });

  it('covers more than 20 checks (comprehensive coverage)', () => {
    const checks = buildChecks('http://localhost:3000');
    expect(checks.length).toBeGreaterThan(20);
  });
});

// ── runCheck ─────────────────────────────────────────────────────────────────

describe('runCheck', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('returns ok=true for HTTP 200', async () => {
    global.fetch = mockFetch(200, { status: 'ok' });

    const result = await runCheck({
      name: 'health-api',
      type: 'api',
      target: 'http://localhost:3000/api/health',
    });

    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(result.error).toBeNull();
    expect(typeof result.durationMs).toBe('number');
  });

  it.each([
    ['text/html', '<html>Maintenance</html>'],
    ['application/json', 'not JSON'],
    ['application/json', 'null'],
    ['application/json', '{"error":"private fixture text"}'],
    ['application/json', '{"success":true,"results":"not a list"}'],
  ])('rejects a reachable but invalid search response (%s, %s)', async (type, text) => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(new Response(text, { headers: { 'Content-Type': type } }));
    const check = buildChecks('http://fixture.invalid').find(
      c => c.name === 'search-suppliers-api'
    );
    const result = await runCheck(check);
    expect(result).toMatchObject({ ok: false, statusCode: 200 });
    expect(result.error).toMatch(/JSON|response/i);
    expect(result.error).not.toContain('private fixture text');
  });

  it('accepts a valid empty result and an explicitly expected authentication gate separately', async () => {
    const checks = buildChecks('http://fixture.invalid');
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response('{"success":true,"results":[]}', {
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await runCheck(checks.find(c => c.name === 'search-suppliers-api'))).toMatchObject({
      ok: true,
      warning: null,
      error: null,
    });
    expect(await runCheck(checks.find(c => c.name === 'shortlist-api'))).toMatchObject({
      ok: true,
      statusCode: 401,
      warning: expect.stringMatching(/auth/i),
    });
    expect(await runCheck(checks.find(c => c.name === 'search-suppliers-api'))).toMatchObject({
      ok: false,
      statusCode: 401,
      error: 'HTTP 401',
    });
  });

  it.each([
    ['ordinary application', applicationReadiness],
    [
      'production application',
      {
        ...applicationReadiness,
        services: {
          ...applicationReadiness.services,
          messagingQueue: { ready: true, mode: 'redis', producer: 'ready', worker: 'healthy' },
        },
      },
    ],
    ['deployed isolated preview', previewReadiness(true, 'a'.repeat(40))],
    ['isolated preview without release metadata', previewReadiness(true)],
  ])('recognizes %s readiness', async (_mode, body) => {
    global.fetch = mockFetch(200, body);
    const check = buildChecks('http://fixture.invalid').find(c => c.name === 'ready-api');
    expect(await runCheck(check)).toMatchObject({
      ok: true,
      statusCode: 200,
      details: { status: body.status },
    });
  });

  it.each([
    ['generic ok', { status: 'ok' }],
    ['generic ready', { status: 'ready' }],
    ['unready preview', previewReadiness(false, 'a'.repeat(40))],
    ['unrelated mode', { ...previewReadiness(true), mode: 'other' }],
    ['wrong preview database', { ...previewReadiness(true), database: 'local' }],
    ['unconfirmed external database', { ...previewReadiness(true), externalDatabase: false }],
    ['bad preview revision', { ...previewReadiness(true), revision: 'abc' }],
    ['preview revision not a string', { ...previewReadiness(true), revision: ['a'.repeat(40)] }],
    [
      'worker readiness, not web readiness',
      { ready: true, process: 'worker', consumers: 'ready', redis: 'ready' },
    ],
    [
      'disconnected application database',
      {
        ...applicationReadiness,
        services: { ...applicationReadiness.services, database: 'disconnected' },
      },
    ],
    [
      'unready application queue',
      {
        ...applicationReadiness,
        services: { ...applicationReadiness.services, messagingQueue: { ready: false } },
      },
    ],
    [
      'demo status mixed with application response',
      { ...applicationReadiness, mode: 'public-isolated-demo' },
    ],
  ])('rejects HTTP 200 with %s', async (_name, body) => {
    global.fetch = mockFetch(200, body);
    const check = buildChecks('http://fixture.invalid').find(c => c.name === 'ready-api');
    expect(await runCheck(check)).toMatchObject({
      ok: false,
      statusCode: 200,
      error: 'JSON response did not match the expected format.',
    });
  });

  it.each([201, 302, 503])('readiness requires HTTP 200, never HTTP %s', async statusCode => {
    global.fetch = mockFetch(statusCode, previewReadiness(true));
    const check = buildChecks('http://fixture.invalid').find(c => c.name === 'ready-api');
    expect(await runCheck(check)).toMatchObject({
      ok: false,
      statusCode,
      error: `HTTP ${statusCode}`,
    });
  });

  it('returns ok=false for HTTP 500', async () => {
    global.fetch = mockFetch(500);

    const result = await runCheck({ name: 'test', type: 'page', target: 'http://localhost:3000/' });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(500);
  });

  it('returns ok=true for HTTP 301 redirect', async () => {
    global.fetch = mockFetch(301);

    const result = await runCheck({
      name: 'page',
      type: 'page',
      target: 'http://localhost:3000/auth',
    });

    expect(result.ok).toBe(true);
  });

  it('uses expectedStatuses when provided — 401 is ok for auth endpoints', async () => {
    global.fetch = mockFetch(401);

    const result = await runCheck({
      name: 'auth-me-api',
      type: 'api',
      target: 'http://localhost:3000/api/auth/me',
      expectedStatuses: [200, 401],
    });

    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(401);
  });

  it('uses expectedStatuses — 302 is ok for protected pages', async () => {
    global.fetch = mockFetch(302);

    const result = await runCheck({
      name: 'dashboard-page',
      type: 'page',
      target: 'http://localhost:3000/dashboard',
      expectedStatuses: [200, 301, 302],
    });

    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(302);
  });

  it('uses expectedStatuses — 500 is still a failure even with expectedStatuses set', async () => {
    global.fetch = mockFetch(500);

    const result = await runCheck({
      name: 'auth-me-api',
      type: 'api',
      target: 'http://localhost:3000/api/auth/me',
      expectedStatuses: [200, 401],
    });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(500);
  });

  it('handles network error gracefully', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));

    const result = await runCheck({
      name: 'health-api',
      type: 'api',
      target: 'http://localhost:3000/api/health',
    });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBeNull();
    expect(typeof result.error).toBe('string');
    expect(result.error).toContain('ECONNREFUSED');
  });

  it('handles AbortError (timeout) gracefully', async () => {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    global.fetch = jest.fn().mockRejectedValue(abortErr);

    const result = await runCheck({
      name: 'health-api',
      type: 'api',
      target: 'http://localhost:3000/api/health',
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/[Tt]imeout/);
  });

  it('captures health-api JSON status in details', async () => {
    global.fetch = mockFetch(200, { status: 'ok', services: {} });

    const result = await runCheck({
      name: 'health-api',
      type: 'api',
      target: 'http://localhost:3000/api/health',
    });

    expect(result.details.status).toBe('ok');
  });
});

// ── runSystemChecks ───────────────────────────────────────────────────────────

describe('runSystemChecks', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    dbUnified.insertOne.mockClear();
    // Reset the running lock by doing nothing (the lock resets after each run)
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('returns a run document with checks, status, startedAt', async () => {
    global.fetch = mockFetch(200, { status: 'ok' });

    const run = await runSystemChecks();

    expect(run).not.toBeNull();
    expect(Array.isArray(run.checks)).toBe(true);
    expect(typeof run.status).toBe('string');
    expect(run.startedAt instanceof Date).toBe(true);
    expect(run.finishedAt instanceof Date).toBe(true);
    expect(typeof run.durationMs).toBe('number');
  });

  it('status is "pass" when all checks succeed', async () => {
    const responses = {
      '/api/health': { status: 'ok' },
      '/api/ready': applicationReadiness,
      '/api/config': { version: '1' },
      '/api/admin/health': { status: 'ok' },
      '/api/search/suppliers': { success: true, results: [] },
      '/api/search/categories': { success: true, categories: [] },
      '/api/suppliers': { items: [] },
      '/api/packages/featured': { items: [] },
      '/api/public/homepage-settings': { collageWidget: {} },
      '/api/auth/me': { user: null },
      '/api/shortlist': { success: true, data: { items: [] } },
      '/api/admin/badge-counts': { pending: {}, totals: {} },
      '/api/v2/subscriptions/plans': { success: true, plans: [] },
      '/api/v2/subscriptions/me': { success: true, plan: 'free' },
    };
    global.fetch = jest.fn(async target => {
      const data = responses[new URL(target).pathname];
      return data
        ? Response.json(data)
        : new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } });
    });
    const run = await runSystemChecks();
    expect(run.checks.filter(c => !c.ok)).toEqual([]);
    expect(run.status).toBe('pass');
  });

  it('status is "fail" when any check fails', async () => {
    // First call succeeds, rest fail
    let callCount = 0;
    global.fetch = jest.fn().mockImplementation(() => {
      callCount++;
      const status = callCount === 1 ? 500 : 200;
      return Promise.resolve({ status, json: jest.fn().mockResolvedValue({}) });
    });

    const run = await runSystemChecks();

    expect(run.status).toBe('fail');
  });

  it('run document contains more checks than the original 4', async () => {
    global.fetch = mockFetch(200);

    const run = await runSystemChecks();

    expect(run.checks.length).toBeGreaterThan(4);
  });

  it('persists the run to MongoDB via dbUnified.insertOne', async () => {
    global.fetch = mockFetch(200);

    await runSystemChecks();

    expect(dbUnified.insertOne).toHaveBeenCalledWith(
      'system_checks',
      expect.objectContaining({ status: expect.any(String), checks: expect.any(Array) })
    );
  });

  it('still returns run doc even when MongoDB insert fails', async () => {
    global.fetch = mockFetch(200);
    dbUnified.insertOne.mockRejectedValueOnce(new Error('MongoDB unavailable'));

    const run = await runSystemChecks();

    expect(run).not.toBeNull();
    expect(run.status).toBeDefined();
  });
});

// ── scheduleChecks ────────────────────────────────────────────────────────────

describe('scheduleChecks', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    schedule.scheduleJob.mockClear();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('returns scheduled=false in non-production without explicit SYSTEM_CHECKS_ENABLED', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.SYSTEM_CHECKS_ENABLED;

    const result = scheduleChecks();

    expect(result.scheduled).toBe(false);
    expect(schedule.scheduleJob).not.toHaveBeenCalled();
  });

  it('returns scheduled=true when SYSTEM_CHECKS_ENABLED=true', () => {
    process.env.SYSTEM_CHECKS_ENABLED = 'true';

    const result = scheduleChecks();

    expect(result.scheduled).toBe(true);
    expect(schedule.scheduleJob).toHaveBeenCalled();
  });

  it('uses custom cron from SYSTEM_CHECKS_CRON', () => {
    process.env.SYSTEM_CHECKS_ENABLED = 'true';
    process.env.SYSTEM_CHECKS_CRON = '0 6 * * *';

    scheduleChecks();

    expect(schedule.scheduleJob).toHaveBeenCalledWith(
      { rule: '0 6 * * *', tz: 'Etc/UTC' },
      expect.any(Function)
    );
  });

  it('defaults to 0 3 * * * cron when not set', () => {
    process.env.SYSTEM_CHECKS_ENABLED = 'true';
    delete process.env.SYSTEM_CHECKS_CRON;

    scheduleChecks();

    expect(schedule.scheduleJob).toHaveBeenCalledWith(
      { rule: '0 3 * * *', tz: 'Etc/UTC' },
      expect.any(Function)
    );
  });

  it('returns scheduled=false when SYSTEM_CHECKS_ENABLED=false', () => {
    process.env.SYSTEM_CHECKS_ENABLED = 'false';

    const result = scheduleChecks();

    expect(result.scheduled).toBe(false);
  });
});

// ── getRecentRuns ─────────────────────────────────────────────────────────────

describe('getRecentRuns', () => {
  beforeEach(() => {
    dbUnified.findWithOptions.mockClear();
  });

  it('returns empty array on DB error', async () => {
    dbUnified.findWithOptions.mockRejectedValueOnce(new Error('DB error'));

    const runs = await getRecentRuns(30);

    expect(Array.isArray(runs)).toBe(true);
    expect(runs.length).toBe(0);
  });

  it('propagates unavailable reads for the admin display without treating them as an empty history', async () => {
    dbUnified.findWithOptions.mockRejectedValueOnce(new Error('DB unavailable'));

    await expect(getRecentRuns(10, { requireCurrent: true })).rejects.toThrow('DB unavailable');
    expect(dbUnified.findWithOptions).toHaveBeenCalledWith(
      'system_checks',
      {},
      {
        sort: { startedAt: -1 },
        limit: 10,
        requireCurrent: true,
        throwOnError: true,
      }
    );
    dbUnified.findWithOptions.mockResolvedValueOnce([]);
    await expect(getRecentRuns(10, { requireCurrent: true })).resolves.toEqual([]);
  });

  it('passes correct sort and limit to findWithOptions', async () => {
    dbUnified.findWithOptions.mockResolvedValueOnce([]);

    await getRecentRuns(10);

    expect(dbUnified.findWithOptions).toHaveBeenCalledWith(
      'system_checks',
      {},
      expect.objectContaining({ sort: { startedAt: -1 }, limit: 10 })
    );
  });
});

// ── runCatchUpIfMissed ──────────────────────────────────────────────────────

describe('runCatchUpIfMissed', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    dbUnified.findWithOptions.mockClear();
    dbUnified.insertOne.mockClear();
    sentry.captureException.mockClear();
    global.fetch = mockFetch(200);
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('runs a check when there is no recorded run at all', async () => {
    dbUnified.findWithOptions.mockResolvedValueOnce([]);

    await runCatchUpIfMissed();

    expect(dbUnified.insertOne).toHaveBeenCalledWith(
      'system_checks',
      expect.objectContaining({ status: expect.any(String) })
    );
  });

  it('runs a check when the last run is older than 24 hours', async () => {
    dbUnified.findWithOptions.mockResolvedValueOnce([
      { finishedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
    ]);

    await runCatchUpIfMissed();

    expect(dbUnified.insertOne).toHaveBeenCalled();
  });

  it('does nothing when a run already happened within the last 24 hours', async () => {
    dbUnified.findWithOptions.mockResolvedValueOnce([
      { finishedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() },
    ]);

    await runCatchUpIfMissed();

    expect(dbUnified.insertOne).not.toHaveBeenCalled();
  });

  it('never throws even if runSystemChecks itself rejects unexpectedly', async () => {
    dbUnified.findWithOptions.mockResolvedValueOnce([]);
    // getRecentRuns() succeeds, but building the checks throws synchronously.
    global.fetch = jest.fn(() => {
      throw new Error('unexpected failure');
    });

    await expect(runCatchUpIfMissed()).resolves.toBeUndefined();
  });
});
