'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { BSON } = require('mongodb');
const dbUnified = require('../db-unified');
const logger = require('../utils/logger');
const configuration = require('../scripts/neon-adapter/config');

const COLLECTIONS = Object.freeze([
  'users',
  'suppliers',
  'packages',
  'categories',
  'plans',
  'notes',
  'messages',
  'threads',
  'events',
  'reviews',
  'reports',
  'audit_logs',
  'search_history',
  'photos',
  'payments',
  'settings',
  'badges',
  'marketplace_listings',
  'tickets',
  'newsletterSubscribers',
  'savedItems',
]);
const VERSION = 'selected-data-v2';
const MAX_BYTES = 64 * 1024 * 1024;
const NAME = /^backup-v2-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/u;
const LEGACY = /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.json$/u;
const directory = path.join(__dirname, '..', 'backups');

class SnapshotError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

function collectionShape(name, value) {
  const record = v =>
    v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
  if (name === 'settings' ? !record(value) : !Array.isArray(value) || !value.every(record)) {
    throw new SnapshotError(422, 'Unexpected collection shape.');
  }
}

function canRestoreLocally() {
  try {
    const { localAcceptance, url } = configuration();
    return (
      localAcceptance &&
      process.env.NOWTRADES_SNAPSHOT_REHEARSAL === 'synthetic' &&
      url.username === 'nt_snapshot' &&
      Number(url.port) > 1023 &&
      Number(url.port) !== 5432 &&
      !Object.entries(process.env).some(([key, value]) => /^PG[A-Z_]/u.test(key) && value)
    );
  } catch {
    return false;
  }
}

function validateFilename(filename) {
  if (typeof filename !== 'string' || !(NAME.test(filename) || LEGACY.test(filename))) {
    throw new SnapshotError(400, 'Invalid filename');
  }
}

function decodeFile(text) {
  try {
    const file = JSON.parse(text);
    if (
      file.version !== VERSION ||
      typeof file.payload !== 'string' ||
      digest(file.payload) !== file.sha256
    ) {
      throw new Error('Invalid envelope');
    }
    const { createdAt, data } = JSON.parse(file.payload);
    if (
      typeof createdAt !== 'string' ||
      new Date(createdAt).toISOString() !== createdAt ||
      Object.keys(data).length !== COLLECTIONS.length
    ) {
      throw new Error('Invalid manifest');
    }
    for (const name of COLLECTIONS) {
      if (!Object.hasOwn(data, name)) {
        throw new Error('Missing collection');
      }
      data[name] = BSON.EJSON.deserialize(data[name], { relaxed: true });
      collectionShape(name, data[name]);
    }
    return { data, createdAt };
  } catch {
    throw new SnapshotError(422, 'Snapshot is incomplete or unreadable. No data was restored.');
  }
}

async function create({ dir = directory, db = dbUnified, audit } = {}) {
  const createdAt = new Date().toISOString();
  const data = {};
  let bytes = 0;
  await db.withTransaction(
    async () => {
      for (const name of COLLECTIONS) {
        const records = await db.read(name, { throwOnError: true });
        collectionShape(name, records);
        data[name] = BSON.EJSON.serialize(records, { relaxed: true });
        bytes += Buffer.byteLength(JSON.stringify(data[name]));
        if (bytes > MAX_BYTES) {
          throw new SnapshotError(413, 'The selected data exceeds the local snapshot size limit.');
        }
      }
    },
    { requireRollback: true, lockCollections: COLLECTIONS }
  );

  const payload = JSON.stringify({ createdAt, data });
  const serialized = JSON.stringify({ version: VERSION, sha256: digest(payload), payload });
  const size = Buffer.byteLength(serialized);
  if (size > MAX_BYTES) {
    throw new SnapshotError(413, 'The selected data exceeds the local snapshot size limit.');
  }
  const filename = `backup-v2-${randomUUID()}.json`;
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = path.join(dir, `.${randomUUID()}.tmp`);
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(serialized, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    // Publish complete bytes without ever replacing another snapshot.
    const target = path.join(dir, filename);
    await fs.link(temporary, target);
    if (audit) {
      try {
        if (!(await audit({ filename, collections: COLLECTIONS.length }))) {
          throw new Error('Snapshot creation audit was not saved');
        }
      } catch (error) {
        await fs.unlink(target);
        throw error;
      }
    }
  } finally {
    await fs.rm(temporary, { force: true }).catch(error => {
      logger.warn('Temporary snapshot cleanup failed', { code: error.code });
    });
  }
  return { filename, size, createdAt };
}

async function list(dir = directory) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  });
  const local = canRestoreLocally();
  const files = [];
  for (const { name: filename } of entries.filter(
    e => e.isFile() && (NAME.test(e.name) || LEGACY.test(e.name))
  )) {
    const info = await fs.lstat(path.join(dir, filename));
    if (info.isFile()) {
      const legacy = LEGACY.test(filename);
      files.push({
        filename,
        size: info.size,
        createdAt: info.mtime.toISOString(),
        legacy,
        restorable: !legacy && local,
      });
    }
  }
  return files.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function readSnapshot(source) {
  const handle = await fs.open(
    source,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > MAX_BYTES) {
      throw new SnapshotError(422, 'Snapshot file is empty, invalid or too large.');
    }
    return decodeFile(await handle.readFile('utf8'));
  } finally {
    await handle.close();
  }
}

async function restore({ filename, confirmedFilename, audit, dir = directory, db = dbUnified }) {
  validateFilename(filename);
  const source = path.join(dir, filename);
  const info = await fs.lstat(source);
  if (!info.isFile()) {
    throw new SnapshotError(400, 'Invalid snapshot file');
  }
  if (LEGACY.test(filename)) {
    throw new SnapshotError(409, 'Legacy snapshots cannot be verified or restored automatically.');
  }
  if (confirmedFilename !== filename) {
    throw new SnapshotError(400, 'Confirm the selected snapshot before restoring.');
  }
  if (!canRestoreLocally()) {
    throw new SnapshotError(403, 'Restore is available only in an isolated local test database.');
  }
  const parsed = await readSnapshot(source);
  await db.withTransaction(
    async () => {
      for (const name of COLLECTIONS) {
        if (!(await db.write(name, parsed.data[name]))) {
          throw new Error('Unacknowledged snapshot restore');
        }
      }
      if (!(await audit({ filename, collectionsRestored: COLLECTIONS.length }))) {
        throw new Error('Snapshot restore audit was not saved');
      }
    },
    { requireRollback: true, lockCollections: COLLECTIONS }
  );
  return { collectionsRestored: COLLECTIONS.length, backupDate: parsed.createdAt };
}

module.exports = { create, list, restore, COLLECTIONS, SnapshotError };
