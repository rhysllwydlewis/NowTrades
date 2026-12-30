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
let db = null;
let collection = null;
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

test('empty-predicate reads preserve typed data, expiry, ordering and cursor options', async () => {
  const fixture = db.collection(`empty_predicate_${randomUUID()}`);
  const id = new ObjectId();
  const due = new Date('2035-03-15T12:00:00Z');
  const first = { _id: id, score: 1, profile: { due, tags: ['oak', null, 3] } };
  const second = { _id: 'second', score: 3 };
  const third = { _id: 'third', score: 2, kind: 'temporary', expires: '2000-01-01' };
  try {
    await fixture.createIndex(
      { expires: 1 },
      { expireAfterSeconds: 0, partialFilterExpression: { kind: 'temporary' } }
    );
    await fixture.insertMany([
      first,
      { _id: 'expired', kind: 'temporary', expires: new Date(0) },
      second,
      third,
    ]);
    assert.deepEqual(await fixture.find({}).toArray(), [first, second, third]);
    assert.deepEqual(await fixture.find().toArray(), [first, second, third]);
    assert.equal(await fixture.countDocuments({}), 3);
    assert.deepEqual(
      await fixture.find({}).sort({ score: -1 }).skip(1).limit(1).project({ _id: 1 }).toArray(),
      [{ _id: 'third' }]
    );
    const result = await fixture.findOne({});
    result.profile.tags.push('local change');
    assert.deepEqual(await fixture.findOne({ _id: id.toHexString() }), first);
    assert.deepEqual(await fixture.findOne({}), first);
    await assert.rejects(fixture.find(null).toArray());
  } finally {
    await fixture.drop();
  }
});

test('literal ID reads retain BSON/string matches, cursor ordering and predicate scope', async () => {
  const fixture = db.collection(`literal_id_${randomUUID()}`);
  const id = new ObjectId('0123456789abcdef01234567');
  const hex = id.toHexString();
  const due = new Date('2035-03-15T12:00:00Z');
  const stored = [
    { _id: id, rank: 2, owner: 'left', due },
    { _id: hex, rank: 1, owner: 'right', due },
    { _id: [hex, 'alternate'], rank: 3, owner: 'left' },
    { _id: 17, rank: 4 },
  ];
  try {
    await fixture.insertMany(stored);
    for (const value of [hex, id]) {
      assert.deepEqual(await fixture.find({ _id: value }).toArray(), stored.slice(0, 3));
      assert.deepEqual(await fixture.findOne({ _id: value }), stored[0]);
    }
    assert.deepEqual(
      await fixture
        .find({ _id: hex })
        .sort({ rank: 1 })
        .skip(1)
        .limit(1)
        .project({ due: 1 })
        .toArray(),
      [{ _id: id, due }]
    );
    assert.equal(await fixture.countDocuments({ _id: hex, owner: 'right' }), 1);
    assert.equal(await fixture.countDocuments({ _id: { $eq: hex } }), 3);
    assert.equal(await fixture.countDocuments({ _id: /^alternate$/ }), 1);
    assert.equal(await fixture.countDocuments({ _id: 17 }), 1);
    assert.equal(await fixture.countDocuments({ _id: null }), 0);
    assert.equal(await fixture.countDocuments({ _id: hex.toUpperCase() }), 0);
    let calls = 0;
    const changing = {
      get _id() {
        calls++;
        return calls === 4 ? 17 : hex;
      },
    };
    assert.deepEqual(await fixture.find(changing).toArray(), stored);
    assert.equal(calls, stored.length);
  } finally {
    await fixture.drop();
  }
});

test('literal ID lookup agrees with the generic interpreter on unusual stored row shapes', async () => {
  const { Client } = require('pg');
  const { BSON } = require('mongodb');
  const fixture = db.collection(`literal_shapes_${randomUUID()}`);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const id = new ObjectId();
  const key = id.toHexString();
  // A null-prototype predicate intentionally selects the original full-document interpreter.
  const reference = Object.assign(Object.create(null), { _id: key });
  try {
    for (const row of [
      {},
      { _id: null },
      { _id: false },
      { _id: [[id]] },
      { _id: { id } },
      [{ _id: id }],
      null,
      key,
      21,
      id,
      new Date('2035-01-01T00:00:00Z'),
    ]) {
      await client.query(
        'INSERT INTO nowtrades_collections(name,documents) VALUES ($1,$2::jsonb) ON CONFLICT(name) DO UPDATE SET documents=EXCLUDED.documents',
        [fixture.collectionName, BSON.EJSON.stringify([row])]
      );
      const [actual, expected] = await Promise.allSettled([
        fixture.find({ _id: key }).toArray(),
        fixture.find(reference).toArray(),
      ]);
      assert.equal(actual.status, expected.status);
      if (expected.status === 'fulfilled') {
        assert.deepEqual(actual.value, expected.value);
      } else {
        assert.equal(actual.reason.name, expected.reason.name);
        assert.equal(actual.reason.message, expected.reason.message);
      }
    }
  } finally {
    await client.end();
    await fixture.drop();
  }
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

test('can close twice and reconnect to persisted quote records in the same process', async () => {
  const fixture = { userId: 'reconnect-customer', retryScope: randomUUID() };
  const original = await collection.insertIfAbsent(fixture, { ...fixture, quoteId: randomUUID() });
  await Promise.all([adapter.close(), adapter.close()]);
  assert.equal(adapter.isConnected(), false);
  const current = await adapter.getCollection(name);
  assert.equal(adapter.isConnected(), true);
  assert.equal((await current.findOne(fixture)).quoteId, original.document.quoteId);
});

test('restores a scoped synthetic export into a fresh PostgreSQL database', async () => {
  const { Client } = require('pg');
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const { BSON } = require('mongodb');
  const restoreName = `nowtrades_restore_${randomUUID().replaceAll('-', '')}`;
  const customerId = new ObjectId();
  const projectId = new ObjectId();
  const quoteId = new ObjectId();
  const dueAt = new Date('2035-04-20T09:00:00.000Z');
  await collection.createIndex({ _kind: 1, ownerId: 1 }, { name: 'restore_owner_lookup' });
  await collection.insertMany([
    { _id: customerId, _kind: 'customer' },
    { _id: projectId, _kind: 'project', ownerId: customerId, dueAt },
    { _id: quoteId, _kind: 'quote', ownerId: customerId, projectId },
  ]);
  const source = new Client({ connectionString: process.env.DATABASE_URL });
  const targetUrl = new URL(process.env.DATABASE_URL);
  targetUrl.pathname = `/${restoreName}`;
  const target = new Client({ connectionString: targetUrl.toString() });
  let created = false;
  await source.connect();
  try {
    // Export only the known fixture collection using one consistent statement.
    // Never export unrelated rows from the CI database.
    const query =
      'SELECT name, documents, indexes, updated_at::text AS updated_at FROM nowtrades_collections WHERE name=$1';
    const snapshot = JSON.parse(JSON.stringify((await source.query(query, [name])).rows));
    assert.equal(snapshot.length, 1);
    // Identifier is generated in-process from a fixed prefix and hexadecimal UUID.
    await source.query(`CREATE DATABASE ${restoreName}`);
    created = true;
    await target.connect();
    await target.query(readFileSync(join(__dirname, 'schema.sql'), 'utf8'));
    assert.equal((await target.query(query, [name])).rowCount, 0);
    const [row] = snapshot;
    await target.query(
      'INSERT INTO nowtrades_collections (name,documents,indexes,updated_at) VALUES ($1,$2::jsonb,$3::jsonb,$4::timestamptz)',
      [row.name, JSON.stringify(row.documents), JSON.stringify(row.indexes), row.updated_at]
    );
    const recovered = (await target.query(query, [name])).rows;
    assert.deepEqual(recovered, snapshot);
    const records = BSON.EJSON.parse(JSON.stringify(recovered[0].documents));
    const restoredCustomer = records.find(d => d._kind === 'customer');
    const restoredProject = records.find(d => d._kind === 'project');
    const restoredQuote = records.find(d => d._kind === 'quote');
    assert.ok(restoredCustomer._id.equals(customerId));
    assert.ok(restoredProject.ownerId.equals(restoredCustomer._id));
    assert.ok(restoredQuote.ownerId.equals(restoredCustomer._id));
    assert.ok(restoredQuote.projectId.equals(restoredProject._id));
    assert.deepEqual(restoredProject.dueAt, dueAt);
    assert.equal(recovered[0].indexes.find(i => i.name === 'restore_owner_lookup').key.ownerId, 1);
  } finally {
    try {
      await target.end();
      if (created) {
        await source.query(`DROP DATABASE ${restoreName}`);
      }
    } finally {
      await source.end();
    }
  }
});

test('mutation helpers retain promise contracts and roll back grouped work on failure', async () => {
  const fixture = { _id: new ObjectId(), tags: ['first', 'obsolete'] };
  const inserted = collection.insertOne(fixture);
  assert.ok(inserted instanceof Promise);
  await inserted;
  const updated = await collection.findOneAndUpdate(
    { _id: fixture._id },
    { $pull: { tags: 'obsolete' }, $addToSet: { tags: { $each: ['second', 'first'] } } },
    { includeResultMetadata: true, returnDocument: 'after' }
  );
  assert.equal(updated.lastErrorObject.updatedExisting, true);
  assert.deepEqual(updated.value.tags, ['first', 'second']);
  await assert.rejects(
    collection.bulkWrite([
      { updateOne: { filter: { _id: fixture._id }, update: { $push: { tags: 'rollback' } } } },
      { unsupportedOperation: {} },
    ]),
    /Unsupported bulk operation/
  );
  assert.deepEqual((await collection.findOne({ _id: fixture._id })).tags, ['first', 'second']);
  await assert.rejects(collection.createIndex(null), { name: 'TypeError' });
  await assert.rejects(db.dropCollection(''), /Invalid collection name/);
  await assert.rejects(db.admin().command(), /Unsupported administrative command/);
  const cursorClosed = collection.find({}).close();
  assert.ok(cursorClosed instanceof Promise);
  await cursorClosed;
});

test('keeps new-document defaults separate from ordinary field modifiers', async () => {
  const fixture = { modifierTest: randomUUID() };
  await collection.updateOne(
    fixture,
    {
      $setOnInsert: { classification: 'default', createdOnly: true },
      $set: { classification: 'explicit', stats: { total: 4 }, labels: ['old', 'kept'] },
    },
    { upsert: true }
  );
  await collection.updateOne(fixture, {
    $setOnInsert: { createdOnly: false },
    $mul: { 'stats.total': 3 },
    $min: { 'stats.floor': 5 },
    $max: { 'stats.ceiling': 13 },
    $pull: { labels: 'old' },
    $rename: { classification: 'projectType' },
    $currentDate: { modifiedAt: true },
  });
  const current = await collection.findOne(fixture);
  assert.equal(current.createdOnly, true);
  assert.equal(current.projectType, 'explicit');
  assert.equal(Object.hasOwn(current, 'classification'), false);
  assert.deepEqual(current.stats, { total: 12, floor: 5, ceiling: 13 });
  assert.deepEqual(current.labels, ['kept']);
  assert.ok(current.modifiedAt instanceof Date);
  await assert.rejects(
    collection.updateOne(fixture, { $set: { '_id.value': 'fixture' } }),
    /Immutable _id/
  );
  assert.ok((await collection.findOne(fixture))._id.equals(current._id));
});

test('no-op mutations avoid row rewrites but still physically remove expired records', async () => {
  const { Client } = require('pg');
  const fixtureName = `adapter_noop_${randomUUID()}`;
  const fixture = db.collection(fixtureName);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await fixture.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    await fixture.insertOne({ key: 'retained', count: 1 });
    const current = async () =>
      (
        await client.query(
          'SELECT xmin::text, ctid::text, jsonb_array_length(documents) AS count FROM nowtrades_collections WHERE name=$1',
          [fixtureName]
        )
      ).rows[0];
    const before = await current();
    const unchanged = await fixture.updateOne({ key: 'retained' }, { $set: { count: 1 } });
    assert.equal(unchanged.matchedCount, 1);
    assert.equal(unchanged.modifiedCount, 0);
    assert.equal((await fixture.deleteOne({ key: 'missing' })).deletedCount, 0);
    assert.equal(
      (await fixture.insertIfAbsent({ key: 'retained' }, { key: 'retained' })).inserted,
      false
    );
    await fixture.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    assert.deepEqual(
      await current(),
      before,
      'unchanged mutations must not rewrite the collection'
    );
    await fixture.updateOne({ key: 'retained' }, { $inc: { count: 1 } });
    assert.notEqual((await current()).xmin, before.xmin);
    assert.equal((await fixture.findOne({ key: 'retained' })).count, 2);
    await fixture.insertOne({ key: 'expired', expires: new Date(0) });
    const withExpired = await current();
    assert.equal(withExpired.count, 2);
    assert.equal(await fixture.countDocuments({ key: 'expired' }), 0);
    await fixture.deleteOne({ key: 'missing' });
    const cleaned = await current();
    assert.notEqual(cleaned.xmin, withExpired.xmin, 'TTL cleanup requires a physical write');
    assert.equal(cleaned.count, 1);
    await fixture.deleteOne({ key: 'missing' });
    assert.deepEqual(await current(), cleaned);
  } finally {
    await fixture.drop();
    await client.end();
  }
});
