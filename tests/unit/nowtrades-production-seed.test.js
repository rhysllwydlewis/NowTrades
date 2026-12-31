'use strict';

jest.mock('../../db-unified', () => ({
  read: jest.fn(async () => []),
  write: jest.fn(async () => true),
  upsertOne: jest.fn(async () => true),
  initializeDatabase: jest.fn(),
}));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

test('seeds the production taxonomy without fabricating records or importing local files', async () => {
  const previous = process.env;
  try {
    jest.clearAllMocks();
    process.env = { ...previous, NODE_ENV: 'production' };
    delete process.env.OWNER_EMAIL;
    delete process.env.OWNER_PASSWORD;
    const db = require('../../db-unified');
    await require('../../seed').seed({
      seedUsers: true,
      seedSuppliers: true,
      seedPackages: true,
      autoMigrateFromLocal: true,
    });
    expect(db.initializeDatabase).not.toHaveBeenCalled();
    expect(db.write.mock.calls.map(([name]) => name)).not.toContain('badges');
    expect(db.upsertOne).toHaveBeenCalledWith(
      'badges',
      { id: 'expert' },
      {},
      expect.objectContaining({ id: 'expert' })
    );
    expect(db.write.mock.calls.map(([name]) => name)).not.toContain('users');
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
    process.env = previous;
  }
});

test.each([undefined, 'synthetic-preview-operator-credential'])(
  'isolated account bootstrap requires an explicit credential for a demo admin: %p',
  async credential => {
    const previous = process.env;
    try {
      jest.clearAllMocks();
      process.env = { ...previous, NODE_ENV: 'test' };
      delete process.env.OWNER_EMAIL;
      if (credential === undefined) {
        delete process.env.OWNER_PASSWORD;
      } else {
        process.env.OWNER_PASSWORD = credential;
      }
      const db = require('../../db-unified');
      await require('../../seed').seed({
        seedUsers: true,
        seedSuppliers: false,
        seedPackages: false,
        autoMigrateFromLocal: false,
      });
      const users = db.write.mock.calls.find(([name]) => name === 'users')[1];
      expect(users.map(user => user.role)).toEqual(
        credential ? ['admin', 'supplier', 'customer'] : ['supplier', 'customer']
      );
      if (credential) {
        const admin = users.find(user => user.role === 'admin');
        expect(require('bcryptjs').compareSync(credential, admin.passwordHash)).toBe(true);
      }
    } finally {
      process.env = previous;
    }
  }
);
