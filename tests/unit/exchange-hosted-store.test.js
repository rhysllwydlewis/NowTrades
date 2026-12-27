'use strict';
const {
  initializeHostedStore,
  createHostedStore,
  hostedStoreReady,
  closeHostedStore,
} = require('../../services/exchange/hosted-store');
const mockEnd = jest.fn(async () => {});
const mockQuery = jest.fn();
const mockPool = jest.fn(function () {
  this.query = mockQuery;
  this.end = mockEnd;
  this.on = jest.fn();
});
jest.mock('pg', () => ({ Pool: mockPool }));
const env = {
  EXCHANGE_HOSTED_PREVIEW: 'true',
  EXCHANGE_MODE: 'sandbox',
  NODE_ENV: 'development',
  NOWTRADES_PRIVATE_DEMO: 'true',
  EXCHANGE_SIMULATOR: 'disabled',
  DATABASE_URL: 'postgresql://fixture:test@db.example.invalid/nowtrades',
  EXCHANGE_HOSTED_DATABASE_URL:
    'postgresql://fixture:test@db.example.invalid/nowtrades_exchange_preview',
};
let row, conflict, identity, fail;
beforeEach(() => {
  row = null;
  conflict = false;
  identity = 'nowtrades_exchange_preview';
  fail = false;
  mockQuery.mockReset();
  mockEnd.mockClear();
  mockPool.mockClear();
  mockQuery.mockImplementation(async (sql, params) => {
    if (fail) {
      throw Error('not connected');
    }
    if (sql.startsWith('SELECT current_database')) {
      return { rows: [{ name: identity }] };
    }
    if (sql.startsWith('CREATE TABLE')) {
      return {};
    }
    if (sql.startsWith('SELECT data')) {
      return { rowCount: row ? 1 : 0, rows: row ? [structuredClone(row)] : [] };
    }
    if (sql.startsWith('INSERT')) {
      row ||= { seq: '0', data: JSON.parse(params[0]) };
      return { rowCount: 1 };
    }
    if (sql.startsWith('UPDATE')) {
      if (conflict) {
        conflict = false;
        row.seq = String(Number(row.seq) + 1);
        row.data.extras.n++;
        return { rowCount: 0 };
      }
      if (params[1] !== row.seq) {
        return { rowCount: 0 };
      }
      row = { seq: String(Number(row.seq) + 1), data: JSON.parse(params[0]) };
      return { rowCount: 1 };
    }
    throw Error('unexpected query');
  });
});
afterEach(async () => closeHostedStore());
test('initializes only dedicated persistent state, retries conflicts from fresh state and fails closed when disconnected', async () => {
  const init = jest.fn(async () => ({
    domain: { sandbox: true, schemaVersion: 1 },
    extras: { n: 0 },
  }));
  await initializeHostedStore(init, env);
  expect(hostedStoreReady()).toBe(true);
  expect(init).toHaveBeenCalledTimes(1);
  expect(mockPool.mock.calls[0][0].connectionString).toContain(
    '/nowtrades_exchange_preview?sslmode=verify-full'
  );
  const store = createHostedStore();
  conflict = true;
  const result = await store.change(data => ({
    data: { ...data, extras: { n: data.extras.n + 1 } },
    result: 'ok',
  }));
  expect(result.data.extras.n).toBe(2);
  expect((await store.read()).extras.n).toBe(2);
  await closeHostedStore();
  expect(hostedStoreReady()).toBe(false);
  await initializeHostedStore(init, env);
  expect(init).toHaveBeenCalledTimes(1);
  expect((await store.read()).extras.n).toBe(2);
  fail = true;
  await expect(store.read()).rejects.toMatchObject({
    code: 'EXCHANGE_STORAGE_UNAVAILABLE',
    status: 503,
  });
});
test('refuses production, mismatched database identity, and uninitialised read', async () => {
  await expect(
    initializeHostedStore(jest.fn(), { ...env, NODE_ENV: 'production' })
  ).rejects.toThrow();
  expect(mockPool).not.toHaveBeenCalled();
  identity = 'nowtrades';
  await expect(initializeHostedStore(jest.fn(), env)).rejects.toThrow('identity mismatch');
  expect(mockEnd).toHaveBeenCalledTimes(1);
  expect(hostedStoreReady()).toBe(false);
  await expect(createHostedStore().read()).rejects.toMatchObject({ status: 503 });
});
