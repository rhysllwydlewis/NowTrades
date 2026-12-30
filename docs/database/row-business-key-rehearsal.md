# Scoped native business-key rehearsal (test fixture only)

This proof neither selects a new adapter nor runs application code. It uses
the same explicit loopback guard as the row-store fixture, a new randomly
named schema in an otherwise blank disposable PostgreSQL 16 database, and
three independent connections. All identifiers and documents are synthetic.

Representative singleton and compound identity shapes are documented in the
[row-store interface slice](row-store-interface-slice.md). This rehearsal
stores explicit collection, tenant, account, subject and resource key columns
with a scoped native unique constraint and a separate per-collection exact
string ID primary key. Documents have matching scope/key fields and an
integer revision. This is a candidate storage pattern, not an actual schema
for any production collection. It does not cover other BSON ID types or infer
authority from arbitrary document fields.

The [native test](../../scripts/neon-adapter/row-business-key-acceptance.test.cjs)
uses `INSERT ... ON CONFLICT ... DO NOTHING RETURNING` for a synthetic
conditional insert. The follow-up read is a separate READ COMMITTED statement
so a concurrently committed matching row can become visible; if the row no
longer exists the operation fails explicitly rather than silently recreating
it. The proof deliberately observes native blocking via `pg_blocking_pids`
before committing or rolling back the holding transaction. It verifies that a
same-key contender returns the original exact document after commit, or
inserts its own document after rollback; independent key/scoped writes
complete before the other transaction commits; a duplicate exact ID can be
isolated by explicit savepoint and outer transaction writes preserved; and
revision comparison permits one competing edit while rejecting stale writes.

Run only against a newly initialized localhost PG16 fixture using the
[existing guard requirements](row-store-interface-slice.md#executable-differential-test):

    NODE_ENV=test NOWTRADES_ROW_SLICE_REHEARSAL=true node --test scripts/neon-adapter/row-business-key-acceptance.test.cjs

The five scenarios passed on disposable PostgreSQL 16.16. No throughput,
multi-process app adapter, actual index migration, deployment readiness or
live user data claim is implied. Before activation, map each existing business
key and partial/sparse/compound/multikey/index semantic, handle duplicates
explicitly with validated ownership, preserve existing types and order, prove
concurrent delete/update and transaction retries/deadlocks, validate isolated
pool/session lifecycle and savepoint behavior, and rehearse checksum/rollback.
