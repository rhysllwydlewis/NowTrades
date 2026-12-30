'use strict';

const { createHash, randomUUID } = require('node:crypto');

const MAX_BYTES = 10 * 1024 * 1024;
const FORMATS = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const columns =
  'asset_id, owner_id, request_id, size_bytes, mime_type, digest, state, object_revision';

function failure(code) {
  return Object.assign(new Error(code), { code });
}

function checkOwner(owner) {
  if (typeof owner !== 'string' || !owner.trim() || owner.length > 128) {
    throw failure('MEDIA_INVALID_OWNER');
  }
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function descriptor(row) {
  return { id: row.asset_id, contentType: row.mime_type, size: row.size_bytes, state: row.state };
}

async function inTransaction(pool, run) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      broken = rollbackError;
    }
    throw error;
  } finally {
    client.release(broken);
  }
}

async function reserve(pool, owner, request, contentType, size, digest) {
  return inTransaction(pool, async client => {
    const scope = await client.query(
      'SELECT owner_id FROM nt_media_quota WHERE owner_id=$1 FOR UPDATE',
      [owner]
    );
    if (!scope.rowCount) {
      throw failure('MEDIA_SCOPE_UNAVAILABLE');
    }
    const existing = await client.query(
      `SELECT ${columns} FROM nt_media_asset WHERE owner_id=$1 AND request_id=$2`,
      [owner, request]
    );
    const row = existing.rows[0];
    if (row) {
      if (row.mime_type !== contentType || row.size_bytes !== size || row.digest !== digest) {
        throw failure('MEDIA_REQUEST_CONFLICT');
      }
      return row;
    }
    const charged = await client.query(
      'UPDATE nt_media_quota SET allocated_bytes=allocated_bytes+$2 WHERE owner_id=$1 AND capacity_bytes-allocated_bytes >= $2 RETURNING owner_id',
      [owner, size]
    );
    if (!charged.rowCount) {
      throw failure('MEDIA_QUOTA_EXCEEDED');
    }
    const inserted = await client.query(
      `INSERT INTO nt_media_asset (asset_id,owner_id,request_id,size_bytes,mime_type,digest) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${columns}`,
      [randomUUID(), owner, request, size, contentType, digest]
    );
    return inserted.rows[0];
  });
}

async function markReady(pool, row, revision) {
  const result = await pool.query(
    `UPDATE nt_media_asset SET state='ready',object_revision=$3,ready_at=clock_timestamp()
     WHERE owner_id=$1 AND asset_id=$2 AND state='reserved' RETURNING ${columns}`,
    [row.owner_id, row.asset_id, revision]
  );
  if (result.rowCount) {
    return result.rows[0];
  }
  // Another concurrent retry may already have verified this same immutable version.
  const existing = await pool.query(
    `SELECT ${columns} FROM nt_media_asset WHERE owner_id=$1 AND asset_id=$2 AND state='ready' AND object_revision=$3`,
    [row.owner_id, row.asset_id, revision]
  );
  if (!existing.rowCount) {
    throw failure('MEDIA_STATE_CHANGED');
  }
  return existing.rows[0];
}

function objectKey(row) {
  return `homepage-media/${row.asset_id}`;
}

async function readVersion(store, row, revision, from, to) {
  const result = await store.readRange({ key: objectKey(row), revision, from, to });
  if (
    result?.revision !== revision ||
    result.from !== from ||
    result.to !== to ||
    result.total !== row.size_bytes ||
    !Buffer.isBuffer(result.bytes) ||
    result.bytes.length !== to - from + 1
  ) {
    throw failure('MEDIA_OBJECT_MISMATCH');
  }
  if (from === 0 && to === row.size_bytes - 1 && hash(result.bytes) !== row.digest) {
    throw failure('MEDIA_OBJECT_MISMATCH');
  }
  return result.bytes;
}

// Dormant building block: only callers with a trusted, already-authorised owner may
// invoke it. There is deliberately no URL signer, route, deletion or publication hook.
function createMediaRegistry({ pool, store }) {
  async function upload({ owner, request, contentType, bytes }) {
    checkOwner(owner);
    if (
      typeof request !== 'string' ||
      !UUID.test(request) ||
      !FORMATS.has(contentType) ||
      !Buffer.isBuffer(bytes) ||
      !bytes.length ||
      bytes.length > MAX_BYTES
    ) {
      throw failure('MEDIA_INVALID_UPLOAD');
    }
    // Take one bounded snapshot before the first await: callers cannot mutate the
    // checked bytes between reservation and storage.
    const snapshot = Buffer.from(bytes);
    const row = await reserve(pool, owner, request, contentType, snapshot.length, hash(snapshot));
    if (row.state === 'ready') {
      return descriptor(row);
    }
    const key = objectKey(row);
    // I/O is outside the transaction. A lost acknowledgement leaves a recoverable
    // reservation. A retry must use create-if-absent; never overwrite the object.
    await store.putIfAbsent({ key, bytes: snapshot, contentType });
    const head = await store.head({ key });
    if (
      head?.size !== row.size_bytes ||
      typeof head.revision !== 'string' ||
      !head.revision.length ||
      head.revision.length > 512
    ) {
      throw failure('MEDIA_OBJECT_MISMATCH');
    }
    await readVersion(store, row, head.revision, 0, row.size_bytes - 1);
    return descriptor(await markReady(pool, row, head.revision));
  }

  async function read({ owner, id, from = 0, to }) {
    checkOwner(owner);
    if (typeof id !== 'string' || !UUID.test(id)) {
      throw failure('MEDIA_NOT_FOUND');
    }
    const result = await pool.query(
      `SELECT ${columns} FROM nt_media_asset WHERE owner_id=$1 AND asset_id=$2 AND state='ready'`,
      [owner, id]
    );
    const row = result.rows[0];
    if (!row) {
      throw failure('MEDIA_NOT_FOUND');
    }
    const end = to === undefined ? row.size_bytes - 1 : to;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(end) ||
      from < 0 ||
      end < from ||
      end >= row.size_bytes
    ) {
      throw failure('MEDIA_INVALID_RANGE');
    }
    const bytes = await readVersion(store, row, row.object_revision, from, end);
    return { ...descriptor(row), from, to: end, bytes };
  }

  return { upload, read };
}

module.exports = { createMediaRegistry, MAX_BYTES };
