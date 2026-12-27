'use strict';

// Exercise the real service/domain and CAS store over a fake isolated PostgreSQL
// adapter. The independent launcher test covers the actual database and login.
jest.mock('../../db', () => ({
  getDb: jest.fn(),
  getCollection: jest.fn(),
  assertLocalPreviewConnection: jest.fn(),
}));
jest.mock('../../db-unified', () => ({
  initializeDatabase: jest.fn(),
  getStatus: jest.fn(),
  count: jest.fn(),
  insertIfAbsent: jest.fn(),
  insertOne: jest.fn(),
  withTransaction: jest.fn(),
}));
const db = require('../../db');
const unified = require('../../db-unified');
const {
  seedExchangeLocal,
  validateLocalSeedEnvironment,
} = require('../../scripts/exchange-local-seed.cjs');
const { actorFor, projected } = require('../../services/exchange/service');
const { createStore } = require('../../services/exchange/store');
const bcrypt = require('bcryptjs');
const { decrypt } = require('../../utils/encryption');

const NOW = '2026-12-27T21:00:00.000Z';
const ENV = Object.freeze({
  NODE_ENV: 'development',
  EXCHANGE_LOCAL_PREVIEW: 'true',
  EXCHANGE_MODE: 'sandbox',
  DATABASE_URL:
    'postgres://nt_exchange_local:ephemeral-fictional-fixture-credentials@127.0.0.1:5439/nowtrades_exchange_local',
  JWT_SECRET: 'local-fixture-only-seed-test-secret-not-production',
});
let previousEnv, users, aggregate, marker;

beforeEach(() => {
  jest.resetAllMocks();
  previousEnv = process.env;
  process.env = { ...ENV };
  users = [];
  aggregate = null;
  marker = null;
  db.getDb.mockResolvedValue({ databaseName: 'nowtrades_exchange_local' });
  db.getCollection.mockResolvedValue({
    findOne: async () => structuredClone(aggregate),
    insertIfAbsent: async (_query, row) => {
      aggregate ||= structuredClone(row);
      return { document: structuredClone(aggregate) };
    },
    updateOne: async (filter, update) => {
      if (filter.seq !== aggregate.seq) {
        return { matchedCount: 0 };
      }
      aggregate.data = structuredClone(update.$set.data);
      aggregate.seq += update.$inc.seq;
      return { matchedCount: 1 };
    },
  });
  unified.getStatus.mockResolvedValue({ engine: 'postgresql' });
  unified.count.mockImplementation(async collection =>
    collection === 'users' ? users.length : Number(Boolean(aggregate))
  );
  unified.insertIfAbsent.mockImplementation(async (_collection, _filter, value) => {
    if (marker) {
      return { inserted: false, document: marker };
    }
    marker = value;
    return { inserted: true, document: value };
  });
  unified.insertOne.mockImplementation(async (_collection, row) => {
    users.push(structuredClone(row));
    return row;
  });
  unified.withTransaction.mockImplementation(async run => {
    const previous = structuredClone({ users, aggregate, marker });
    try {
      return await run();
    } catch (error) {
      ({ users, aggregate, marker } = previous);
      throw error;
    }
  });
});
afterEach(() => {
  process.env = previousEnv;
});

test('guard refuses every non-local, non-disposable, production or ambiguous target', async () => {
  expect(validateLocalSeedEnvironment(ENV)).toBe(true);
  for (const patch of [
    { EXCHANGE_LOCAL_PREVIEW: '1' },
    { NODE_ENV: 'production' },
    { NODE_ENV: 'test' },
    { EXCHANGE_MODE: 'live' },
    { EXCHANGE_SIMULATOR: 'enabled' },
    { MONGODB_URI: 'mongodb://localhost' },
    { NOWTRADES_LOCAL_ACCEPTANCE: 'true' },
    { JWT_SECRET: 'weak' },
    { ENCRYPTION_KEY: 'weak' },
    { PGOPTIONS: '-c search_path=public' },
    { pgHostAddr: '127.0.0.2' },
    { PGSSLMODE: 'require' },
    { DATABASE_URL: 'postgres://usr:pwd@db.example.invalid:5432/nowtrades_exchange_local' },
    { DATABASE_URL: 'postgres://usr:pwd@localhost:5432/nowtrades_exchange_local' },
    { DATABASE_URL: 'postgres://usr:pwd@127.0.0.1:5432/nowtrades_e2e' },
    { DATABASE_URL: 'postgres://usr:pwd@127.0.0.1:5432/nowtrades_exchange_local?host=other' },
    { DATABASE_URL: 'postgres://usr:pwd@127.0.0.1/nowtrades_exchange_local' },
    { DATABASE_URL: 'postgres://usr@127.0.0.1:5432/nowtrades_exchange_local' },
  ]) {
    expect(() => validateLocalSeedEnvironment({ ...ENV, ...patch })).toThrow();
  }
  process.env.NODE_ENV = 'production';
  await expect(seedExchangeLocal({ now: NOW })).rejects.toThrow();
  expect(unified.initializeDatabase).not.toHaveBeenCalled();
});

test('seed produces genuine private exchange records and immutable password/TOTP boundaries', async () => {
  const result = await seedExchangeLocal({ now: NOW });
  expect(result.accounts).toHaveLength(8);
  expect(result.memberUserIds).toHaveLength(5);
  expect(result.adminUserIds).toHaveLength(2);
  expect(new Set(result.accounts.map(a => a.password)).size).toBe(8);
  expect(new Set(result.accounts.map(a => a.totpSecret)).size).toBe(8);
  const byKey = Object.fromEntries(result.accounts.map(account => [account.key, account]));
  expect(result.memberUserIds).not.toContain(byKey.outsider.id);
  expect(result.adminUserIds).not.toContain(byKey.outsider.id);
  expect(process.env.EXCHANGE_SANDBOX_USER_IDS.split(',')).toEqual(result.memberUserIds);
  expect(process.env.EXCHANGE_ADMIN_USER_IDS.split(',')).toEqual(result.adminUserIds);
  expect(JSON.parse(process.env.EXCHANGE_ADMIN_SCOPES)).toEqual(result.adminScopes);
  for (const account of result.accounts) {
    const row = users.find(u => u.id === account.id);
    expect(row).toMatchObject({ verified: true, twoFactorEnabled: true, role: account.role });
    expect(row.passwordHash).not.toBe(account.password);
    expect(await bcrypt.compare(account.password, row.passwordHash)).toBe(true);
    expect(decrypt(row.twoFactorSecret)).toBe(account.totpSecret);
    expect(JSON.stringify({ users, aggregate, marker })).not.toContain(account.password);
    expect(JSON.stringify({ users, aggregate, marker })).not.toContain(account.totpSecret);
  }
  const data = await createStore().read();
  const view = key =>
    projected(
      data,
      actorFor(data.extras, {
        id: byKey[key].id,
        isStaff: byKey[key].role === 'admin',
        scopes: result.adminScopes[byKey[key].id] || [],
        mfa: true,
      }),
      NOW
    );
  expect(view('buyer').deals).toHaveLength(2);
  expect(view('seller').deals).toHaveLength(2);
  expect(view('buyer').savedOfferIds).toEqual([result.initialDealId]);
  expect(view('seller').savedOfferIds).toEqual([]);
  expect(view('applicant').deals).toEqual([]);
  expect(view('outsider').deals).toEqual([]);
  expect(view('buyer-signer').actor.canSign).toBe(true);
  expect(view('seller-signer').actor.canSign).toBe(true);
  expect(view('buyer').actor.canSign).toBe(false);
  expect(view('buyer').cases).toHaveLength(1);
  expect(view('seller').cases).toHaveLength(0);
  const deal = view('buyer').deals.find(d => d.id === result.initialDealId);
  expect(deal.status).toBe('OFFERED');
  expect(deal.identities).toBeFalsy();
  expect(deal.quote.buyerTotalPence).toBe(30809232);
  expect(deal.escrow).toBeFalsy();
  expect(data.extras.memberships).toHaveLength(4);
  expect(data.domain.audit.length).toBeGreaterThan(8);
  await expect(seedExchangeLocal({ now: NOW })).rejects.toThrow('existing preview database');
  expect(users).toHaveLength(8);
}, 30000);

test('already-populated or unexpected cached database is never seeded', async () => {
  users.push({ id: 'unrelated-existing-user' });
  await expect(seedExchangeLocal({ now: NOW })).rejects.toThrow('existing preview database');
  expect(users).toEqual([{ id: 'unrelated-existing-user' }]);
  expect(marker).toBeNull();
  expect(aggregate).toBeNull();
  db.getDb.mockResolvedValue({ databaseName: 'wrong_database' });
  await expect(seedExchangeLocal({ now: NOW })).rejects.toThrow(
    'dedicated local PostgreSQL database'
  );
  expect(unified.insertOne).not.toHaveBeenCalled();
}, 20000);

test('seed refuses a stale cached connection before initializing or issuing writes', async () => {
  db.assertLocalPreviewConnection.mockImplementation(() => {
    throw Error('another environment');
  });
  await expect(seedExchangeLocal({ now: NOW })).rejects.toThrow('another environment');
  expect(unified.initializeDatabase).not.toHaveBeenCalled();
  expect(unified.withTransaction).not.toHaveBeenCalled();
  expect(marker).toBeNull();
  db.assertLocalPreviewConnection.mockReset();
  for (const now of ['not a time', '2026-09-30T22:59:59.999Z', '2027-09-16T23:00:00.000Z']) {
    await expect(seedExchangeLocal({ now })).rejects.toThrow(
      'currently open supported scheme year'
    );
  }
  expect(unified.initializeDatabase).not.toHaveBeenCalled();
});

test('mid-command failure rolls back accounts, audit, reservations and seed marker; a fresh attempt works', async () => {
  const collection = await db.getCollection();
  const update = collection.updateOne;
  let writes = 0;
  collection.updateOne = async (...args) => {
    if (++writes === 8) {
      throw Error('synthetic write failure');
    }
    return update(...args);
  };
  await expect(seedExchangeLocal({ now: NOW })).rejects.toThrow('synthetic write failure');
  expect(users).toEqual([]);
  expect(marker).toBeNull();
  expect(aggregate).toBeNull();
  expect(process.env.EXCHANGE_SANDBOX_USER_IDS).toBeUndefined();
  expect(process.env.EXCHANGE_ADMIN_USER_IDS).toBeUndefined();
  expect(process.env.EXCHANGE_ADMIN_SCOPES).toBeUndefined();
  collection.updateOne = update;
  const result = await seedExchangeLocal({ now: NOW });
  expect(result.accounts).toHaveLength(8);
  expect(Object.keys(aggregate.data.domain.deals)).toHaveLength(2);
  expect(marker).not.toBeNull();
}, 20000);
