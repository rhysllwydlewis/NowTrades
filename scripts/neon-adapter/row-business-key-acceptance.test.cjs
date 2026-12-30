'use strict';

// Fixture-only proof of PostgreSQL business-key uniqueness. No application
// adapter import, integration configuration or deployment mode is changed.
const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { Client } = require('pg');
const { BSON } = require('mongodb');
const { connection, verifyServer } = require('./rehearsal/row-store-slice.cjs');

const cfg = connection(process.env);
const schema = `slice_business_${randomUUID().replaceAll('-', '')}`;
const table = `"${schema}".records`;
const encode = document => BSON.EJSON.stringify(document, { relaxed: true });
const decode = row => ({
  document: BSON.EJSON.parse(row.document, { relaxed: true }),
  revision: Number(row.revision),
});
const clients = [];
let monitor = null;
let holdingClient = null;
let contendingClient = null;
let schemaCreated = false;

async function connect(empty = false) {
  const client = new Client(cfg);
  clients.push(client);
  await client.connect();
  await verifyServer(client, cfg, empty);
  return client;
}

test.before(async () => {
  monitor = await connect(true);
  await monitor.query(`
    CREATE SCHEMA "${schema}";
    CREATE TABLE ${table} (
      collection_name text NOT NULL, tenant_id text NOT NULL, account_id text NOT NULL,
      subject_id text NOT NULL, resource_id text NOT NULL, id_key text NOT NULL,
      revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
      document jsonb NOT NULL CHECK(jsonb_typeof(document)='object'),
      PRIMARY KEY(collection_name,id_key),
      UNIQUE(collection_name,tenant_id,account_id,subject_id,resource_id),
      CHECK(document ?& ARRAY['_id','tenantId','accountId','subjectId','resourceId']),
      CHECK(jsonb_typeof(document->'_id')='string' AND document->>'_id'=id_key),
      CHECK(jsonb_typeof(document->'tenantId')='string' AND document->>'tenantId'=tenant_id),
      CHECK(jsonb_typeof(document->'accountId')='string' AND document->>'accountId'=account_id),
      CHECK(jsonb_typeof(document->'subjectId')='string' AND document->>'subjectId'=subject_id),
      CHECK(jsonb_typeof(document->'resourceId')='string' AND document->>'resourceId'=resource_id)
    );`);
  schemaCreated = true;
  holdingClient = await connect();
  contendingClient = await connect();
  const isolation = await monitor.query('SHOW default_transaction_isolation');
  assert.equal(isolation.rows[0].default_transaction_isolation, 'read committed');
});

test.after(async () => {
  for (const client of clients.filter(client => client !== monitor)) {
    await client.query('ROLLBACK').catch(() => null);
    await client.end().catch(() => null);
  }
  if (monitor) {
    try {
      if (schemaCreated) {
        await monitor.query(`DROP SCHEMA "${schema}" CASCADE`);
      }
    } finally {
      await monitor.end();
    }
  }
});

function record(id, subjectId, resourceId = 'singleton', overrides = {}) {
  return {
    _id: id,
    tenantId: 'fixture-tenant',
    accountId: 'fixture-account',
    subjectId,
    resourceId,
    value: 'initial',
    createdAt: new Date('2030-01-01T00:00:00Z'),
    ...overrides,
  };
}
function key(collection, value) {
  return [collection, value.tenantId, value.accountId, value.subjectId, value.resourceId];
}
async function read(client, collection, value) {
  const result = await client.query(
    `
    SELECT document::text, revision::text FROM ${table}
    WHERE collection_name=$1 AND tenant_id=$2 AND account_id=$3 AND subject_id=$4 AND resource_id=$5`,
    key(collection, value)
  );
  return result.rows.length ? decode(result.rows[0]) : null;
}
async function conditionalInsert(client, collection, value) {
  const result = await client.query(
    `
    INSERT INTO ${table}(collection_name,tenant_id,account_id,subject_id,resource_id,id_key,document)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
      ON CONFLICT(collection_name,tenant_id,account_id,subject_id,resource_id) DO NOTHING
      RETURNING document::text, revision::text`,
    [...key(collection, value), value._id, encode(value)]
  );
  if (result.rows.length) {
    return { inserted: true, ...decode(result.rows[0]) };
  }
  // A separate statement is intentional: under READ COMMITTED a competing
  // committed row may not be visible in the original INSERT snapshot.
  const existing = await read(client, collection, value);
  if (!existing) {
    throw Error('Conditional insert requires reconciliation; no matching row after conflict');
  }
  return { inserted: false, ...existing };
}
async function compareAndSwap(client, collection, value, revision) {
  const result = await client.query(
    `
    UPDATE ${table} SET document=$1::jsonb,revision=revision+1
    WHERE collection_name=$2 AND tenant_id=$3 AND account_id=$4 AND subject_id=$5 AND resource_id=$6
      AND id_key=$7 AND revision=$8
    RETURNING document::text, revision::text`,
    [encode(value), ...key(collection, value), value._id, revision]
  );
  return result.rows.length ? decode(result.rows[0]) : null;
}
async function awaitBlocking(blocked, holder) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const { rows } = await monitor.query('SELECT pg_blocking_pids($1::integer) AS holders', [
      blocked.processID,
    ]);
    if (rows[0].holders.includes(holder.processID)) {
      return;
    }
    await sleep(20);
  }
  throw Error('Expected native transaction lock was not observed');
}
async function count(collection, value) {
  const result = await monitor.query(
    `SELECT count(*)::integer n FROM ${table}
    WHERE collection_name=$1 AND tenant_id=$2 AND account_id=$3 AND subject_id=$4 AND resource_id=$5`,
    key(collection, value)
  );
  return result.rows[0].n;
}

test('competing singleton initialisation waits for commit, then returns the original unchanged document', async () => {
  const collection = 'fixture_shortlist';
  const first = record('first-singleton-id', 'first-subject');
  const retry = record('retry-singleton-id', 'first-subject', 'singleton', {
    value: 'another proposal',
  });
  let competing = null;
  await holdingClient.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    assert.deepEqual(await conditionalInsert(holdingClient, collection, first), {
      inserted: true,
      document: first,
      revision: 0,
    });
    competing = conditionalInsert(contendingClient, collection, retry);
    competing.catch(() => null);
    await awaitBlocking(contendingClient, holdingClient);
    await holdingClient.query('COMMIT');
    assert.deepEqual(await competing, { inserted: false, document: first, revision: 0 });
  } finally {
    await holdingClient.query('ROLLBACK').catch(() => null);
    await competing?.catch(() => null);
  }
  assert.equal(await count(collection, first), 1);
  assert.deepEqual(await read(monitor, collection, first), { document: first, revision: 0 });
});

test('competing compound-key insert waits for rollback and persists only the second document', async () => {
  const collection = 'fixture_calendar';
  const first = record('rollback-first', 'subject-a', 'resource-a');
  const second = record('rollback-second', 'subject-a', 'resource-a', { value: 'retained' });
  let competing = null;
  await holdingClient.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    assert.equal((await conditionalInsert(holdingClient, collection, first)).inserted, true);
    competing = conditionalInsert(contendingClient, collection, second);
    competing.catch(() => null);
    await awaitBlocking(contendingClient, holdingClient);
    await holdingClient.query('ROLLBACK');
    assert.deepEqual(await competing, { inserted: true, document: second, revision: 0 });
  } finally {
    await holdingClient.query('ROLLBACK').catch(() => null);
    await competing?.catch(() => null);
  }
  assert.equal(await count(collection, second), 1);
  assert.deepEqual(await read(monitor, collection, second), { document: second, revision: 0 });
});

test('independent resource and scope keys remain separately writable while a transaction is open', async () => {
  const collection = 'fixture_calendar';
  const held = record('independent-held', 'subject-independent', 'resource-one');
  const resource = record('independent-resource', held.subjectId, 'resource-two');
  const tenant = record('independent-tenant', held.subjectId, held.resourceId, {
    tenantId: 'fixture-other-tenant',
  });
  const account = record('independent-account', held.subjectId, held.resourceId, {
    accountId: 'fixture-other-account',
  });
  await holdingClient.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    assert.equal((await conditionalInsert(holdingClient, collection, held)).inserted, true);
    // Both clients remain real separate sessions: these three inserts must
    // complete before committing the independently scoped held row.
    for (const value of [resource, tenant, account]) {
      assert.deepEqual(await conditionalInsert(contendingClient, collection, value), {
        inserted: true,
        document: value,
        revision: 0,
      });
      assert.deepEqual(await read(monitor, collection, value), { document: value, revision: 0 });
    }
    assert.equal(await read(monitor, collection, held), null);
    await holdingClient.query('COMMIT');
  } finally {
    await holdingClient.query('ROLLBACK').catch(() => null);
  }
  for (const value of [held, resource, tenant, account]) {
    assert.equal(await count(collection, value), 1);
    assert.deepEqual(await read(monitor, collection, value), { document: value, revision: 0 });
  }
});

test('native duplicate-ID error can be isolated with an explicit savepoint without losing earlier writes', async () => {
  const collection = 'fixture_calendar';
  const original = record('global-id-for-savepoint', 'savepoint-original', 'resource-a');
  const before = record('before-savepoint', 'savepoint-before', 'resource-b');
  const after = record('after-savepoint', 'savepoint-after', 'resource-c');
  const duplicate = record(original._id, 'savepoint-duplicate', 'resource-d');
  await conditionalInsert(monitor, collection, original);
  await holdingClient.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    await conditionalInsert(holdingClient, collection, before);
    await holdingClient.query('SAVEPOINT synthetic_operation');
    await assert.rejects(conditionalInsert(holdingClient, collection, duplicate), {
      code: '23505',
    });
    await holdingClient.query('ROLLBACK TO SAVEPOINT synthetic_operation');
    await holdingClient.query('RELEASE SAVEPOINT synthetic_operation');
    await conditionalInsert(holdingClient, collection, after);
    const committed = await holdingClient.query('COMMIT');
    assert.equal(committed.command, 'COMMIT');
  } finally {
    await holdingClient.query('ROLLBACK').catch(() => null);
  }
  assert.equal(await read(monitor, collection, duplicate), null);
  for (const value of [original, before, after]) {
    assert.deepEqual(await read(monitor, collection, value), { document: value, revision: 0 });
  }
});

test('concurrent revision comparison accepts one edit and denies a stale competing write', async () => {
  const collection = 'fixture_shortlist';
  const initial = record('revision-record', 'revision-subject');
  const first = { ...initial, value: 'first accepted' };
  const second = { ...initial, value: 'stale proposal' };
  await conditionalInsert(monitor, collection, initial);
  let competing = null;
  await holdingClient.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    assert.deepEqual(await compareAndSwap(holdingClient, collection, first, 0), {
      document: first,
      revision: 1,
    });
    competing = compareAndSwap(contendingClient, collection, second, 0);
    competing.catch(() => null);
    await awaitBlocking(contendingClient, holdingClient);
    await holdingClient.query('COMMIT');
    assert.equal(await competing, null);
  } finally {
    await holdingClient.query('ROLLBACK').catch(() => null);
    await competing?.catch(() => null);
  }
  assert.deepEqual(await read(monitor, collection, initial), { document: first, revision: 1 });
  assert.deepEqual(await conditionalInsert(contendingClient, collection, initial), {
    inserted: false,
    document: first,
    revision: 1,
  });
});
