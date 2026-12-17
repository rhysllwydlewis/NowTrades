'use strict';

jest.mock('../../db-unified', () => ({
  read: jest.fn(async () => []),
  write: jest.fn(async () => true),
  initializeDatabase: jest.fn(),
}));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

test('seeds the production taxonomy without fabricating records or importing local files', async () => {
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const db = require('../../db-unified');
    await require('../../seed').seed({
      seedUsers: false,
      seedSuppliers: true,
      seedPackages: true,
      autoMigrateFromLocal: true,
    });
    expect(db.initializeDatabase).not.toHaveBeenCalled();
    expect(db.write.mock.calls.map(([name]) => name)).not.toContain('suppliers');
    expect(db.write.mock.calls.map(([name]) => name)).not.toContain('packages');
    expect(db.write).toHaveBeenCalledWith(
      'categories',
      expect.arrayContaining([expect.objectContaining({ slug: 'plumbing' })])
    );
    expect(db.write.mock.calls.find(([name]) => name === 'categories')[1]).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ slug: 'venues' })])
    );
  } finally {
    process.env.NODE_ENV = previous;
  }
});
