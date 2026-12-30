'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createMediaRegistry } = require('../../services/homepage-media/registry');
const { createFixtureStore } = require('./fixture-store.cjs');
const { fixtureDb, ciConfig } = require('./fixture-db.cjs');

async function removeStoppedFixture(root) {
  const hasPostmaster = await fs.access(path.join(root, 'pg', 'postmaster.pid')).then(
    () => true,
    error => {
      if (error.code !== 'ENOENT') {
        throw error;
      }
      return false;
    }
  );
  if (hasPostmaster) {
    throw new Error('A private fixture server may still be running; retaining its directory.');
  }
  await fs.rm(root, { recursive: true, force: true });
}

test(
  'private media registry: real PostgreSQL and independent immutable fixture stores',
  { timeout: 120000 },
  async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-media-registry-'));
    const blobs = path.join(root, 'objects');
    await fs.mkdir(blobs, { mode: 0o700 });
    let db;
    let pool;
    const owner = 'synthetic-manager';
    const client = (store = createFixtureStore(blobs), database = pool) =>
      createMediaRegistry({ pool: database, store });
    const sample = (bytes, changes = {}) => ({
      owner,
      request: randomUUID(),
      contentType: 'video/mp4',
      bytes: Buffer.from(bytes),
      ...changes,
    });
    const cost = async who =>
      Number(
        (await pool.query('SELECT allocated_bytes FROM nt_media_quota WHERE owner_id=$1', [who]))
          .rows[0].allocated_bytes
      );
    const asset = async request =>
      (
        await pool.query(
          'SELECT asset_id,state FROM nt_media_asset WHERE owner_id=$1 AND request_id=$2',
          [owner, request]
        )
      ).rows[0];
    let admitted;
    try {
      db = await fixtureDb(root);
      pool = db.newPool();
      await pool.query(
        "INSERT INTO nt_media_quota VALUES ($1,1024,0), ('other',256,0), ('bounded',12,0)",
        [owner]
      );

      await t.test(
        'upload snapshots bytes and a fresh reader returns the exact, owner-scoped range',
        async () => {
          const input = sample([10, 21, 34, 55, 89]);
          const pending = client().upload(input);
          input.bytes.fill(0);
          admitted = await pending;
          assert.equal(admitted.state, 'ready');
          assert.equal(admitted.contentType, 'video/mp4');
          assert.equal(await cost(owner), 5);
          const another = client();
          assert.deepEqual(
            (await another.read({ owner, id: admitted.id, from: 1, to: 3 })).bytes,
            Buffer.from([21, 34, 55])
          );
          await assert.rejects(another.read({ owner: 'other', id: admitted.id }), {
            code: 'MEDIA_NOT_FOUND',
          });
          await assert.rejects(another.read({ owner, id: admitted.id, from: 2, to: 5 }), {
            code: 'MEDIA_INVALID_RANGE',
          });
        }
      );

      await t.test(
        'two workers retrying the same reserved request converge on one ID and one charge',
        async () => {
          const before = await cost(owner);
          const input = sample('parallel');
          const store = createFixtureStore(blobs);
          let arrivals = 0,
            release;
          const together = new Promise(resolve => {
            release = resolve;
          });
          const barrier = {
            ...store,
            async putIfAbsent(args) {
              if (++arrivals === 2) {
                release();
              }
              await together;
              await store.putIfAbsent(args);
            },
          };
          const [a, b] = await Promise.all([
            client(barrier).upload(input),
            client(barrier).upload(input),
          ]);
          assert.deepEqual(a, b);
          assert.equal(await cost(owner), before + input.bytes.length);
          assert.deepEqual(await client().upload(input), a);
          await assert.rejects(client().upload({ ...input, contentType: 'video/webm' }), {
            code: 'MEDIA_REQUEST_CONFLICT',
          });
          await assert.rejects(
            client().upload({ ...input, bytes: Buffer.alloc(input.bytes.length) }),
            { code: 'MEDIA_REQUEST_CONFLICT' }
          );
        }
      );

      await t.test('concurrent distinct requests cannot overbook a fixed quota', async () => {
        const attempts = await Promise.allSettled(
          Array.from({ length: 6 }, () =>
            client().upload(sample([1, 2, 3, 4], { owner: 'bounded' }))
          )
        );
        assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 3);
        assert.deepEqual(
          attempts.filter(result => result.status === 'rejected').map(result => result.reason.code),
          Array(3).fill('MEDIA_QUOTA_EXCEEDED')
        );
        assert.equal(await cost('bounded'), 12);
      });

      await t.test(
        'lost upload acknowledgement remains private and retries without a second debit',
        async () => {
          const input = sample('recoverable');
          const before = await cost(owner);
          const store = createFixtureStore(blobs);
          const interrupt = {
            ...store,
            async putIfAbsent(args) {
              await store.putIfAbsent(args);
              throw new Error('fixture: lost put acknowledgement');
            },
          };
          await assert.rejects(client(interrupt).upload(input), /lost put acknowledgement/);
          const pending = await asset(input.request);
          assert.equal(pending.state, 'reserved');
          await assert.rejects(client().read({ owner, id: pending.asset_id }), {
            code: 'MEDIA_NOT_FOUND',
          });
          const recovered = await client().upload(input);
          assert.equal(recovered.id, pending.asset_id);
          assert.equal(await cost(owner), before + input.bytes.length);
          assert.deepEqual((await client().read({ owner, id: recovered.id })).bytes, input.bytes);
        }
      );

      await t.test(
        'a lost final acknowledgement is replayed from the committed ready row',
        async () => {
          const input = sample('final-acknowledgement');
          const before = await cost(owner);
          const uncertain = {
            connect: () => pool.connect(),
            async query(sql, args) {
              await pool.query(sql, args);
              throw new Error('fixture: lost ready acknowledgement');
            },
          };
          await assert.rejects(
            client(createFixtureStore(blobs), uncertain).upload(input),
            /lost ready acknowledgement/
          );
          const saved = await asset(input.request);
          assert.equal(saved.state, 'ready');
          assert.equal((await client().upload(input)).id, saved.asset_id);
          assert.equal(await cost(owner), before + input.bytes.length);
        }
      );
      await t.test(
        'wrong bytes cannot mark a reservation ready; range responses from the wrong revision are rejected',
        async () => {
          const input = sample('checksum');
          const store = createFixtureStore(blobs);
          const wrong = {
            ...store,
            async readRange(args) {
              const data = await store.readRange(args);
              return { ...data, bytes: Buffer.alloc(data.bytes.length) };
            },
          };
          await assert.rejects(client(wrong).upload(input), { code: 'MEDIA_OBJECT_MISMATCH' });
          assert.equal((await asset(input.request)).state, 'reserved');
          const recovered = await client().upload(input);
          const mismatch = {
            ...store,
            async readRange(args) {
              const data = await store.readRange(args);
              return { ...data, revision: 'not-the-pinned-revision' };
            },
          };
          await assert.rejects(client(mismatch).read({ owner, id: recovered.id, from: 0, to: 2 }), {
            code: 'MEDIA_OBJECT_MISMATCH',
          });
        }
      );

      await t.test(
        'a failed catalogue insert rolls back the byte charge; an unconfigured owner has no quota',
        async () => {
          const input = sample('rollback');
          const before = await cost(owner);
          const interrupted = {
            async connect() {
              const c = await pool.connect();
              return {
                release: error => c.release(error),
                query: (sql, args) =>
                  sql.startsWith('INSERT INTO nt_media_asset')
                    ? Promise.reject(new Error('fixture: failed insert'))
                    : c.query(sql, args),
              };
            },
          };
          await assert.rejects(
            client(createFixtureStore(blobs), interrupted).upload(input),
            /failed insert/
          );
          assert.equal(await cost(owner), before);
          assert.equal(await asset(input.request), undefined);
          await assert.rejects(client().upload({ ...input, owner: 'not-configured' }), {
            code: 'MEDIA_SCOPE_UNAVAILABLE',
          });
        }
      );

      await t.test(
        'the database rejects rewriting ready content metadata and never exposes an unapplied update',
        async () => {
          await assert.rejects(
            pool.query('UPDATE nt_media_asset SET size_bytes=size_bytes+1 WHERE asset_id=$1', [
              admitted.id,
            ]),
            { code: '23514' }
          );
          const stillReady = await client().read({ owner, id: admitted.id });
          assert.equal(stillReady.size, 5);
          assert.deepEqual(stillReady.bytes, Buffer.from([10, 21, 34, 55, 89]));
        }
      );
      await t.test(
        'new pool/store, and on the native fixture a full server restart, preserve bytes and owner boundary',
        async () => {
          await pool.end();
          pool = null;
          if (db.restart) {
            await db.restart();
          }
          pool = db.newPool();
          assert.deepEqual(
            (await client().read({ owner, id: admitted.id })).bytes,
            Buffer.from([10, 21, 34, 55, 89])
          );
          await assert.rejects(client().read({ owner: 'other', id: admitted.id }), {
            code: 'MEDIA_NOT_FOUND',
          });
        }
      );
    } finally {
      if (pool) {
        await pool.end();
      }
      if (db) {
        await db.close();
      }
      await removeStoppedFixture(root);
    }
  }
);

test('CI-service access requires the exact disposable loopback configuration', () => {
  assert.throws(() => ciConfig({}), /non-fixture/);
  assert.throws(
    () => ciConfig({ GITHUB_ACTIONS: 'true', CI: 'true', NODE_ENV: 'production' }),
    /non-fixture/
  );
});
