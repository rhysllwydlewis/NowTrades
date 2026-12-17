'use strict';

describe('PostgreSQL startup watchdog', () => {
  let original;
  let connect;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    original = process.env;
    process.env = {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://fixture.invalid/fixture',
    };
    connect = jest.fn();
    jest.doMock('../../db', () => ({ isMongoAvailable: () => true, connect }));
    jest.doMock('../../store', () => ({ read: jest.fn(), write: jest.fn() }));
    jest.doMock('../../utils/logger', () => ({
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }));
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env = original;
  });

  test('cancels the timer when the connection immediately fails', async () => {
    const db = require('../../db-unified');
    connect.mockRejectedValueOnce(new Error('synthetic connection failure'));
    await expect(db.initializeDatabase()).rejects.toThrow('synthetic connection failure');
    expect(db.getDatabaseStatus().state).toBe('failed');
    expect(require('../../store').read).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('cancels the timer after successful connection', async () => {
    const db = require('../../db-unified');
    connect.mockResolvedValueOnce({ collection: () => ({ createIndex: async () => {} }) });
    await expect(db.initializeDatabase()).resolves.toBe('mongodb');
    expect(jest.getTimerCount()).toBe(0);
  });

  test('keeps the deadline active while the connection never settles and fails closed', async () => {
    const db = require('../../db-unified');
    connect.mockReturnValue(new Promise(() => {}));
    const outcome = db.initializeDatabase().catch(error => error);
    await jest.advanceTimersByTimeAsync(2999);
    expect(db.getDatabaseStatus().state).toBe('in_progress');
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(outcome).resolves.toMatchObject({
      message: 'MongoDB connection timed out after 3000ms',
    });
    expect(db.getDatabaseStatus().state).toBe('failed');
    expect(require('../../store').read).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });
});
