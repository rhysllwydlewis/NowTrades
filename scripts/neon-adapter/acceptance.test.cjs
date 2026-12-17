'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { ObjectId } = require('mongodb');

// Never connect to a non-local database, even when run outside of GitHub Actions.
if (process.env.NOWTRADES_LOCAL_ACCEPTANCE !== 'true') {
  throw Error('This test requires the isolated acceptance PostgreSQL service');
}
const adapter = require('./index.js'); // additionally validates database name, host and CI flags
const name = `adapter_test_${randomUUID()}`;
let db;
let collection;
test.before(async () => {
  db = await adapter.connect();
  collection = db.collection(name);
});
test.after(async () => {
  try {
    if (collection) {
      await collection.drop();
    }
  } finally {
    await adapter.close();
  }
});

test('preserves typed project data across separate Node processes', async () => {
  const _id = new ObjectId();
  const due = new Date('2035-03-15T12:00:00Z');
  await collection.insertOne({ _id, due, budget: 50 });
  execFileSync(
    process.execPath,
    [
      '-e',
      `
    const adapter = require('./index.js');
    const { ObjectId } = require('mongodb');
    (async () => {
      const c = await adapter.getCollection(process.argv[1]);
      const saved = await c.findOne({_id:new ObjectId(process.argv[2])});
      if (!(saved.due instanceof Date) || saved.due.toISOString() !== process.argv[3]) throw Error('Date mismatch');
      await c.updateOne({_id:saved._id}, {$inc:{budget:25}});
    })().finally(adapter.close);
  `,
      name,
      _id.toHexString(),
      due.toISOString(),
    ],
    { cwd: __dirname }
  );
  assert.deepEqual(await collection.findOne({ _id }), { _id, due, budget: 75 });
});

test('concurrent updates survive row locking; a failed transaction rolls back', async () => {
  const _id = new ObjectId();
  await collection.insertOne({ _id, count: 0 });
  await Promise.all(
    Array.from({ length: 8 }, () => collection.updateOne({ _id }, { $inc: { count: 1 } }))
  );
  const session = db.client.startSession();
  await assert.rejects(
    session.withTransaction(async () => {
      await collection.updateOne({ _id }, { $inc: { count: 1 } });
      assert.equal((await collection.findOne({ _id })).count, 9);
      throw Error('rollback');
    }),
    /rollback/
  );
  await session.endSession();
  assert.equal((await collection.findOne({ _id })).count, 8);
});

test('partial TTL removes expired dates but preserves other rows and releases unique keys', async () => {
  await collection.createIndex({ slot: 1 }, { unique: true, sparse: true });
  await collection.createIndex(
    { expires: 1 },
    { expireAfterSeconds: 60, partialFilterExpression: { kind: 'temporary' } }
  );
  const past = new Date(Date.now() - 120000);
  await collection.insertMany([
    { slot: 1, kind: 'temporary', expires: past },
    { slot: 2, kind: 'retained', expires: past },
    { slot: 3, kind: 'temporary', expires: past.toISOString() },
    { slot: 4, kind: 'temporary', expires: new Date(Date.now() + 60000) },
    { slot: 5, kind: 'temporary' },
  ]);
  assert.equal(await collection.countDocuments({ slot: { $exists: true } }), 4);
  assert.deepEqual(await collection.aggregate([{ $match: { slot: 1 } }]).toArray(), []);
  await collection.insertOne({ slot: 1 });
  await assert.rejects(collection.insertOne({ slot: 1 }), { code: 11000 });
});

test('physical expiry sweep removes only eligible BSON dates', async () => {
  await collection.createIndex(
    { expires: 1 },
    { expireAfterSeconds: 60, partialFilterExpression: { kind: 'temporary' } }
  );
  await collection.insertOne({ slot: 6, kind: 'temporary', expires: new Date(0) });
  const { Client } = require('pg');
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const count = async () =>
      (
        await client.query(
          'SELECT jsonb_array_length(documents) AS n FROM nowtrades_collections WHERE name=$1',
          [name]
        )
      ).rows[0].n;
    const before = await count();
    await adapter.sweepExpired();
    assert.equal(await count(), before - 1);
    await adapter.sweepExpired();
    assert.equal(await count(), before - 1);
  } finally {
    await client.end();
  }
});

test('create and list collections honour the current transaction', async () => {
  const session = db.client.startSession();
  const temporary = `adapter_transaction_${randomUUID()}`;
  await assert.rejects(
    session.withTransaction(async () => {
      await db.createCollection(temporary);
      assert.equal((await db.listCollections({ name: temporary }).toArray()).length, 1);
      throw Error('rollback');
    }),
    /rollback/
  );
  await session.endSession();
  assert.equal((await db.listCollections({ name: temporary }).toArray()).length, 0);
});

test('simultaneous quote retries insert only one owned intent', async () => {
  const identity = { userId: 'synthetic-customer', retryScope: randomUUID() };
  const attempts = await Promise.all(
    Array.from({ length: 8 }, () =>
      collection.insertIfAbsent(identity, { ...identity, quoteId: randomUUID() })
    )
  );
  assert.equal(attempts.filter(attempt => attempt.inserted).length, 1);
  assert.equal(new Set(attempts.map(attempt => attempt.document.quoteId)).size, 1);
  assert.equal(await collection.countDocuments(identity), 1);
});
