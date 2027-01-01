'use strict';

// Exercise the actual unified local adapter and store using an in-memory
// fixture filesystem. No real collection, backup, directory or file is touched.
jest.mock('../../db', () => ({
  isMongoAvailable: () => false,
  connect: jest.fn(),
}));
jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
const fs = require('fs');
const path = require('path');

describe('strict local enquiry reads and writes', () => {
  const strict = { throwOnError: true, requireCurrent: true };
  const env = {};
  let db, fixture, read, write, rename, mkdir, backup;
  const name = 'contact_enquiries.json';
  const collection = 'contact_enquiries';
  const queueName = 'community_reports.json';
  const fixtureFile = file =>
    [name, 'external_contacts.json', queueName].some(target => file.includes(target));

  beforeAll(async () => {
    for (const key of [
      'DATABASE_URL',
      'NOWTRADES_PRIVATE_DEMO',
      'NOWTRADES_LOCAL_ACCEPTANCE',
      'NODE_ENV',
    ]) {
      env[key] = process.env[key];
      delete process.env[key];
    }
    process.env.NODE_ENV = 'test';
    db = require('../../db-unified');
    expect(await db.initializeDatabase()).toBe('local');
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  beforeEach(() => {
    fixture = new Map([
      [`${name}.bak`, JSON.stringify([{ id: 'fixture', status: 'old backup' }])],
      [`${queueName}.bak`, JSON.stringify([{ id: 'stale-report', status: 'open' }])],
    ]);
    const original = fs.readFileSync;
    read = jest.spyOn(fs, 'readFileSync').mockImplementation((filename, ...args) => {
      const file = path.basename(String(filename));
      if (fixtureFile(file)) {
        if (!fixture.has(file)) {
          throw Object.assign(new Error('Synthetic missing collection'), { code: 'ENOENT' });
        }
        return fixture.get(file);
      }
      return original(filename, ...args);
    });
    write = jest.spyOn(fs, 'writeFileSync').mockImplementation((filename, data) => {
      fixture.set(path.basename(String(filename)), data);
    });
    rename = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      fixture.set(path.basename(String(to)), fixture.get(path.basename(String(from))));
      fixture.delete(path.basename(String(from)));
    });
    backup = jest
      .spyOn(fs, 'copyFileSync')
      .mockImplementation((from, to) =>
        fixture.set(path.basename(String(to)), fixture.get(path.basename(String(from))))
      );
    mkdir = jest.spyOn(fs, 'mkdirSync').mockImplementation(() => {
      throw new Error('Unexpected fixture initialization');
    });
    const exists = fs.existsSync;
    jest.spyOn(fs, 'existsSync').mockImplementation(filename => {
      const file = path.basename(String(filename));
      return fixtureFile(file) ? fixture.has(file) : exists(filename);
    });
  });

  afterEach(() => jest.restoreAllMocks());

  test.each(['', '{corrupt', undefined])(
    'rejects unavailable primary for reads and updates (%p)',
    async raw => {
      if (raw !== undefined) {
        fixture.set(name, raw);
      }
      await expect(db.read(collection, strict)).rejects.toThrow();
      await expect(db.findOne(collection, { id: 'fixture' }, strict)).rejects.toThrow();
      await expect(
        db.updateOne(collection, { id: 'fixture' }, { $set: { status: 'closed' } }, strict)
      ).rejects.toThrow();
      expect(read.mock.calls.some(([file]) => String(file).endsWith('.bak'))).toBe(false);
      expect(write).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
      expect(mkdir).not.toHaveBeenCalled();
      expect(backup).not.toHaveBeenCalled();
    }
  );

  test.each(['', '{corrupt', '{}', undefined])(
    'strict local queue find rejects missing/corrupt/non-array current primary (%p) without fallback',
    async raw => {
      if (raw !== undefined) {
        fixture.set(queueName, raw);
      }
      // requireCurrent alone must propagate failure too; neither call may read the stale backup.
      await expect(
        db.find('community_reports', { status: 'open' }, { requireCurrent: true })
      ).rejects.toThrow();
      await expect(db.find('community_reports', () => true, strict)).rejects.toThrow();
      expect(read.mock.calls.some(([file]) => String(file).endsWith('.bak'))).toBe(false);
      expect(write).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
      expect(mkdir).not.toHaveBeenCalled();
      expect(backup).not.toHaveBeenCalled();
    }
  );

  test('strict queue find returns actual current matches and a genuine empty result', async () => {
    fixture.set(
      queueName,
      JSON.stringify([
        { id: 'current-open', status: 'open' },
        { id: 'current-dismissed', status: 'dismissed' },
      ])
    );
    await expect(db.find('community_reports', { status: 'open' }, strict)).resolves.toEqual([
      { id: 'current-open', status: 'open' },
    ]);
    await expect(
      db.find('community_reports', row => row.status === 'dismissed', { requireCurrent: true })
    ).resolves.toEqual([{ id: 'current-dismissed', status: 'dismissed' }]);
    fixture.set(queueName, '[]');
    await expect(db.find('community_reports', { status: 'open' }, strict)).resolves.toEqual([]);
    expect(read.mock.calls.some(([file]) => String(file).endsWith('.bak'))).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  test('reporting count and sorted-edge reads distinguish a missing primary and genuine empty data', async () => {
    const edge = () =>
      db.findWithOptions('community_reports', {}, { ...strict, limit: 1, sort: { timestamp: 1 } });
    await expect(db.count('community_reports', {}, strict)).rejects.toThrow();
    await expect(edge()).rejects.toThrow();
    fixture.set(queueName, '[]');
    await expect(db.count('community_reports', {}, strict)).resolves.toBe(0);
    await expect(edge()).resolves.toEqual([]);
    expect(read.mock.calls.some(([file]) => String(file).endsWith('.bak'))).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  test('unregistered external collection fails without initialization', async () => {
    await expect(db.read('external_contacts', strict)).rejects.toThrow('Unknown collection');
    await expect(db.findOne('external_contacts', { id: 'fixture' }, strict)).rejects.toThrow(
      'Unknown collection'
    );
    await expect(
      db.updateOne('external_contacts', { id: 'fixture' }, { $set: { status: 'closed' } }, strict)
    ).rejects.toThrow('Unknown collection');
    expect(write).not.toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
  });

  test('writes only the current valid primary and preserves other fields', async () => {
    fixture.set(name, JSON.stringify([{ id: 'fixture', status: 'new', reference: 'current' }]));
    await expect(
      db.updateOne(collection, { id: 'fixture' }, { $set: { status: 'resolved' } }, strict)
    ).resolves.toBe(true);
    await expect(db.findOne(collection, { id: 'fixture' }, strict)).resolves.toEqual({
      id: 'fixture',
      status: 'resolved',
      reference: 'current',
    });
    expect(JSON.parse(fixture.get(`${name}.bak`))).toEqual([
      { id: 'fixture', status: 'new', reference: 'current' },
    ]);
    expect(mkdir).not.toHaveBeenCalled();
  });

  test('does not replace a primary that became unreadable before strict replacement', async () => {
    fixture.set(name, JSON.stringify([{ id: 'fixture', status: 'new' }]));
    let reads = 0;
    read.mockImplementation(filename => {
      expect(path.basename(String(filename))).toBe(name);
      if (++reads === 1) {
        return fixture.get(name);
      }
      throw new Error('Synthetic primary unavailable');
    });
    await expect(
      db.updateOne(collection, { id: 'fixture' }, { $set: { status: 'resolved' } }, strict)
    ).rejects.toThrow('Synthetic primary unavailable');
    expect(write).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
  });
});
