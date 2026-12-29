'use strict';

// Fixture-only proof. Nothing here is imported by the web server or adapter.
// Never point this test at an existing application database.
const { createHash, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { Client } = require('pg');
const { BSON, ObjectId, Decimal128, Binary, Long, BSONRegExp } = require('mongodb');

const DATABASE = 'nowtrades_row_migration_rehearsal';
const USER = 'nt_row_rehearsal';
const VERSION = 1;
const MAX_COLLECTIONS = 12;
const MAX_DOCUMENTS = 5000;
const MAX_BYTES = 12 * 1024 * 1024;

function localConnection(env) {
  if (
    env.NODE_ENV !== 'test' ||
    env.NOWTRADES_ROW_REHEARSAL !== 'true' ||
    env.DATABASE_URL ||
    env.MONGODB_URI ||
    env.MONGODB_LOCAL_URI ||
    Object.entries(env).some(([key, value]) => /^PG[A-Z_][A-Z0-9_]*$/iu.test(key) && value)
  ) {
    throw Error('Row migration rehearsal requires an isolated test environment');
  }
  let url = null;
  try {
    url = new URL(env.NOWTRADES_ROW_REHEARSAL_DATABASE_URL);
  } catch {
    throw Error('Invalid rehearsal connection');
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
    throw Error('Only the dedicated high-port loopback rehearsal database is permitted');
  }
  // Use explicit connection properties rather than inheriting a connection URI
  // or libpq ambient configuration. No TLS downgrade is allowed outside this fixture.
  return {
    host: '127.0.0.1',
    port,
    database: DATABASE,
    user: USER,
    password: decodeURIComponent(url.password),
    ssl: false,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
    application_name: 'nowtrades-row-migration-rehearsal',
  };
}

const config = localConnection(process.env);
const schema = `rehearsal_${randomUUID().replaceAll('-', '')}`;
let client = null;
let sandboxCreated = false;

async function assertEmptyDedicatedDatabase(db) {
  const result = await db.query(
    "SELECT current_database() AS db, current_user AS usr, host(inet_server_addr()) AS host, inet_server_port() AS port, current_setting('server_version_num')::integer AS server_version"
  );
  const { server_version: version, ...identity } = result.rows[0];
  assert(version >= 160000 && version < 170000, 'PostgreSQL 16 is required for the rehearsal');
  assert.deepEqual(identity, {
    db: DATABASE,
    usr: USER,
    host: '127.0.0.1',
    port: config.port,
  });
  const existing = await db.query(`
    SELECT
      EXISTS (SELECT 1 FROM pg_namespace WHERE nspname !~ '^pg_'
        AND nspname NOT IN ('information_schema', 'public')) AS custom_schema,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public') AS public_relation,
      EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public') AS public_function,
      EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public') AS public_type,
      EXISTS (SELECT 1 FROM pg_largeobject_metadata) AS large_objects
  `);
  assert.deepEqual(
    existing.rows[0],
    {
      custom_schema: false,
      public_relation: false,
      public_function: false,
      public_type: false,
      large_objects: false,
    },
    'Refusing a non-empty rehearsal database'
  );
}

// Deliberately hash PostgreSQL canonical JSONB text, not JS object serialization.
// The exact SQL equality check below remains authoritative even if a digest matches.
const checksum = value => createHash('sha256').update(value).digest('hex');

async function snapshot(db, destination = false) {
  const query = destination
    ? `
      SELECT c.name, c.updated_at::text AS updated_at,
        count(d.ordinal)::integer AS doc_count,
        COALESCE(jsonb_agg(d.document ORDER BY d.ordinal)
          FILTER (WHERE d.ordinal IS NOT NULL), '[]'::jsonb)::text AS docs,
        c.indexes::text AS index_text, c.document_count AS manifest_count
      FROM row_collections_v1 c LEFT JOIN row_documents_v1 d ON d.collection_name = c.name
      GROUP BY c.name, c.indexes, c.updated_at, c.document_count ORDER BY c.name`
    : `
      SELECT name, updated_at::text AS updated_at,
        jsonb_array_length(documents)::integer AS doc_count, documents::text AS docs,
        indexes::text AS index_text, jsonb_array_length(documents)::integer AS manifest_count
      FROM nowtrades_collections ORDER BY name`;
  return (await db.query(query)).rows.map(row => ({
    name: row.name,
    updatedAt: row.updated_at,
    count: row.doc_count,
    manifestCount: row.manifest_count,
    docsHash: checksum(row.docs),
    indexesHash: checksum(row.index_text),
  }));
}

async function verifyExact(db, expected) {
  const actual = await snapshot(db, true);
  assert.deepEqual(actual, expected, 'Row migration manifest/checksum differs');
  const { rows } = await db.query(`
    WITH reconstructed AS (
      SELECT c.name, c.indexes, c.updated_at, c.document_count,
        COALESCE(jsonb_agg(d.document ORDER BY d.ordinal)
          FILTER (WHERE d.ordinal IS NOT NULL), '[]'::jsonb) AS documents
        FROM row_collections_v1 c LEFT JOIN row_documents_v1 d ON d.collection_name = c.name
        GROUP BY c.name, c.indexes, c.updated_at, c.document_count
    )
    SELECT EXISTS (
      SELECT 1 FROM nowtrades_collections s FULL JOIN reconstructed r USING (name)
      WHERE s.name IS NULL OR r.name IS NULL OR s.documents IS DISTINCT FROM r.documents
        OR s.indexes IS DISTINCT FROM r.indexes OR s.updated_at IS DISTINCT FROM r.updated_at
        OR jsonb_array_length(s.documents) IS DISTINCT FROM r.document_count
    ) OR EXISTS (
      SELECT 1 FROM row_collections_v1 c JOIN row_documents_v1 d ON d.collection_name = c.name
      GROUP BY c.name, c.document_count
      HAVING min(d.ordinal) <> 1 OR max(d.ordinal) <> c.document_count
        OR count(d.ordinal) <> c.document_count
    ) AS mismatch
  `);
  assert.equal(rows[0].mismatch, false, 'Exact JSONB or ordinal verification failed');
}

async function rehearse(db, inject = null) {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  try {
    await db.query("SET LOCAL lock_timeout = '2s'");
    // An offline, read-stable snapshot only; this is not an online backfill.
    await db.query('LOCK TABLE nowtrades_collections IN SHARE MODE');
    const bound = (
      await db.query(`
      SELECT count(*)::integer AS collections,
        COALESCE(sum(jsonb_array_length(documents)), 0)::integer AS documents,
        COALESCE(sum(octet_length(documents::text) + octet_length(indexes::text)), 0)::integer AS bytes
      FROM nowtrades_collections`)
    ).rows[0];
    assert(
      bound.collections <= MAX_COLLECTIONS &&
        bound.documents <= MAX_DOCUMENTS &&
        bound.bytes <= MAX_BYTES,
      'Synthetic rehearsal exceeds fixture limits'
    );
    const existing = (
      await db.query(`
      SELECT to_regclass('row_collections_v1') AS collections,
        to_regclass('row_documents_v1') AS documents,
        to_regclass('row_migration_manifest_v1') AS manifest`)
    ).rows[0];
    assert.deepEqual(
      existing,
      { collections: null, documents: null, manifest: null },
      'Destination already exists; refuse to overwrite'
    );

    const expected = await snapshot(db);
    await db.query(`
      CREATE TABLE row_collections_v1 (
        name text PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 128),
        indexes jsonb NOT NULL CHECK (jsonb_typeof(indexes) = 'array'),
        updated_at timestamptz NOT NULL,
        document_count integer NOT NULL CHECK (document_count >= 0)
      );
      CREATE TABLE row_documents_v1 (
        collection_name text NOT NULL REFERENCES row_collections_v1(name),
        ordinal bigint NOT NULL CHECK (ordinal > 0),
        document jsonb NOT NULL,
        PRIMARY KEY (collection_name, ordinal)
      );
      CREATE TABLE row_migration_manifest_v1 (
        version integer PRIMARY KEY CHECK (version = 1),
        collection_count integer NOT NULL,
        document_count integer NOT NULL,
        verified_manifest jsonb NOT NULL,
        verified_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO row_collections_v1 (name, indexes, updated_at, document_count)
      SELECT name, indexes, updated_at, jsonb_array_length(documents) FROM nowtrades_collections;
      INSERT INTO row_documents_v1 (collection_name, ordinal, document)
      SELECT s.name, entry.ordinal, entry.document
        FROM nowtrades_collections s
        CROSS JOIN LATERAL jsonb_array_elements(s.documents) WITH ORDINALITY AS entry(document, ordinal);
    `);
    if (inject === 'constraint') {
      await db.query("INSERT INTO row_documents_v1 VALUES ('fixtures_alpha', 0, '{}'::jsonb)");
    }
    if (inject === 'corruption') {
      await db.query(
        "UPDATE row_documents_v1 SET document = '{}'::jsonb WHERE collection_name='fixtures_alpha' AND ordinal=1"
      );
    }
    await verifyExact(db, expected);
    await db.query(
      'INSERT INTO row_migration_manifest_v1(version,collection_count,document_count,verified_manifest) VALUES ($1,$2,$3,$4::jsonb)',
      [VERSION, bound.collections, bound.documents, JSON.stringify(expected)]
    );
    await db.query('COMMIT');
    return expected;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

function fixtures() {
  const typed = {
    _id: new ObjectId('0123456789abcdef01234567'),
    due: new Date('2035-03-15T12:00:00Z'),
    amount: Decimal128.fromString('12345678901234567890.0123456789'),
    contents: new Binary(Buffer.from([0, 255, 42])),
    serial: Long.fromString('9223372036854775807'),
    pattern: new BSONRegExp('^foo$', 'i'),
    nested: {
      names: ['Cymraeg', '日本語'],
      absent: null,
      values: [false, 0, '', { odd: ['a', 'b'] }],
    },
  };
  // Test exact stored EJSON tags in both relaxed and canonical modes. The
  // migration does not decode or try to repair values previously lost by relaxed encoding.
  const canonical = JSON.parse(BSON.EJSON.stringify(typed, { relaxed: false }));
  const relaxed = JSON.parse(
    BSON.EJSON.stringify({ _id: typed._id, due: typed.due, title: 'relaxed' }, { relaxed: true })
  );
  const documents = [
    canonical,
    relaxed,
    {
      _id: 'third',
      nested: { values: [{ b: 2, a: 1 }, null, ['x', 'x']] },
    },
  ].concat(
    Array.from({ length: 128 }, (_, i) => ({ _id: `synthetic-${i}`, ordinal: i, cost: 3.25 }))
  );
  const indexes = [
    { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'expiry' },
    {
      key: { tenant: 1, email: 1 },
      unique: true,
      name: 'scope_email',
      sparse: true,
      partialFilterExpression: { active: true, state: { $in: ['pending', 'active'] } },
    },
    { key: { ordinal: -1 }, name: 'sequence' },
  ];
  return [
    { name: 'fixtures_alpha', documents, indexes, date: '2026-12-29T12:34:56.123456Z' },
    {
      name: 'fixtures_empty',
      documents: [],
      indexes: [{ key: { status: 1 }, name: 'status' }],
      date: '2026-12-29T12:00:00Z',
    },
    {
      name: 'fixtures_beta',
      documents: [
        { _id: 'new', value: null },
        { _id: 'old', value: [2, 1] },
      ],
      indexes: [],
      date: '2026-12-29T13:00:00Z',
    },
  ];
}

test.before(async () => {
  client = new Client(config);
  await client.connect();
  await assertEmptyDedicatedDatabase(client);
  // A random schema, containing only records constructed by this test.
  // Its identifier is generated locally, never interpolated from user input.
  await client.query(`CREATE SCHEMA "${schema}"`);
  sandboxCreated = true;
  await client.query(`SET search_path TO "${schema}"`);
  await client.query("SET TIME ZONE 'UTC'");
  await client.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  for (const fixture of fixtures()) {
    await client.query(
      'INSERT INTO nowtrades_collections(name,documents,indexes,updated_at) VALUES ($1,$2::jsonb,$3::jsonb,$4::timestamptz)',
      [
        fixture.name,
        JSON.stringify(fixture.documents),
        JSON.stringify(fixture.indexes),
        fixture.date,
      ]
    );
  }
});

test.after(async () => {
  if (!client) {
    return;
  }
  try {
    if (sandboxCreated) {
      // Only the generated fixture schema created above is ever removed.
      await client.query(`DROP SCHEMA "${schema}" CASCADE`);
    }
  } finally {
    await client.end();
  }
});

test('rejects configuration which could connect to an application database', () => {
  const good = {
    NODE_ENV: 'test',
    NOWTRADES_ROW_REHEARSAL: 'true',
    NOWTRADES_ROW_REHEARSAL_DATABASE_URL:
      'postgresql://nt_row_rehearsal:synthetic-placeholder-0123456789@127.0.0.1:6543/nowtrades_row_migration_rehearsal',
  };
  assert.equal(localConnection(good).host, '127.0.0.1');
  for (const bad of [
    { NODE_ENV: 'production' },
    { NOWTRADES_ROW_REHEARSAL: 'false' },
    { PGHOST: '127.0.0.1' },
    { PGOPTIONS: '-c search_path=public' },
    { DATABASE_URL: 'provided' },
    {
      NOWTRADES_ROW_REHEARSAL_DATABASE_URL: good.NOWTRADES_ROW_REHEARSAL_DATABASE_URL.replace(
        '127.0.0.1',
        'localhost'
      ),
    },
    {
      NOWTRADES_ROW_REHEARSAL_DATABASE_URL: good.NOWTRADES_ROW_REHEARSAL_DATABASE_URL.replace(
        '/nowtrades_row_migration_rehearsal',
        '/nowtrades'
      ),
    },
    {
      NOWTRADES_ROW_REHEARSAL_DATABASE_URL: good.NOWTRADES_ROW_REHEARSAL_DATABASE_URL.replace(
        ':6543/',
        ':5432/'
      ),
    },
    {
      NOWTRADES_ROW_REHEARSAL_DATABASE_URL: `${good.NOWTRADES_ROW_REHEARSAL_DATABASE_URL}?sslmode=disable`,
    },
  ]) {
    assert.throws(() => localConnection({ ...good, ...bad }), /isolated|dedicated/);
  }
});

test('refuses a nonempty database and an oversized fixture before creating destination tables', async () => {
  await assert.rejects(assertEmptyDedicatedDatabase(client), /non-empty/);
  const before = await snapshot(client);
  // Only a generated synthetic row in this test schema. Remove it after proving
  // that the migration rejects the bound without creating any destination tables.
  await client.query(`
    INSERT INTO nowtrades_collections(name,documents)
    SELECT 'fixtures_bound', jsonb_agg(jsonb_build_object('_id', n))
      FROM generate_series(1, ${MAX_DOCUMENTS}) n`);
  try {
    await assert.rejects(rehearse(client), /fixture limits/);
    const { rows } = await client.query("SELECT to_regclass('row_documents_v1') AS destination");
    assert.equal(rows[0].destination, null);
  } finally {
    await client.query("DELETE FROM nowtrades_collections WHERE name='fixtures_bound'");
  }
  assert.deepEqual(await snapshot(client), before);
});

test('copies ordered typed documents, collection metadata and empty collections; rolls back and retries safely', async () => {
  const original = await snapshot(client);
  assert.equal(original.length, 3);
  assert.equal(
    original.reduce((n, row) => n + row.count, 0),
    133
  );
  for (const [inject, error] of [
    ['constraint', /check constraint/],
    ['corruption', /manifest\/checksum/],
  ]) {
    await assert.rejects(rehearse(client, inject), error);
    assert.deepEqual(await snapshot(client), original);
    const tables = (
      await client.query(`
      SELECT to_regclass('row_collections_v1') AS c, to_regclass('row_documents_v1') AS d,
        to_regclass('row_migration_manifest_v1') AS m`)
    ).rows[0];
    assert.deepEqual(tables, { c: null, d: null, m: null }, 'Partial schema survived rollback');
  }
  assert.deepEqual(await rehearse(client), original);
  await verifyExact(client, original);
  assert.deepEqual(await snapshot(client), original);
  const manifest = (
    await client.query(
      'SELECT version, collection_count, document_count, verified_manifest FROM row_migration_manifest_v1'
    )
  ).rows[0];
  assert.deepEqual(manifest, {
    version: VERSION,
    collection_count: 3,
    document_count: 133,
    verified_manifest: original,
  });
  const tags = (
    await client.query(`
    SELECT jsonb_typeof(document->'serial'->'$numberLong') AS long_tag,
      document->'due'->'$date'->>'$numberLong' AS due_ms,
      document->'_id'->>'$oid' AS object_id,
      document->'amount'->>'$numberDecimal' AS decimal_tag
    FROM row_documents_v1 WHERE collection_name='fixtures_alpha' AND ordinal=1`)
  ).rows[0];
  assert.deepEqual(tags, {
    long_tag: 'string',
    due_ms: '2057572800000',
    object_id: '0123456789abcdef01234567',
    decimal_tag: '12345678901234567890.0123456789',
  });
  // A fresh session must see the committed manifest and rows. A lost response
  // must not cause a second migration to overwrite its already committed target.
  await client.end();
  client = new Client(config);
  await client.connect();
  await client.query(`SET search_path TO "${schema}"`);
  await client.query("SET TIME ZONE 'UTC'");
  await verifyExact(client, original);
  const recovered = (await client.query('SELECT verified_manifest FROM row_migration_manifest_v1'))
    .rows[0];
  assert.deepEqual(recovered.verified_manifest, original);
  await assert.rejects(rehearse(client), /Destination already exists/);
  await verifyExact(client, original);
});
