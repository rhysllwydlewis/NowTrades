# Row-per-document storage rehearsal (29 December 2026)

**Fixture proof only. No runtime migration, cutover, production connection, or
change to adapter semantics is authorised by this document.**

## Why investigate

The PostgreSQL adapter presently stores a collection's documents and index
metadata in one JSONB row. Filtering and update validation operate in memory;
even a single-document write serialises and replaces the collection. This
makes read/write cost and contention grow with collection size, and an index
definition in the adapter's metadata is not a PostgreSQL query index.

A local synthetic benchmark of the current staging adapter at commit
ca8b68ba (PostgreSQL 16.16, Node 22.23.1, one isolated client, 12 samples per
operation, shared cloud computer) yielded:

| Documents | JSONB bytes | Median read | Median write | Median no-op |
| --------: | ----------: | ----------: | -----------: | -----------: |
|       100 |      29,900 |     12.12ms |      29.71ms |      23.94ms |
|     1,000 |     300,700 |    152.65ms |     219.79ms |     178.65ms |
|     5,000 |   1,516,000 |    401.02ms |     481.90ms |     447.44ms |

At 5,000 documents, p95 read/write/no-op were 1,154/1,289/1,087ms respectively.
This is diagnostic evidence of the whole-collection cost, not a production
SLA, throughput projection, or a row-based performance result. The benchmark
used synthetic scoped ID lookups and simple updates, not full marketplace
journeys; shared compute and sample size limit the precision.

## Executable proof

The [row-document migration rehearsal test](../../scripts/neon-adapter/row-document-migration-rehearsal.test.cjs)
uses the existing source schema DDL in a randomly named fixture schema, a
versioned target schema, and synthetic data only. It does not import the
adapter, use application environment configuration, or discover existing
application rows.

The test requires a newly provisioned, disposable local PostgreSQL database
named **nowtrades_row_migration_rehearsal** and role **nt_row_rehearsal** on an
unused non-default high port, listening only on 127.0.0.1. Use a fresh random
password at least 24 characters long; configure the connection in the
environment, not the repository. Do not use an existing staging, application,
or production database. Unset DATABASE_URL, MONGODB_URI,
MONGODB_LOCAL_URI and all nonempty PG connection overrides before running
the test. It rejects all of these, requires a blank database and verifies the
actual connection target before creating fixture data.

With Node 22 and the locked dependencies installed, start the isolated
instance yourself, set NOWTRADES_ROW_REHEARSAL_DATABASE_URL to its loopback URL,
and run:

    NODE_ENV=test NOWTRADES_ROW_REHEARSAL=true node --test scripts/neon-adapter/row-document-migration-rehearsal.test.cjs

The test creates and cleans up only its own random schema. Stop the disposable
instance afterwards. It does not run as part of ordinary application startup
or connect using the usual application database URL.

The proof uses a bounded offline-style transaction, a source SHARE lock, and
SQL JSONB array expansion with ordinality. It stores a versioned collection
row (name, original indexes, updated timestamp, document count) and one JSONB
row for every original document with primary key (collection name, original
ordinal), preserving order and empty collections. The schema retains the
original document ID and EJSON tags inside the untouched JSONB value; it does
not decode or reconstruct typed data through JavaScript. It verifies exact SQL
JSONB equality, per-collection counts, contiguous ordinals, original
timestamps and SHA-256 hashes of PostgreSQL canonical document/index text
before committing the versioned manifest. The hashes supplement, rather than
replace, exact comparison. JSONB object-key order is already canonicalised by
the original store; array order is retained. Existing relaxed BSON encoding
losses cannot be recovered by this migration.

The test also injects a failed constraint during copying and a checksum
mismatch before committing; both must roll back all target tables and retain
the exact original fixture. A new session verifies the committed result and a
second attempt refuses to overwrite it. This proves bounded transactional
copy/verification and restart-safe refusal only, not the real adapter's
concurrent behavior or a complete commercial migration.

## Future implementation gates

1. Inventory each collection, expected BSON type usage, every query and
   aggregation operator, and every write/update shape; record tenant and
   account scope, deletion/TTL semantics, and unique/sparse/partial/multikey
   index requirements. Include large media separately. Enumerate existing
   index definitions and identify unsupported collation or equality semantics.
   Do not infer that a generic JSONB GIN index implements Mongo-style behavior.
2. Develop a separately versioned row adapter behind an explicit test-only
   choice, never switching production on merely because target tables exist.
   Use (collection_name, ordinal) for deterministic natural ordering and
   explicit typed ID equality. Design and benchmark scoped B-tree/expression
   indexes for actual ID/tenant/account/status queries; use GIN for validated
   JSONB containment shapes only. Preserve null vs missing, BSON date/number
   comparisons, sort/collation, unique and partial matching semantics, and
   accurate matched/modified/upsert results. Validate query plans against
   realistic workload with EXPLAIN (ANALYZE, BUFFERS).
3. Prove transaction equivalence using separate PostgreSQL client processes:
   cross-collection transactions and rollback, unique checks under conflicting
   concurrent writes, collection ordering and append atomics, idempotent
   retries, no-op writes, TTL expiry, paging/sort, schema changes, duplicate
   IDs and all existing transaction rollback paths. In particular rerun the
   customer workspace optimistic-lock, admin authority, billing/checkout and
   community privacy acceptance cases. The Exchange aggregate retains its own
   compare-and-swap and dedicated storage; do not fold it into a new model
   without independent transaction and isolation proof.
4. Rehearse a migration of representative synthetic data, including large
   media and historical shapes, using bounded batches/checkpoints rather than
   this test's whole snapshot. Measure total copy/verify duration, storage,
   WAL, locks, memory and p50/p95/p99 read/write/transaction latency at
   increasing document counts and sustained concurrent clients. Compare exact
   logical result checksums and per-collection/tenant counts against the old
   adapter. Set acceptance budgets based on representative user journeys and
   expected scale before release; repeat under realistic load. No untested
   throughput claims.
5. Establish an approved cutover and recovery runbook: point-in-time backup
   and actual restore rehearsal; immutable source snapshot or documented
   change capture and replay; validate manifest, transaction isolation, writes
   and no stale readers; define rollback conditions and reverse reconciliation
   for any writes accepted after cutover. Only proceed after independent
   review and explicit production approval. Retain the old schema until
   recovery and retention obligations are met. The current proof does not
   implement online dual-write, replay, cutover, or source deletion.
