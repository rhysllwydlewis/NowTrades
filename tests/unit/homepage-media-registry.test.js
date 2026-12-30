'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { createMediaRegistry, MAX_BYTES } = require('../../services/homepage-media/registry');

const bytes = Buffer.from([1, 7, 16, 31]);
const request = randomUUID();
const id = randomUUID();
const owner = 'synthetic-owner';
const input = { owner, request, contentType: 'video/mp4', bytes };
const row = {
  asset_id: id,
  owner_id: owner,
  request_id: request,
  state: 'reserved',
  size_bytes: bytes.length,
  mime_type: input.contentType,
  digest: createHash('sha256').update(bytes).digest('hex'),
  object_revision: null,
};
const ready = { ...row, state: 'ready', object_revision: 'fixture-v1' };
const result = row => ({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });

// These tests check the boundaries around the provider and DB, not SQL semantics.
// The CI/native acceptance test exercises the actual SQL on independent connections.
function boundary(existing, options = {}) {
  const session = { release: jest.fn(), query: jest.fn(async () => result(null)) };
  session.query
    .mockResolvedValueOnce(result(null)) // begin
    .mockResolvedValueOnce(result(options.noOwner ? null : { owner_id: owner }))
    .mockResolvedValueOnce(result(existing));
  if (!existing) {
    session.query
      .mockResolvedValueOnce(result(options.noQuota ? null : { owner_id: owner }))
      .mockResolvedValueOnce(result(row));
  }
  const pool = { connect: jest.fn(async () => session), query: jest.fn(async () => result(ready)) };
  const store = {
    putIfAbsent: jest.fn(async () => {}),
    head: jest.fn(async () => ({ size: bytes.length, revision: 'fixture-v1' })),
    readRange: jest.fn(async ({ revision, from, to }) => ({
      revision,
      from,
      to,
      total: bytes.length,
      bytes: bytes.subarray(from, to + 1),
    })),
  };
  return { pool, store, session, api: createMediaRegistry({ pool, store }) };
}

test.each([
  { owner: '' },
  { request: 'not-a-request-id' },
  { request: [request] },
  { contentType: 'application/octet-stream' },
  { bytes: Buffer.alloc(0) },
  { bytes: Buffer.alloc(MAX_BYTES + 1) },
  { bytes: 'not bytes' },
])('invalid uploads are rejected before booking quota or contacting storage', async invalid => {
  const { api, pool, store } = boundary();
  await expect(api.upload({ ...input, ...invalid })).rejects.toMatchObject({
    code: invalid.owner === '' ? 'MEDIA_INVALID_OWNER' : 'MEDIA_INVALID_UPLOAD',
  });
  expect(pool.connect).not.toHaveBeenCalled();
  expect(store.putIfAbsent).not.toHaveBeenCalled();
});

test('fresh upload only returns verified public-facing metadata, never the internal object key', async () => {
  const { api, store, session } = boundary();
  expect(await api.upload(input)).toEqual({
    id,
    contentType: 'video/mp4',
    size: 4,
    state: 'ready',
  });
  expect(store.readRange).toHaveBeenCalledWith({
    key: `homepage-media/${id}`,
    revision: 'fixture-v1',
    from: 0,
    to: 3,
  });
  expect(session.release).toHaveBeenCalledTimes(1);
});

test('a previously acknowledged upload returns its stable identity without re-uploading', async () => {
  const { api, store } = boundary(ready);
  expect((await api.upload(input)).id).toBe(id);
  expect(store.putIfAbsent).not.toHaveBeenCalled();
});

test('an accepted request cannot be reused with another payload', async () => {
  const { api, store, session } = boundary(ready);
  await expect(api.upload({ ...input, bytes: Buffer.from([1, 7, 16, 32]) })).rejects.toMatchObject({
    code: 'MEDIA_REQUEST_CONFLICT',
  });
  expect(store.putIfAbsent).not.toHaveBeenCalled();
  expect(session.query).toHaveBeenCalledWith('ROLLBACK');
});

test.each([
  [{ noOwner: true }, 'MEDIA_SCOPE_UNAVAILABLE'],
  [{ noQuota: true }, 'MEDIA_QUOTA_EXCEEDED'],
])('reservation rejection leaves object storage untouched', async (options, code) => {
  const { api, store } = boundary(null, options);
  await expect(api.upload(input)).rejects.toMatchObject({ code });
  expect(store.putIfAbsent).not.toHaveBeenCalled();
});

test('unusable provider metadata or corrupt readback never finalise a reservation', async () => {
  const badMeta = boundary(row);
  badMeta.store.head.mockResolvedValue({ size: 4, revision: '' });
  await expect(badMeta.api.upload(input)).rejects.toMatchObject({ code: 'MEDIA_OBJECT_MISMATCH' });
  expect(badMeta.pool.query).not.toHaveBeenCalled();
  const badBytes = boundary(row);
  badBytes.store.readRange.mockResolvedValue({
    from: 0,
    to: 3,
    total: 4,
    revision: 'fixture-v1',
    bytes: Buffer.alloc(4),
  });
  await expect(badBytes.api.upload(input)).rejects.toMatchObject({ code: 'MEDIA_OBJECT_MISMATCH' });
  expect(badBytes.pool.query).not.toHaveBeenCalled();
});

test('a concurrent finaliser must have acknowledged precisely this revision', async () => {
  const alreadyDone = boundary(row);
  alreadyDone.pool.query.mockResolvedValueOnce(result(null)).mockResolvedValueOnce(result(ready));
  expect((await alreadyDone.api.upload(input)).id).toBe(id);
  const notThere = boundary(row);
  notThere.pool.query.mockResolvedValue(result(null));
  await expect(notThere.api.upload(input)).rejects.toMatchObject({ code: 'MEDIA_STATE_CHANGED' });
});

test('reads return bytes for the requested inclusive span; malformed/different responses are rejected', async () => {
  const { api, store, pool } = boundary();
  expect((await api.read({ owner, id, from: 1, to: 2 })).bytes).toEqual(Buffer.from([7, 16]));
  await expect(api.read({ owner, id, from: 4 })).rejects.toMatchObject({
    code: 'MEDIA_INVALID_RANGE',
  });
  await expect(api.read({ owner, id: 'not-an-id' })).rejects.toMatchObject({
    code: 'MEDIA_NOT_FOUND',
  });
  pool.query.mockResolvedValueOnce(result(null));
  await expect(api.read({ owner: 'synthetic-other-owner', id })).rejects.toMatchObject({
    code: 'MEDIA_NOT_FOUND',
  });
  store.readRange.mockResolvedValue({ from: 0, to: 3, total: 4, revision: 'fixture-v1', bytes });
  await expect(api.read({ owner, id, from: 1, to: 2 })).rejects.toMatchObject({
    code: 'MEDIA_OBJECT_MISMATCH',
  });
});
