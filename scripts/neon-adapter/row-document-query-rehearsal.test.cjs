'use strict';

// Synthetic query/index/CAS proof only. Not an adapter and not runtime DDL.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { Client } = require('pg');

const DATABASE = 'nowtrades_row_query_rehearsal';
const USER = 'nt_row_query_rehearsal';
const SIZES = [100, 1000, 5000];
const SAMPLE_COUNT = 12;
const COLLECTION = 'typed-fixtures';
const TENANT = 'tenant-a';
const ACCOUNT = 'account-a';

function connection(env) {
  if (
    env.NODE_ENV !== 'test' ||
    env.NOWTRADES_ROW_QUERY_REHEARSAL !== 'true' ||
    env.DATABASE_URL ||
    env.MONGODB_URI ||
    env.MONGODB_LOCAL_URI ||
    Object.entries(env).some(([key, value]) => /^PG[A-Z_][A-Z0-9_]*$/iu.test(key) && value)
  ) {
    throw Error('Isolated row query rehearsal environment required');
  }
  let url = null;
  try {
    url = new URL(env.NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL);
  } catch {
    throw Error('Invalid local row query rehearsal URL');
  }
  const port = Number(url.port);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== `/${DATABASE}` ||
    url.username !== USER ||
    !Number.isInteger(port) ||
    port <= 1023 ||
    port === 5432 ||
    url.search ||
    url.hash ||
    decodeURIComponent(url.password).length < 24
  ) {
    throw Error('Only the dedicated high-port loopback query database is permitted');
  }
  return {
    host: '127.0.0.1',
    port,
    database: DATABASE,
    user: USER,
    password: decodeURIComponent(url.password),
    ssl: false,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
    application_name: 'nowtrades-row-query-rehearsal',
  };
}

const config = connection(process.env);
const schema = `query_proof_${randomUUID().replaceAll('-', '')}`;
let main = null;
let fixtureCreated = false;

async function assertDedicated(db, requireEmpty = false) {
  const {
    rows: [server],
  } = await db.query(`
    SELECT current_database() db, current_user usr, host(inet_server_addr()) host,
      inet_server_port() port, current_setting('server_version_num')::integer version
  `);
  assert.deepEqual(
    { db: server.db, usr: server.usr, host: server.host, port: server.port },
    { db: DATABASE, usr: USER, host: '127.0.0.1', port: config.port }
  );
  assert(server.version >= 160000 && server.version < 170000, 'PostgreSQL 16 required');
  if (requireEmpty) {
    const {
      rows: [existing],
    } = await db.query(`
      SELECT
        EXISTS (SELECT 1 FROM pg_namespace WHERE nspname !~ '^pg_'
          AND nspname NOT IN ('information_schema','public')) custom_schema,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public') public_relation,
        EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname='public') public_function,
        EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
          WHERE n.nspname='public') public_type,
        EXISTS (SELECT 1 FROM pg_largeobject_metadata) large_objects
    `);
    assert(
      Object.values(existing).every(v => v === false),
      'Refusing nonempty rehearsal database'
    );
  }
}

async function setFixtureSchema(db) {
  // Only a randomly generated local identifier, never supplied by a caller.
  await db.query(`SET search_path TO "${schema}"`);
  await db.query("SET TIME ZONE 'UTC'");
}

async function connectFixture() {
  const db = new Client(config);
  try {
    await db.connect();
    await assertDedicated(db);
    await setFixtureSchema(db);
    return db;
  } catch (error) {
    await db.end();
    throw error;
  }
}

const selectSql = `
  SELECT document::text AS document, revision::text AS revision
  FROM query_documents_v1
  WHERE collection_name=$1 AND tenant_id=$2 AND account_id=$3 AND document_id=$4::jsonb
`;
const writeSql = `
  UPDATE query_documents_v1
  SET document=jsonb_set(document, '{counter}', to_jsonb($6::integer), false),
      revision=revision+1
  WHERE collection_name=$1 AND tenant_id=$2 AND account_id=$3 AND document_id=$4::jsonb
    AND revision=$5::bigint AND document->'counter' IS DISTINCT FROM to_jsonb($6::integer)
  RETURNING document::text AS document, revision::text AS revision
`;

function scope(id, collection = COLLECTION, tenant = TENANT, account = ACCOUNT) {
  return [collection, tenant, account, JSON.stringify(id)];
}
async function lookup(db, keys) {
  return (await db.query(selectSql, keys)).rows[0] || null;
}
async function cas(db, keys, revision, counter) {
  return (await db.query(writeSql, [...keys, revision, counter])).rows[0] || null;
}

async function insertFixture(
  db,
  {
    collection = COLLECTION,
    tenant = TENANT,
    account = ACCOUNT,
    id,
    ordinal,
    value = {},
    expiresAt = null,
  }
) {
  const doc = { _id: id, tenantId: tenant, accountId: account, counter: 0, ...value };
  const {
    rows: [row],
  } = await db.query(
    `
    INSERT INTO query_documents_v1(collection_name,tenant_id,account_id,document_id,ordinal,document,expires_at)
    VALUES ($1,$2,$3,$4::jsonb,$5,$6::jsonb,$7::timestamptz)
    RETURNING document::text AS document, revision::text AS revision
  `,
    [...scope(id, collection, tenant, account), ordinal, JSON.stringify(doc), expiresAt]
  );
  return row;
}

const oid = { $oid: '0123456789abcdef01234567' };
const scalarHex = oid.$oid;
const typedFixtures = new Map();

test.before(async () => {
  main = new Client(config);
  await main.connect();
  await assertDedicated(main, true);
  await main.query(`CREATE SCHEMA "${schema}"`);
  fixtureCreated = true;
  await setFixtureSchema(main);
  await main.query(`
    CREATE TABLE query_documents_v1 (
      collection_name text NOT NULL,
      tenant_id text NOT NULL,
      account_id text NOT NULL,
      document_id jsonb NOT NULL,
      ordinal bigint NOT NULL CHECK (ordinal > 0),
      revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
      document jsonb NOT NULL CHECK (jsonb_typeof(document)='object'),
      expires_at timestamptz,
      PRIMARY KEY (collection_name, document_id),
      UNIQUE (collection_name, ordinal),
      CHECK (document ? '_id' AND document->'_id'=document_id),
      CHECK (document ? 'tenantId' AND jsonb_typeof(document->'tenantId')='string'
        AND document->>'tenantId'=tenant_id),
      CHECK (document ? 'accountId' AND jsonb_typeof(document->'accountId')='string'
        AND document->>'accountId'=account_id),
      CHECK (document ? 'counter' AND jsonb_typeof(document->'counter')='number')
    );
    CREATE INDEX query_scope_idx ON query_documents_v1(collection_name,tenant_id,account_id,document_id);
    CREATE INDEX query_expiry_idx ON query_documents_v1(collection_name,tenant_id,account_id,expires_at)
      WHERE expires_at IS NOT NULL;
  `);
  const fixtures = [
    { id: oid, value: { typed: { $numberLong: '9223372036854775807' }, note: 'object id' } },
    { id: scalarHex, value: { note: 'string id' } },
    { id: 42, value: { nested: [null, 1, { amount: { $numberDecimal: '12345.6789' } }] } },
    { id: '42', value: { note: 'string number' } },
    { id: false, value: { note: 'false' } },
    { id: 'false', value: { note: 'string false' } },
    { id: "id' OR true --", value: { label: 'literal parameter' } },
    { id: 'other-account', account: 'account-b', value: { note: 'private' } },
    { id: 'other-tenant', tenant: 'tenant-b', value: { note: 'private' } },
  ];
  for (const [i, fixture] of fixtures.entries()) {
    const row = await insertFixture(main, { ordinal: i + 1, ...fixture });
    typedFixtures.set(JSON.stringify(fixture.id), row);
  }
});

test.after(async () => {
  if (!main) {
    return;
  }
  try {
    if (fixtureCreated) {
      await main.query(`DROP SCHEMA "${schema}" CASCADE`);
    }
  } finally {
    await main.end();
  }
});

test('guard refuses production, nonloopback, private environment and wrong database', async () => {
  const good = {
    NODE_ENV: 'test',
    NOWTRADES_ROW_QUERY_REHEARSAL: 'true',
    NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL:
      'postgresql://nt_row_query_rehearsal:synthetic-long-placeholder-0123456@127.0.0.1:6543/nowtrades_row_query_rehearsal',
  };
  assert.equal(connection(good).host, '127.0.0.1');
  for (const bad of [
    { NODE_ENV: 'production' },
    { DATABASE_URL: 'present' },
    { PGHOST: '127.0.0.1' },
    { NOWTRADES_ROW_QUERY_REHEARSAL: 'false' },
    {
      NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL:
        good.NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL.replace('127.0.0.1', 'localhost'),
    },
    {
      NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL:
        good.NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL.replace(
          '/nowtrades_row_query_rehearsal',
          '/nowtrades'
        ),
    },
    {
      NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL:
        good.NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL.replace(':6543/', ':5432/'),
    },
    {
      NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL: `${good.NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL}?sslmode=disable`,
    },
  ]) {
    assert.throws(() => connection({ ...good, ...bad }), /Isolated|dedicated/);
  }
  await assert.rejects(assertDedicated(main, true), /nonempty/);
});

test('exact typed IDs and account/tenant scope use SQL parameters and return original JSONB', async () => {
  for (const id of [oid, scalarHex, 42, '42', false, 'false', "id' OR true --"]) {
    assert.deepEqual(await lookup(main, scope(id)), typedFixtures.get(JSON.stringify(id)));
  }
  assert.equal(await lookup(main, scope('other-account')), null);
  assert.equal(await lookup(main, scope('other-tenant')), null);
  assert.equal(await lookup(main, scope(oid, COLLECTION, "tenant-a' OR true --")), null);
  assert.equal(await cas(main, scope('other-account'), 0, 99), null);
  assert.equal(await cas(main, scope('other-tenant'), 0, 99), null);
  assert.deepEqual(
    await lookup(main, scope('other-account', COLLECTION, TENANT, 'account-b')),
    typedFixtures.get(JSON.stringify('other-account'))
  );
  assert.deepEqual(
    await lookup(main, scope('other-tenant', COLLECTION, 'tenant-b', ACCOUNT)),
    typedFixtures.get(JSON.stringify('other-tenant'))
  );
  // Global collection ID uniqueness is not weakened by the extra scope index.
  await assert.rejects(
    insertFixture(main, { id: oid, ordinal: 90, account: 'account-b' }),
    error => error.code === '23505'
  );
});

async function waitForRowLock(db) {
  const deadline = performance.now() + 2500;
  while (performance.now() < deadline) {
    const {
      rows: [activity],
    } = await main.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1', [
      db.processID,
    ]);
    if (activity?.wait_event_type === 'Lock') {
      return;
    }
    await delay(15);
  }
  assert.fail('Second writer did not wait on the row lock');
}

test('independent native clients prove same-ID CAS conflict and concurrent distinct-ID updates', async () => {
  const firstWriter = await connectFixture();
  let secondWriter = null;
  try {
    secondWriter = await connectFixture();
    const one = scope(oid);
    const two = scope(scalarHex);

    await firstWriter.query('BEGIN');
    await secondWriter.query('BEGIN');
    assert.equal((await cas(firstWriter, one, 0, 1)).revision, '1');
    const competing = cas(secondWriter, one, 0, 2);
    // Always observe the promise even if the lock assertion itself fails.
    competing.catch(() => undefined);
    await waitForRowLock(secondWriter);
    await firstWriter.query('COMMIT');
    assert.equal(await competing, null, 'Stale revision must not overwrite the committed row');
    await secondWriter.query('COMMIT');

    await firstWriter.query('BEGIN');
    await secondWriter.query('BEGIN');
    await secondWriter.query("SET LOCAL lock_timeout='1s'");
    assert.equal((await cas(firstWriter, one, 1, 3)).revision, '2');
    // The second writer must commit while the first is still open. A collection-level
    // lock would block it here and violate the bounded lock timeout.
    assert.equal((await cas(secondWriter, two, 0, 4)).revision, '1');
    await secondWriter.query('COMMIT');
    await firstWriter.query('COMMIT');
    const changed = await lookup(main, one);
    for (const [id, counter, revision] of [
      [oid, 3, '2'],
      [scalarHex, 4, '1'],
    ]) {
      const row = await lookup(main, scope(id));
      assert.equal(row.revision, revision);
      const original = typedFixtures.get(JSON.stringify(id));
      const expected = { ...JSON.parse(original.document), counter };
      const exact = (
        await main.query('SELECT $1::jsonb=$2::jsonb AS same', [
          row.document,
          JSON.stringify(expected),
        ])
      ).rows[0].same;
      assert.equal(exact, true, 'Only the counter may change; typed payload must survive');
    }
    // Compare every unaffected document, including the two different scope records.
    for (const [serialized, original] of typedFixtures) {
      const id = JSON.parse(serialized);
      if (serialized === JSON.stringify(oid) || serialized === JSON.stringify(scalarHex)) {
        continue;
      }
      const document = JSON.parse(original.document);
      assert.deepEqual(
        await lookup(main, scope(id, COLLECTION, document.tenantId, document.accountId)),
        original
      );
    }
    assert.equal(await cas(main, one, 2, 3), null, 'No-op should not rewrite or increment a row');
    assert.deepEqual(await lookup(main, one), changed);
  } finally {
    const connections = [firstWriter, secondWriter].filter(Boolean);
    await Promise.allSettled(connections.map(db => db.query('ROLLBACK')));
    await Promise.all(connections.map(db => db.end()));
  }
});

test('transaction rollback restores the row and explicit TTL deletion is scoped', async () => {
  const keys = scope(oid);
  const before = await lookup(main, keys);
  await main.query('BEGIN');
  try {
    assert.equal((await cas(main, keys, 2, 999)).revision, '3');
    await assert.rejects(
      insertFixture(main, { id: oid, ordinal: 91 }),
      error => error.code === '23505'
    );
  } finally {
    await main.query('ROLLBACK');
  }
  assert.deepEqual(await lookup(main, keys), before);

  const collection = 'ttl-fixtures';
  const cutoff = '2030-01-01T00:00:00Z';
  await insertFixture(main, {
    collection,
    id: 'expired',
    ordinal: 1,
    expiresAt: '2029-12-31T23:59:59Z',
  });
  await insertFixture(main, {
    collection,
    id: 'future',
    ordinal: 2,
    expiresAt: '2030-01-01T00:00:01Z',
  });
  await insertFixture(main, { collection, id: 'none', ordinal: 3 });
  await insertFixture(main, {
    collection,
    id: 'foreign-expired',
    ordinal: 4,
    account: 'account-b',
    expiresAt: '2029-12-31T00:00:00Z',
  });
  const { rows } = await main.query(
    `
    DELETE FROM query_documents_v1 WHERE collection_name=$1 AND tenant_id=$2 AND account_id=$3
      AND expires_at <= $4::timestamptz RETURNING document_id
  `,
    [collection, TENANT, ACCOUNT, cutoff]
  );
  assert.deepEqual(rows, [{ document_id: 'expired' }]);
  assert.equal(await lookup(main, scope('expired', collection)), null);
  assert(await lookup(main, scope('future', collection)));
  assert(await lookup(main, scope('none', collection)));
  assert(await lookup(main, scope('foreign-expired', collection, TENANT, 'account-b')));
});

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const median =
    (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
  return {
    p50: Number(median.toFixed(2)),
    p95: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2)),
  };
}
async function timed(action) {
  const start = performance.now();
  await action();
  return performance.now() - start;
}
async function explain(db, sql, params) {
  const report = (await db.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, params)).rows[0][
    'QUERY PLAN'
  ][0];
  const scans = [];
  function visit(node) {
    if (node['Index Name'] || node['Node Type'].includes('Scan')) {
      scans.push({
        type: node['Node Type'],
        index: node['Index Name'] || null,
        rows: node['Actual Rows'],
        hits: node['Shared Hit Blocks'],
        reads: node['Shared Read Blocks'],
      });
    }
    for (const child of node.Plans || []) {
      visit(child);
    }
  }
  visit(report.Plan);
  return { executionMs: report['Execution Time'], scans };
}

test('bounded 100/1000/5000 row indexed lookups and CAS diagnostic plans', async () => {
  const benchmarkClient = main;
  for (const size of SIZES) {
    const collection = `bench-${size}`;
    await main.query(
      `
      INSERT INTO query_documents_v1(collection_name,tenant_id,account_id,document_id,ordinal,document)
      SELECT $1,$2,'account-'||(n%50),to_jsonb('s'||n),n+1,
        jsonb_build_object('_id','s'||n,'tenantId',$2::text,'accountId','account-'||(n%50),
          'title','Synthetic project '||n,'description',repeat('x',180),'amount',100+n,'counter',0)
      FROM generate_series(0,$3::integer-1) n
    `,
      [collection, TENANT, size]
    );
    await main.query('ANALYZE query_documents_v1');
    const keys = scope(`s${size - 1}`, collection, TENANT, `account-${(size - 1) % 50}`);
    assert(await lookup(main, keys));
    const readPlan = await explain(main, selectSql, keys);
    let writePlan = null;
    await main.query('BEGIN');
    try {
      writePlan = await explain(main, writeSql, [...keys, 0, 1]);
    } finally {
      await main.query('ROLLBACK');
    }
    const acceptableIndexes = ['query_documents_v1_pkey', 'query_scope_idx'];
    if (size >= 1000) {
      assert(
        readPlan.scans.some(s => acceptableIndexes.includes(s.index)),
        'Large fixture read did not use ID/scope index'
      );
      assert(
        writePlan.scans.some(s => acceptableIndexes.includes(s.index)),
        'Large fixture write did not use ID/scope index'
      );
    }
    assert.equal((await lookup(main, keys)).revision, '0', 'EXPLAIN UPDATE rollback failed');
    const reads = [],
      writes = [],
      noops = [];
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const n = size - 1 - i;
      const id = scope(`s${n}`, collection, TENANT, `account-${n % 50}`);
      reads.push(
        await timed(async () => {
          assert(await lookup(benchmarkClient, id));
        })
      );
      writes.push(
        await timed(async () => {
          assert.equal((await cas(benchmarkClient, id, 0, 1)).revision, '1');
        })
      );
      noops.push(
        await timed(async () => {
          assert.equal(await cas(benchmarkClient, id, 1, 1), null);
        })
      );
    }
    const {
      rows: [count],
    } = await main.query(
      'SELECT count(*)::integer n FROM query_documents_v1 WHERE collection_name=$1',
      [collection]
    );
    assert.equal(count.n, size);
    console.log(
      JSON.stringify({
        diagnosticOnly: true,
        documents: size,
        samples: SAMPLE_COUNT,
        readMs: stats(reads),
        writeMs: stats(writes),
        noopMs: stats(noops),
        readPlan,
        writePlan,
      })
    );
    await main.query('DELETE FROM query_documents_v1 WHERE collection_name=$1', [collection]);
  }
});
