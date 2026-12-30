'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ObjectId } = require('mongodb');
const snapshots = require('../../services/adminSnapshots.service');

describe('selected local snapshots', () => {
  let dir;
  let db;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-synthetic-snapshot-'));
    db = {
      withTransaction: jest.fn(fn => fn()),
      read: jest.fn(async n =>
        n === 'settings' ? { enabled: false } : [{ _id: new ObjectId(), when: new Date(0) }]
      ),
      write: jest.fn(),
    };
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('publishes private, uniquely named, fixed-scope snapshots only after all strict reads', async () => {
    const [first, second] = await Promise.all([
      snapshots.create({ dir, db }),
      snapshots.create({ dir, db }),
    ]);
    expect(first.filename).not.toEqual(second.filename);
    expect(db.withTransaction.mock.calls[0][1]).toEqual({
      requireRollback: true,
      lockCollections: snapshots.COLLECTIONS,
    });
    expect(db.read.mock.calls.every(([, options]) => options.throwOnError)).toBe(true);
    const file = path.join(dir, first.filename);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    const { data } = JSON.parse(JSON.parse(await fs.readFile(file, 'utf8')).payload);
    expect(Object.keys(data)).toEqual(snapshots.COLLECTIONS);
    expect(data.settings).toEqual({ enabled: false });
    expect(data.users[0]._id.$oid).toHaveLength(24);
    expect(data.users[0].when.$date).toBeTruthy();
    expect((await fs.readdir(dir)).sort()).toEqual([first.filename, second.filename].sort());
  });

  it.each(['read failure', 'mis-shaped settings', 'mis-shaped records'])(
    'does not publish a partial file: %s',
    async reason => {
      db.read.mockImplementation(async n => {
        if (n === 'savedItems' && reason === 'read failure') {
          throw Error('synthetic failure');
        }
        if (n === 'settings') {
          return reason === 'mis-shaped settings' ? [] : {};
        }
        return reason === 'mis-shaped records' ? [null] : [];
      });
      await expect(snapshots.create({ dir, db })).rejects.toThrow();
      expect(await fs.readdir(dir)).toEqual([]);
    }
  );

  it('removes the file if the admin operation cannot be audited', async () => {
    await expect(snapshots.create({ dir, db, audit: async () => null })).rejects.toThrow('audit');
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('keeps legacy files listed, but never reads one for automatic restore', async () => {
    const filename = 'backup-2026-01-01T08-30-00.json';
    await fs.writeFile(path.join(dir, filename), 'unverified');
    expect(await snapshots.list(dir)).toEqual([
      expect.objectContaining({ filename, legacy: true, restorable: false }),
    ]);
    await expect(
      snapshots.restore({ filename, confirmedFilename: filename, dir, db })
    ).rejects.toMatchObject({ status: 409 });
    expect(db.write).not.toHaveBeenCalled();
  });

  it('requires confirmation of this exact filename and an isolated local test database', async () => {
    const { filename } = await snapshots.create({ dir, db });
    await expect(
      snapshots.restore({ filename, confirmedFilename: 'yes', dir, db })
    ).rejects.toMatchObject({ status: 400 });
    const original = process.env.NOWTRADES_LOCAL_ACCEPTANCE;
    try {
      delete process.env.NOWTRADES_LOCAL_ACCEPTANCE;
      await expect(
        snapshots.restore({ filename, confirmedFilename: filename, dir, db })
      ).rejects.toMatchObject({ status: 403 });
    } finally {
      if (original !== undefined) {
        process.env.NOWTRADES_LOCAL_ACCEPTANCE = original;
      }
    }
    expect(db.write).not.toHaveBeenCalled();
  });
});
