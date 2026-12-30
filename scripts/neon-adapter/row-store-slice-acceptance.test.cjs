'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { BSON, ObjectId } = require('mongodb');
const {
  connection,
  verifyServer,
  createFixtureRowDatabase,
} = require('./rehearsal/row-store-slice.cjs');

// Guard before importing the existing adapter, which requires DATABASE_URL.
const cfg = connection(process.env);
const suffix = randomUUID().replaceAll('-', '');
const schema = `slice_rows_${suffix}`;
const name = `slice_parity_${suffix}`;
const otherName = `slice_other_${suffix}`;
const scope = { tenantId: 'tenant-a', accountId: 'account-a' };
const foreign = { tenantId: 'tenant-a', accountId: 'foreign-account' };
const otherTenant = { tenantId: 'foreign-tenant', accountId: 'account-a' };
const legacyClone = doc =>
  BSON.EJSON.parse(BSON.EJSON.stringify(doc, { relaxed: true }), { relaxed: true });
const legacyFilter = filter => ({ $and: [scope, filter] });
const oid = new ObjectId('0123456789abcdef01234567');
let client = null;
let legacyAdapter = null;
let legacyDb = null;
let rowsDb = null;
let legacy = null;
let row = null;
let schemaCreated = false;

test.before(async () => {
  client = new Client(cfg);
  await client.connect();
  await verifyServer(client, cfg, true);
  // This exact URL has passed both pre-connect and actual server guards.
  // The legacy adapter's existing local acceptance guard also requires these.
  process.env.DATABASE_URL = process.env.NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL;
  process.env.CI = 'true';
  process.env.E2E_MODE = 'full';
  process.env.NOWTRADES_LOCAL_ACCEPTANCE = 'true';
  legacyAdapter = require('./index.js');
  legacyDb = await legacyAdapter.connect();
  legacy = legacyDb.collection(name);
  rowsDb = await createFixtureRowDatabase(client, schema);
  schemaCreated = true;
  row = rowsDb.collection(name, scope.tenantId, scope.accountId);
});

test.after(async () => {
  try {
    if (legacyDb) {
      await legacyDb.collection(name).drop();
      await legacyDb.collection(otherName).drop();
    }
  } finally {
    try {
      await legacyAdapter?.close();
    } finally {
      if (client) {
        try {
          if (schemaCreated) {
            await client.query(`DROP SCHEMA "${schema}" CASCADE`);
          }
        } finally {
          await client.end();
        }
      }
      delete process.env.DATABASE_URL;
    }
  }
});

function doc(id, fields = {}) {
  return { _id: id, ...scope, ...fields };
}
async function equalFind(filter = {}, opts = {}) {
  const expected = await legacy.find(legacyFilter(filter), opts).toArray();
  assert.deepEqual(await row.find(filter, opts).toArray(), expected);
  return expected;
}
async function equalUpdate(kind, filter, change, opts = {}) {
  const expected = await legacy[kind](legacyFilter(filter), legacyClone(change), opts);
  assert.deepEqual(await row[kind](filter, legacyClone(change), opts), expected);
  await equalFind();
  return expected;
}
async function equalDelete(kind, filter) {
  const expected = await legacy[kind](legacyFilter(filter));
  assert.deepEqual(await row[kind](filter), expected);
  await equalFind();
  return expected;
}

test('guard rejects other targets and scope is fixture-only', async () => {
  const good = {
    NODE_ENV: 'test',
    NOWTRADES_ROW_SLICE_REHEARSAL: 'true',
    NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL:
      'postgresql://nt_row_slice_rehearsal:synthetic-long-secret-123456@127.0.0.1:6543/nowtrades_e2e',
  };
  assert.equal(connection(good).host, '127.0.0.1');
  for (const bad of [
    { NODE_ENV: 'production' },
    { DATABASE_URL: 'production-config' },
    { PGHOST: 'elsewhere' },
    {
      NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL:
        good.NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL.replace('127.0.0.1', 'localhost'),
    },
    {
      NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL:
        good.NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL.replace('/nowtrades_e2e', '/nowtrades'),
    },
    {
      NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL:
        good.NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL.replace(':6543/', ':5432/'),
    },
  ]) {
    assert.throws(() => connection({ ...good, ...bad }), /Isolated|dedicated/);
  }
  assert.throws(() => rowsDb.collection('users', scope.tenantId, scope.accountId), {
    code: 'ROW_SLICE_UNSUPPORTED',
  });
  await assert.rejects(verifyServer(client, cfg, true), /nonempty/);
});

test('insert, natural order, typed normalized ID lookup, filter/sort/projection/pagination match legacy', async () => {
  const docs = [
    doc(oid, {
      label: 'object-id',
      status: 'open',
      priority: 2,
      due: new Date('2030-01-01T12:00:00Z'),
      details: { cost: 5 },
      counter: 0,
    }),
    doc(oid.toHexString(), { label: 'string-id', status: 'open', priority: 2, counter: 0 }),
    doc('alpha', {
      status: 'open',
      priority: 1,
      counter: 0,
      details: { cost: 10 },
      tags: ['x', 'y'],
    }),
    doc('beta', { status: 'closed', priority: 3, counter: 0 }),
    doc('gamma', { status: 'open', priority: 1, counter: 0, tags: ['y'] }),
  ];
  assert.deepEqual(
    await row.insertMany(legacyClone(docs)),
    await legacy.insertMany(legacyClone(docs))
  );
  const extra = doc('delta', { status: 'closed', priority: 4, counter: 0 });
  assert.deepEqual(
    await row.insertOne(legacyClone(extra)),
    await legacy.insertOne(legacyClone(extra))
  );
  // Foreign records exist physically in both stores; the scoped API cannot reveal them.
  for (const [i, s] of [foreign, otherTenant].entries()) {
    const value = { _id: `foreign-${i}`, ...s, status: 'open', priority: 0, counter: 0 };
    await legacy.insertOne(legacyClone(value));
    await rowsDb.collection(name, s.tenantId, s.accountId).insertOne(legacyClone(value));
  }
  assert.equal((await equalFind()).length, 6);
  // Legacy plain() treats ObjectId and the same hex string as equal. The
  // normalized lookup index must include both documents without changing type.
  const typed = await equalFind({ _id: oid });
  assert.equal(typed.length, 2);
  assert(typed[0]._id instanceof ObjectId);
  assert.equal(typeof typed[1]._id, 'string');
  await equalFind({ _id: { $eq: oid.toHexString() } });
  assert.deepEqual(
    await row.findOne({ _id: oid }),
    await legacy.findOne(legacyFilter({ _id: oid }))
  );
  for (const filter of [
    { status: { $in: ['open'] } },
    { status: { $ne: 'closed' } },
    { status: { $nin: ['closed'] } },
    { 'details.cost': { $gte: 5, $lt: 11 } },
    { 'details.cost': { $exists: true } },
    { $or: [{ priority: 1 }, { status: 'closed' }] },
    { $and: [{ priority: { $gt: 0 } }, { priority: { $lte: 2 } }] },
    { tags: 'y' },
    { missing: null },
  ]) {
    await equalFind(filter);
    assert.equal(
      await row.countDocuments(filter),
      await legacy.countDocuments(legacyFilter(filter))
    );
  }
  await equalFind({ _id: oid }, { projection: { _id: 1, due: 1, details: 1 } });
  const opts = {
    sort: { priority: 1 },
    skip: 1,
    limit: 3,
    projection: { _id: 1, status: 1, priority: 1 },
  };
  await equalFind({}, opts);
  assert.deepEqual(
    await row.find().sort({ priority: 1 }).skip(1).limit(3).project({ _id: 1 }).toArray(),
    await legacy
      .find(legacyFilter({}))
      .sort({ priority: 1 })
      .skip(1)
      .limit(3)
      .project({ _id: 1 })
      .toArray()
  );
  assert.equal(await row.findOne({ _id: 'foreign-0' }), null);
  assert.equal(await row.findOne({ _id: 'foreign-1' }), null);
});

test('generated ObjectIds round trip and global typed identity prevents cross-scope duplicates', async () => {
  const legacyOther = legacyDb.collection(otherName);
  const rowOther = rowsDb.collection(otherName, scope.tenantId, scope.accountId);
  const oldInput = { ...scope, label: 'generated', due: new Date('2030-01-01T00:00:00Z') };
  const newInput = legacyClone(oldInput);
  const oldResult = await legacyOther.insertOne(oldInput);
  const newResult = await rowOther.insertOne(newInput);
  assert(oldResult.insertedId instanceof ObjectId);
  assert(newResult.insertedId instanceof ObjectId);
  assert(oldInput._id.equals(oldResult.insertedId));
  assert(newInput._id.equals(newResult.insertedId));
  const oldRead = await legacyOther.findOne(legacyFilter({ _id: oldResult.insertedId }));
  const newRead = await rowOther.findOne({ _id: newResult.insertedId });
  assert.deepEqual({ ...oldRead, _id: null }, { ...newRead, _id: null });
  assert.deepEqual(
    await legacyOther.deleteOne(legacyFilter({ _id: oldResult.insertedId })),
    await rowOther.deleteOne({ _id: newResult.insertedId })
  );
  await assert.rejects(legacy.insertOne({ _id: oid, ...foreign }), { code: 11000 });
  await assert.rejects(
    rowsDb
      .collection(name, foreign.tenantId, foreign.accountId)
      .insertOne({ _id: oid, ...foreign }),
    { code: 11000 }
  );
  await equalFind();
});

test('modifiers, no-op counts and ordered delete behavior match legacy', async () => {
  await equalUpdate(
    'updateOne',
    { _id: oid },
    { $set: { 'details.cost': 6, changed: new Date('2031-01-01T00:00:00Z') }, $inc: { counter: 1 } }
  );
  await equalUpdate(
    'updateMany',
    { status: 'open' },
    { $inc: { counter: 2 }, $set: { reviewed: true } }
  );
  const noop = await equalUpdate('updateOne', { _id: 'alpha' }, { $set: { reviewed: true } });
  assert.equal(noop.matchedCount, 1);
  assert.equal(noop.modifiedCount, 0);
  await equalUpdate('updateOne', { _id: 'alpha' }, { $unset: { 'details.cost': 1 } });
  await equalUpdate('updateOne', { _id: 'alpha' }, { $unset: { 'missing.deep.field': 1 } });
  await equalUpdate('updateOne', { _id: 'alpha' }, { $inc: { 'newNested.count': 2 } });
  await equalUpdate(
    'updateOne',
    { status: 'closed' },
    { $set: { chosen: true } },
    { sort: { priority: -1 } }
  );
  assert.equal((await row.findOne({ _id: 'delta' })).chosen, true);
  const noMatch = await equalUpdate(
    'updateOne',
    { _id: 'foreign-0' },
    { $set: { reviewed: false } }
  );
  assert.equal(noMatch.matchedCount, 0);
  // Existing adapter deleteOne scans from the end; parity test documents that
  // behavior instead of changing selection semantics silently.
  await equalDelete('deleteOne', { status: 'closed' });
  assert.equal(await row.findOne({ _id: 'delta' }), null);
  await equalDelete('deleteMany', { status: 'closed' });
  assert.equal(await row.findOne({ _id: 'beta' }), null);
  assert.equal((await legacy.findOne({ _id: 'foreign-0' })).counter, 0);
  assert.equal((await legacy.findOne({ _id: 'foreign-1' })).counter, 0);
});

test('transactions, cross-collection rollback, duplicate keys and exact scoped reads match legacy', async () => {
  const legacyOther = legacyDb.collection(otherName);
  const rowOther = rowsDb.collection(otherName, scope.tenantId, scope.accountId);
  const session = legacyDb.client.startSession();
  try {
    await session.withTransaction(
      async () => {
        await legacy.insertOne(doc('tx-ok', { counter: 0 }));
        await legacy.updateOne(legacyFilter({ _id: 'tx-ok' }), { $inc: { counter: 3 } });
        await legacyOther.insertOne(doc('other-ok', { counter: 1 }));
      },
      { lockCollections: [name, otherName] }
    );
    await rowsDb.transaction(async () => {
      await row.insertOne(doc('tx-ok', { counter: 0 }));
      await row.updateOne({ _id: 'tx-ok' }, { $inc: { counter: 3 } });
      await rowOther.insertOne(doc('other-ok', { counter: 1 }));
    });
    await equalFind();
    assert.deepEqual(
      await rowOther.find().toArray(),
      await legacyOther.find(legacyFilter({})).toArray()
    );
    const before = await row.find().toArray();
    const otherBefore = await rowOther.find().toArray();
    await assert.rejects(
      session.withTransaction(
        async () => {
          await legacy.updateOne(legacyFilter({ _id: 'tx-ok' }), { $inc: { counter: 99 } });
          await legacyOther.insertOne(doc('rollback-other'));
          throw Error('fixture rollback');
        },
        { lockCollections: [name, otherName] }
      ),
      /fixture rollback/
    );
    await assert.rejects(
      rowsDb.transaction(async () => {
        await row.updateOne({ _id: 'tx-ok' }, { $inc: { counter: 99 } });
        await rowOther.insertOne(doc('rollback-other'));
        throw Error('fixture rollback');
      }),
      /fixture rollback/
    );
    assert.deepEqual(await row.find().toArray(), before);
    assert.deepEqual(await rowOther.find().toArray(), otherBefore);
    await equalFind();
    assert.deepEqual(
      await rowOther.find().toArray(),
      await legacyOther.find(legacyFilter({})).toArray()
    );
    for (const insert of [values => legacy.insertMany(values), values => row.insertMany(values)]) {
      await assert.rejects(insert([doc('rolled-back-insert'), doc('tx-ok')]), { code: 11000 });
    }
    assert.equal(await row.findOne({ _id: 'rolled-back-insert' }), null);
    await equalFind();

    // Preflight failures caught by an outer callback must not leave partial rows.
    await rowsDb.transaction(async () => {
      await assert.rejects(
        row.insertMany([doc('invalid-batch-first'), { _id: 'wrong-scope', ...foreign }]),
        { code: 'ROW_SLICE_UNSUPPORTED' }
      );
      assert.equal(await row.findOne({ _id: 'invalid-batch-first' }), null);
    });
    assert.equal(await row.findOne({ _id: 'invalid-batch-first' }), null);
    const updateCases = [
      doc('batch-update-first', { counter: 1, batch: true }),
      doc('batch-update-invalid', { counter: 'not-a-number', batch: true }),
    ];
    await row.insertMany(updateCases);
    await rowsDb.transaction(async () => {
      await assert.rejects(row.updateMany({ batch: true }, { $inc: { counter: 1 } }), {
        code: 'ROW_SLICE_UNSUPPORTED',
      });
      assert.equal((await row.findOne({ _id: 'batch-update-first' })).counter, 1);
    });
    await row.deleteMany({ batch: true });
    await equalFind();

    // Native SQL constraint failure caught inside a fixture callback must not
    // acknowledge an implicit rollback. This is a safety check, not parity
    // with the legacy adapter's pre-write in-memory duplicate validation.
    await assert.rejects(
      rowsDb.transaction(async () => {
        await row.insertOne(doc('rolled-back-caught-error'));
        try {
          await row.insertOne(doc('tx-ok'));
        } catch (error) {
          assert.equal(error.code, '23505');
        }
      }),
      { code: 'TRANSACTION_ROLLED_BACK' }
    );
    assert.equal(await row.findOne({ _id: 'rolled-back-caught-error' }), null);
    await equalFind();
  } finally {
    await session.endSession();
  }
});

test('single-connection fixture rejects overlapping calls and expired transaction callbacks', async () => {
  let finish = null;
  let started = null;
  const ready = new Promise(resolve => {
    started = resolve;
  });
  const gate = new Promise(resolve => {
    finish = resolve;
  });
  const ongoing = rowsDb.transaction(async () => {
    started();
    await gate;
  });
  await ready;
  try {
    await assert.rejects(row.findOne({ _id: 'tx-ok' }), /parallel operations/);
  } finally {
    finish();
    await ongoing;
  }

  let release = null;
  let late = null;
  await rowsDb.transaction(() => {
    const deferred = new Promise(resolve => {
      release = resolve;
    });
    late = deferred.then(() => row.insertOne(doc('late-transaction-callback')));
  });
  release();
  await assert.rejects(late, /expired transaction context/);
  assert.equal(await row.findOne({ _id: 'late-transaction-callback' }), null);
  await equalFind();
});

test('explicit ID upserts reproduce messenger sequence and award-lock caller shapes', async () => {
  const id = new ObjectId('1234567890abcdef12345678');
  // The harness adds scope outside the application-shaped filter. Legacy
  // initial(filter) uses only top-level equality, not $and subexpressions.
  const update = async (method, filter, change, opts) => {
    const expected = await legacy[method]({ ...scope, ...filter }, legacyClone(change), opts);
    const actual = await row[method](filter, legacyClone(change), opts);
    assert.deepEqual(actual, expected);
    await equalFind();
    return actual;
  };
  for (const seq of [1, 2, 3]) {
    const result = await update(
      'findOneAndUpdate',
      { _id: id },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after' }
    );
    assert.equal(result.seq, seq);
    assert.deepEqual(result._id, id);
  }
  const now = new Date('2030-01-01T00:00:00Z');
  const expires = new Date('2030-01-01T00:01:00Z');
  const lock = {
    _id: 'partner-lock-upsert',
    $or: [{ expiresAt: { $lte: now } }, { owner: 'owner-a' }],
  };
  const change = {
    $set: { owner: 'owner-a', expiresAt: expires, acquiredAt: now },
    $setOnInsert: { createdAt: now },
  };
  for (const attempt of [1, 2]) {
    const result = await update('findOneAndUpdate', lock, change, {
      upsert: true,
      returnDocument: 'after',
      includeResultMetadata: true,
    });
    assert.equal(result.lastErrorObject.updatedExisting, attempt === 2);
    assert.deepEqual(result.value.createdAt, now);
  }
  const competing = { ...lock, $or: [{ expiresAt: { $lte: now } }, { owner: 'owner-b' }] };
  const contention = { $set: { owner: 'owner-b', expiresAt: expires } };
  await assert.rejects(
    legacy.findOneAndUpdate({ ...scope, ...competing }, contention, {
      upsert: true,
      returnDocument: 'after',
    }),
    { code: 11000 }
  );
  await assert.rejects(
    row.findOneAndUpdate(competing, contention, { upsert: true, returnDocument: 'after' }),
    { code: 11000 }
  );
  await equalFind();
  assert.equal((await row.findOne({ _id: lock._id })).owner, 'owner-a');
  const later = new Date('2030-01-01T00:02:00Z');
  const expired = { ...lock, $or: [{ expiresAt: { $lte: later } }, { owner: 'owner-b' }] };
  const result = await update(
    'findOneAndUpdate',
    expired,
    { $set: { owner: 'owner-b', acquiredAt: later }, $setOnInsert: { createdAt: later } },
    { upsert: true, returnDocument: 'after' }
  );
  assert.equal(result.owner, 'owner-b');
  assert.deepEqual(result.createdAt, now);
  assert.deepEqual(
    await update(
      'updateOne',
      { _id: 'new-upsert' },
      { $setOnInsert: { label: 'inserted' }, $set: { label: 'explicit' } },
      { upsert: true }
    ),
    {
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
      upsertedId: 'new-upsert',
      upsertedCount: 1,
    }
  );
  assert.equal((await row.findOne({ _id: 'new-upsert' })).label, 'explicit');
  const before = await update(
    'findOneAndUpdate',
    { _id: 'new-upsert' },
    { $set: { label: 'updated' }, $setOnInsert: { insertedOnly: true } },
    { projection: { _id: 0, label: 1 } }
  );
  assert.deepEqual(before, { label: 'explicit' });
  assert.equal(Object.hasOwn(await row.findOne({ _id: 'new-upsert' }), 'insertedOnly'), false);
  await assert.rejects(
    row.updateOne(
      { _id: 'cross-scope' },
      { $setOnInsert: { tenantId: 'foreign' } },
      { upsert: true }
    ),
    { code: 'ROW_SLICE_UNSUPPORTED' }
  );
  await assert.rejects(
    row.updateOne(
      { supplierId: 's1', date: '2030-01-01' },
      { $inc: { views: 1 } },
      { upsert: true }
    ),
    { code: 'ROW_SLICE_UNSUPPORTED' }
  );
  const crossTenant = rowsDb.collection(name, otherTenant.tenantId, otherTenant.accountId);
  await assert.rejects(crossTenant.updateOne({ _id: id }, { $inc: { seq: 1 } }, { upsert: true }), {
    code: 11000,
  });
  assert.equal(await crossTenant.findOne({ _id: id }), null);
  const rolledBack = { _id: 'rolled-back-upsert' };
  await assert.rejects(
    rowsDb.transaction(async () => {
      await row.updateOne(rolledBack, { $inc: { count: 1 } }, { upsert: true });
      throw Error('abort upsert');
    }),
    /abort upsert/
  );
  assert.equal(await row.findOne(rolledBack), null);
  await assert.rejects(row.updateOne(null, { $inc: { count: 1 } }, { upsert: true }), {
    code: 'ROW_SLICE_UNSUPPORTED',
  });
  await equalFind();
});

test('same-participant messaging filters deny cross-element and cross-scope authority', async () => {
  const sender = 'test-messenger-sender';
  const other = 'test-messenger-other';
  const common = { kind: 'conversation-proof', status: 'active', counter: 0 };
  const pending = [
    doc('msg-visible', {
      ...common,
      participants: [
        { userId: sender, unreadCount: 2, isPinned: true },
        { userId: other, unreadCount: 0 },
      ],
    }),
    doc('msg-deleted-sender', {
      ...common,
      participants: [
        { userId: sender, isDeleted: true, unreadCount: 0 },
        { userId: other, isDeleted: false, unreadCount: 3, isPinned: true },
      ],
    }),
    doc('msg-archived-sender', {
      ...common,
      participants: [
        { userId: sender, isArchived: true, unreadCount: 4 },
        { userId: other, isArchived: false },
      ],
    }),
    doc('msg-other-unread', {
      ...common,
      participants: [
        { userId: sender, unreadCount: 0 },
        { userId: other, unreadCount: 9, isPinned: true },
      ],
    }),
    doc('msg-deleted-other', {
      ...common,
      participants: [
        { userId: sender, unreadCount: 4, isPinned: true },
        { userId: other, isDeleted: true },
      ],
    }),
    doc('msg-not-participant', {
      ...common,
      participants: [{ userId: other, unreadCount: 5, isPinned: true }],
    }),
    doc('msg-missing-participants', { ...common }),
    doc('msg-null-participants', { ...common, participants: null }),
    doc('msg-empty-participants', { ...common, participants: [] }),
  ];
  const outside = { ...pending[0], _id: 'msg-foreign-scope', ...foreign };
  await legacy.insertMany(legacyClone([...pending, outside]));
  await row.insertMany(legacyClone(pending));
  await rowsDb
    .collection(name, foreign.tenantId, foreign.accountId)
    .insertOne(legacyClone(outside));
  const base = { kind: common.kind, status: 'active', 'participants.userId': sender };
  const visible = { userId: sender, isDeleted: { $ne: true }, isArchived: { $ne: true } };
  const unreadPinned = {
    ...base,
    $and: [
      {
        participants: {
          $elemMatch: { userId: sender, isDeleted: { $ne: true }, unreadCount: { $gt: 0 } },
        },
      },
      {
        participants: { $elemMatch: { userId: sender, isDeleted: { $ne: true }, isPinned: true } },
      },
      { participants: { $elemMatch: visible } },
    ],
  };
  assert.deepEqual(
    (await equalFind(unreadPinned, { sort: { _id: 1 }, projection: { _id: 1 } })).map(v => v._id),
    ['msg-deleted-other', 'msg-visible']
  );
  const reusable = {
    ...base,
    $and: [{ participants: { $elemMatch: visible } }],
    $nor: [{ participants: { $elemMatch: { userId: { $in: [sender, other] }, isDeleted: true } } }],
  };
  assert.deepEqual(
    (await equalFind(reusable, { sort: { _id: 1 }, projection: { _id: 1 } })).map(v => v._id),
    ['msg-other-unread', 'msg-visible']
  );
  // sendMessage: the typed ID predicate must match a non-deleted sender in
  // the same object, never another participant's visible/unread state.
  const sendable = id => ({
    _id: id,
    participants: { $elemMatch: { userId: sender, isDeleted: { $ne: true } } },
  });
  for (const [id, allowed] of [
    ['msg-visible', true],
    ['msg-deleted-sender', false],
    ['msg-not-participant', false],
    ['msg-missing-participants', false],
    ['msg-null-participants', false],
    ['msg-empty-participants', false],
    ['msg-foreign-scope', false],
  ]) {
    const filter = sendable(id);
    assert.equal(Boolean(await row.findOne(filter)), allowed, id);
    assert.deepEqual(await row.findOne(filter), await legacy.findOne(legacyFilter(filter)));
  }
  const typedId = new ObjectId('abcdef1234567890abcdef12');
  const typedConversation = doc(typedId, { participants: [{ userId: sender, isDeleted: false }] });
  await legacy.insertOne(legacyClone(typedConversation));
  await row.insertOne(legacyClone(typedConversation));
  assert.deepEqual(
    await row.findOne(sendable(typedId)),
    await legacy.findOne(legacyFilter(sendable(typedId)))
  );
  assert.deepEqual((await row.findOne(sendable(typedId.toHexString())))._id, typedId);
  const updated = await equalUpdate('updateMany', unreadPinned, { $inc: { counter: 1 } });
  assert.equal(updated.matchedCount, 2);
  assert.equal((await row.findOne({ _id: 'msg-deleted-sender' })).counter, 0);
  assert.deepEqual(
    await rowsDb
      .collection(name, foreign.tenantId, foreign.accountId)
      .findOne({ _id: outside._id }),
    outside
  );
  await assert.rejects(
    rowsDb.transaction(async () => {
      const result = await row.updateOne(sendable('msg-visible'), { $inc: { counter: 10 } });
      assert.equal(result.matchedCount, 1);
      throw Error('abort scoped message mutation');
    }),
    /abort scoped message mutation/
  );
  assert.equal((await row.findOne({ _id: 'msg-visible' })).counter, 1);
  await equalFind();
});

test('bounded conditional insert preserves initial documents, scoped idempotency and rollback', async () => {
  const initial = doc('conditional-record', {
    seq: 0,
    data: { entries: [] },
    createdAt: new Date('2030-01-01T00:00:00Z'),
  });
  const compareConditional = async (filter, document) => {
    const expected = await legacy.insertIfAbsent({ ...scope, ...filter }, legacyClone(document));
    const actual = await row.insertIfAbsent(filter, legacyClone(document));
    assert.deepEqual(actual, expected);
    await equalFind();
    return actual;
  };
  const first = await compareConditional({ _id: initial._id }, initial);
  assert.deepEqual(first, { inserted: true, document: initial });
  const originalRevision = (
    await client.query(
      `SELECT revision::text FROM "${schema}".documents WHERE collection_name=$1 AND id_key=$2::jsonb`,
      [name, JSON.stringify(initial._id)]
    )
  ).rows[0].revision;
  const repeat = await compareConditional(
    { _id: initial._id },
    { ...initial, data: { entries: ['another payload'] } }
  );
  assert.deepEqual(repeat, { inserted: false, document: initial });
  const repeatedRevision = (
    await client.query(
      `SELECT revision::text FROM "${schema}".documents WHERE collection_name=$1 AND id_key=$2::jsonb`,
      [name, JSON.stringify(initial._id)]
    )
  ).rows[0].revision;
  assert.equal(repeatedRevision, originalRevision);
  const cas = await equalUpdate(
    'updateOne',
    { _id: initial._id, seq: 0 },
    { $set: { data: { entries: ['accepted'] } }, $inc: { seq: 1 } }
  );
  assert.equal(cas.matchedCount, 1);
  assert.equal((await compareConditional({ _id: initial._id }, initial)).document.seq, 1);
  assert.equal(
    (await equalUpdate('updateOne', { _id: initial._id, seq: 0 }, { $inc: { seq: 1 } }))
      .matchedCount,
    0
  );
  const compound = { subjectId: 'fixture-subject', resourceId: 'fixture-resource' };
  const saved = doc('conditional-compound', {
    ...compound,
    createdAt: new Date('2030-01-02T00:00:00Z'),
  });
  assert.equal((await compareConditional(compound, saved)).inserted, true);
  const duplicate = await compareConditional(
    compound,
    doc('ignored-retry-id', { ...compound, createdAt: new Date('2030-02-01T00:00:00Z') })
  );
  assert.equal(duplicate.inserted, false);
  assert.deepEqual(duplicate.document, saved);
  assert.equal(await row.findOne({ _id: 'ignored-retry-id' }), null);
  const anotherScope = rowsDb.collection(name, foreign.tenantId, foreign.accountId);
  const independent = { _id: 'foreign-conditional', ...foreign, ...compound };
  await legacy.insertOne(legacyClone(independent));
  assert.equal(
    (await anotherScope.insertIfAbsent(compound, legacyClone(independent))).inserted,
    true
  );
  assert.deepEqual(await anotherScope.findOne(compound), independent);
  assert.deepEqual(await row.findOne(compound), saved);
  await assert.rejects(
    anotherScope.insertIfAbsent({ _id: initial._id }, { ...initial, ...foreign }),
    { code: 11000 }
  );
  assert.equal(await anotherScope.findOne({ _id: initial._id }), null);
  const rolledBack = doc('conditional-rollback', { requestKey: 'rollback-key' });
  await assert.rejects(
    rowsDb.transaction(async () => {
      assert.equal(
        (await row.insertIfAbsent({ requestKey: rolledBack.requestKey }, rolledBack)).inserted,
        true
      );
      throw Error('abort conditional insert');
    }),
    /abort conditional insert/
  );
  assert.equal(await row.findOne({ requestKey: rolledBack.requestKey }), null);
  const generated = { ...scope, requestKey: 'generated-conditional' };
  const legacyGenerated = await legacy.insertIfAbsent(
    { ...scope, requestKey: generated.requestKey },
    legacyClone(generated)
  );
  const rowGenerated = await row.insertIfAbsent(
    { requestKey: generated.requestKey },
    legacyClone(generated)
  );
  assert.equal(legacyGenerated.inserted, true);
  assert.equal(rowGenerated.inserted, true);
  assert.ok(
    legacyGenerated.document._id instanceof ObjectId &&
      rowGenerated.document._id instanceof ObjectId
  );
  assert.deepEqual(
    await row.insertIfAbsent({ requestKey: generated.requestKey }, legacyClone(generated)),
    { inserted: false, document: rowGenerated.document }
  );
  await legacy.deleteOne({ _id: legacyGenerated.document._id });
  await row.deleteOne({ _id: rowGenerated.document._id });
  await assert.rejects(
    row.insertIfAbsent(
      { requestKey: 'wrong-key' },
      doc('wrong-key', { requestKey: 'another-key' })
    ),
    { code: 'ROW_SLICE_UNSUPPORTED' }
  );
  await assert.rejects(row.insertIfAbsent({}, doc('empty-filter')), {
    code: 'ROW_SLICE_UNSUPPORTED',
  });
  await assert.rejects(
    row.insertIfAbsent({ requestKey: { $ne: 'a' } }, doc('range-filter', { requestKey: 'b' })),
    { code: 'ROW_SLICE_UNSUPPORTED' }
  );
  await equalFind();
});

test('unsupported semantics fail explicitly before modification', async () => {
  const scopedRow = row;
  const before = await scopedRow.find().toArray();
  for (const filter of [
    { status: { $regex: 'open' } },
    { tags: { $elemMatch: { $eq: 'x' } } },
    { participants: { $elemMatch: {} } },
    { 'nested.participants': { $elemMatch: { userId: 'test' } } },
    { participants: { $elemMatch: { userId: { $regex: 'test' } } } },
    { participants: { $elemMatch: { userId: 'test' }, $exists: true } },
    { $nor: [] },
    { $expr: { $eq: [1, 1] } },
    { _id: { $text: 'test' } },
    { '__proto__.polluted': 1 },
  ]) {
    assert.throws(() => scopedRow.find(filter), { code: 'ROW_SLICE_UNSUPPORTED' });
  }
  for (const [change, opts] of [
    [{ $push: { tags: 'new' } }, {}],
    [{ $set: { status: 'yes' } }, { upsert: true }],
    [[{ $set: { status: 'yes' } }], {}],
    [{ $set: { 'tags.$': 1 } }, {}],
    [{ $set: { tenantId: 'foreign-tenant' } }, {}],
    [{ $set: { _id: 'new-id' } }, {}],
    [{ $set: { status: 'yes' } }, { arrayFilters: [] }],
  ]) {
    await assert.rejects(row.updateOne({}, change, opts), { code: 'ROW_SLICE_UNSUPPORTED' });
  }
  assert.throws(() => row.aggregate([]), { code: 'ROW_SLICE_UNSUPPORTED' });
  assert.throws(() => row.createIndex({ priority: 1 }), { code: 'ROW_SLICE_UNSUPPORTED' });
  assert.throws(() => row.bulkWrite([]), { code: 'ROW_SLICE_UNSUPPORTED' });
  assert.throws(() => row.find({}, { hint: 'index' }), { code: 'ROW_SLICE_UNSUPPORTED' });
  assert.throws(() => row.find().hint('index'), { code: 'ROW_SLICE_UNSUPPORTED' });
  assert.throws(() => row.find().project({ counter: { $add: [1, 1] } }), {
    code: 'ROW_SLICE_UNSUPPORTED',
  });
  await assert.rejects(row.insertOne({ _id: 'wrong-scope', ...foreign }), {
    code: 'ROW_SLICE_UNSUPPORTED',
  });
  assert.deepEqual(await row.find().toArray(), before);
  await equalFind();
  const generic = doc('malformed-fixture-array', { fixtureItems: [1], counter: 0 });
  await row.insertOne(generic);
  const genericFilter = {
    _id: generic._id,
    $nor: [{ fixtureItems: { $elemMatch: { flag: true } } }],
  };
  await assert.rejects(row.findOne(genericFilter), { code: 'ROW_SLICE_UNSUPPORTED' });
  await rowsDb.transaction(async () => {
    await assert.rejects(row.updateOne(genericFilter, { $inc: { counter: 1 } }), {
      code: 'ROW_SLICE_UNSUPPORTED',
    });
  });
  assert.equal((await row.findOne({ _id: generic._id })).counter, 0);
  await row.deleteOne({ _id: generic._id });
  await equalFind();
});
