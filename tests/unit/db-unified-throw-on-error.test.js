'use strict';

/**
 * db-unified turns a failed query into an empty result by default (so most routes
 * degrade quietly). Callers that must tell "nothing there" from "the query failed"
 * (the supplier dashboard) pass { throwOnError: true }. These tests run the REAL
 * db-unified in local-storage mode with a store that throws.
 */

// Never let a unit test reach a real database, whatever the shell environment holds.
delete process.env.DATABASE_URL;
delete process.env.NOWTRADES_LOCAL_ACCEPTANCE;
delete process.env.NOWTRADES_PRIVATE_DEMO;
delete process.env.MONGODB_URI;
delete process.env.MONGODB_LOCAL_URI;

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const store = require('../../store');
const dbUnified = require('../../db-unified');

describe('db-unified throwOnError', () => {
  beforeAll(async () => {
    await dbUnified.initializeDatabase();
  });

  beforeEach(() => {
    jest.spyOn(store, 'read').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is running against local storage, not a real database', () => {
    expect(dbUnified.getDatabaseType()).toBe('local');
  });

  it('refuses to start privileged writes when the adapter cannot roll back', async () => {
    const mutation = jest.fn();
    await expect(
      dbUnified.withTransaction(mutation, { requireRollback: true })
    ).rejects.toMatchObject({ status: 503, code: 'TRANSACTION_REQUIRED' });
    expect(mutation).not.toHaveBeenCalled();
  });

  it('swallows failures by default, as before', async () => {
    expect(await dbUnified.find('things', {})).toEqual([]);
    expect(await dbUnified.findOne('things', {})).toBeNull();
    expect(await dbUnified.count('things', {})).toBe(0);
    expect(await dbUnified.aggregate('things', [])).toEqual([]);
    expect(await dbUnified.findWithOptions('things', {}, { limit: 5 })).toEqual([]);
  });

  it('rethrows when asked to', async () => {
    const strict = { throwOnError: true };

    await expect(dbUnified.find('things', {}, strict)).rejects.toThrow('storage unavailable');
    await expect(dbUnified.findOne('things', {}, strict)).rejects.toThrow('storage unavailable');
    await expect(dbUnified.count('things', {}, strict)).rejects.toThrow('storage unavailable');
    await expect(dbUnified.aggregate('things', [], strict)).rejects.toThrow('storage unavailable');
    await expect(dbUnified.findWithOptions('things', {}, { throwOnError: true })).rejects.toThrow(
      'storage unavailable'
    );
  });

  it('trade picker projection requires the current local source and preserves only existing labels', async () => {
    const { readTradePicker } = require('../../services/adminTradePicker.service');
    await expect(readTradePicker(dbUnified)).rejects.toThrow('storage unavailable');
    expect(store.read).toHaveBeenLastCalledWith('suppliers', { requireCurrent: true });
    jest.restoreAllMocks();
    const rows = [
      { id: 'a', name: 'Alpha', extraFixture: true },
      { id: 'b', name: null },
      { id: 'c' },
      { name: 'missing ID' },
    ];
    jest.spyOn(store, 'read').mockReturnValue(rows);
    expect(await readTradePicker(dbUnified)).toEqual([
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: null },
      { id: 'c' },
      { name: 'missing ID' },
    ]);
    expect(store.read).toHaveBeenLastCalledWith('suppliers', { requireCurrent: true });
  });

  it('returns normal results when nothing fails, with or without the option', async () => {
    jest.restoreAllMocks();
    jest.spyOn(store, 'read').mockReturnValue([{ id: 'a' }, { id: 'b' }]);
    const strict = { throwOnError: true };

    expect(await dbUnified.find('things', { id: 'a' }, strict)).toEqual([{ id: 'a' }]);
    expect(await dbUnified.findOne('things', { id: 'b' }, strict)).toEqual({ id: 'b' });
    expect(await dbUnified.count('things', {}, strict)).toBe(2);
    expect(await dbUnified.findWithOptions('things', {}, { limit: 1, throwOnError: true })).toEqual(
      [{ id: 'a' }]
    );
  });
});
