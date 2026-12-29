# Indexed row-query and revision rehearsal (29 December 2026)

This is a separate synthetic proof, not a production adapter, online
migration, or evidence of commercial throughput. The current whole-collection
adapter remains unchanged. The [migration rehearsal](row-document-migration-rehearsal.md)
addresses preservation of the original JSONB snapshot; this document
addresses a proposed narrow indexed query/write shape.

## What was verified

The [query rehearsal test](../../scripts/neon-adapter/row-document-query-rehearsal.test.cjs)
uses a separate empty, disposable PostgreSQL 16 database called
**nowtrades_row_query_rehearsal**, role **nt_row_query_rehearsal**, bound only to
127.0.0.1 on a high, non-default port. Give the role a random password of at
least 24 characters and set NOWTRADES_ROW_QUERY_REHEARSAL_DATABASE_URL to the
dedicated loopback URL. Do not use normal application database credentials or
variables. Unset DATABASE_URL, MONGODB_URI, MONGODB_LOCAL_URI and nonempty PG
overrides. Run with the locked dependencies and Node 22:

    NODE_ENV=test NOWTRADES_ROW_QUERY_REHEARSAL=true node --test scripts/neon-adapter/row-document-query-rehearsal.test.cjs

It verifies the actual database, user, host, port, PostgreSQL version and
empty database boundary before creating a random fixture schema. Cleanup
affects only that schema; stop the disposable instance after use. It cannot
be selected by the production application.

The five acceptance cases verify:

- Strict isolation and rejection of nonempty databases, unsafe environment
  and URL settings.
- Scoped exact ID lookups with PostgreSQL JSONB equality and bound parameters,
  including a BSON ObjectId EJSON object versus its string form, number/string
  and boolean/string distinctions, literal SQL-looking input, and denial across
  accounts and tenants. Global ID uniqueness within the collection remains
  enforced even across scope boundaries. Exact stored JSONB is returned as
  PostgreSQL canonical JSON text.
- Two independent database clients compete on the same row with the same
  expected revision. The test observes a real lock wait, lets one commit,
  then proves that the stale operation changes nothing. Two distinct rows
  can be updated and committed independently in the same collection while
  the other transaction is still open. Both changed documents and revisions,
  plus every untouched document, are compared to their expected values. A
  same-value no-op does not rewrite or increment the row.
- A transaction which updated a synthetic row and then violated uniqueness
  fully rolls back. A separate explicit TTL fixture deletes only expired rows
  matching the scoped predicate, retaining future, no-expiry and foreign-scope
  rows. This illustrates an indexable expiry field; it is not a TTL scheduler
  or proof of parity for every Mongo-style index.
- Actual PostgreSQL EXPLAIN (ANALYZE, BUFFERS) executes read and CAS update
  statements on 100, 1,000 and 5,000 document fixtures. The explained update
  is rolled back and verified. Larger fixtures must use a scope or ID index
  without disabling sequential scans; the test subsequently exercises
  twelve read, successful CAS and no-op operations per size.

This is deliberately a bounded **proposed** typed-ID contract. The legacy
adapter converts ObjectIds to strings for some matching operations; other
BSON values may already be normalised by relaxed EJSON or JSONB numeric
equality. Preserving exact stored values does not settle those semantic
choices, and an indexed exact typed lookup must not silently replace a wider
legacy match. No-op, stale revision and foreign-scope outcomes are all null
in this narrow fixture. A future authorised API must distinguish successful
no-op from version conflict without revealing another tenant's record.

## Diagnostic timings (not comparable production SLAs)

Three local isolated warm runs used PostgreSQL 16.16 and Node 22.23.1 on shared
compute. All three runs selected query_scope_idx with an index scan for both
read and write at each tested size, one matching row, and two or three shared
buffer hits with no physical block reads. No plan was forced. Each latency
pair below is p50/p95 in milliseconds; the p95 is effectively the maximum
of only twelve samples. Prior whole-collection figures are from a separate
synthetic diagnostic on staging commit ca8b68ba, not the same run.

| Documents | Second row read | Second row CAS | Second row no-op | Prior collection median read/write/no-op |
| --------: | --------------: | -------------: | ---------------: | ---------------------------------------: |
|       100 |       0.56/2.34 |      1.20/5.10 |        0.73/2.21 |                        12.12/29.71/23.94 |
|     1,000 |       1.16/3.55 |      0.88/3.66 |        1.19/3.56 |                     152.65/219.79/178.65 |
|     5,000 |       0.94/2.31 |      0.97/4.64 |        0.82/4.67 |                     401.02/481.90/447.44 |

The earlier row test on the same fixture shape returned p50/p95 read/write/no-op:
100 rows 1.84/5.25, 4.43/7.53, 3.42/7.42; 1,000 rows 2.40/4.81,
3.64/7.31, 2.10/6.29; 5,000 rows 2.63/6.00, 1.79/6.14, 2.55/7.53.
A third run immediately after lint-only changes, during heavier shared load, returned p50/p95 read/write/no-op: 100 rows 13.73/37.68, 21.05/44.10, 13.40/39.27; 1,000 rows 9.46/31.91, 17.19/46.58, 9.29/27.16; 5,000 rows 7.13/37.58, 13.42/90.46, 13.09/86.26. The indexed plans still matched one row. That run-to-run variation reinforces the limitations. The prior
whole-collection p95 read/write/no-op at 5,000 documents was
1,154/1,289/1,087ms. The narrow row fixture does much less than the real
adapter: it is not a full behavioral equivalent. Do not calculate guaranteed
speedups, capacity, or cost savings from these experiments.

## Incremental interface and rollout gates

1. Build a reusable **test-only** row-store implementation supporting a
   deliberately enumerated subset of the actual adapter API. Compare returned
   documents, match/modified counts, ordering and rollback against the
   existing adapter at the same logical workload. Reject unimplemented
   queries with explicit errors. Never turn an unsupported operator into a
   full scan that could silently return another account's records.
2. Add parameterized indexed equality fast paths only for query shapes whose
   typed, missing/null, literal and scope semantics have been independently
   shown equivalent. Derive scope from authenticated authority, not caller
   filter fields. For richer queries, preserve existing in-memory matching
   semantics within a correctly scoped collection until individual operator
   support is proven. Test mixed types and projections, sorting/paging and
   natural array order. Add specialised range and aggregation support only
   with an explicit operator contract.
3. Expand row-level writes with version/conflict handling, multi-document
   transactions, global unique ID, compound unique and partial/sparse
   semantics, upserts and ordering. Test real concurrent processes,
   lock ordering, phantom races and rollback for business critical flows;
   keep legacy behavior unchanged meanwhile. Specify a separate media
   path and explicit TTL metadata mapping and bounded deletion worker.
4. Use representative synthetic tenant sizes, skewed access, cold and warm
   cache, media sizes and realistic concurrency, not only the warm ID query
   benchmark. Track p50/p95/p99 end-to-end request latency, row scans, index
   selectivity, lock waits, DB CPU/IO, WAL, error/conflict rate and rollback
   duration. Agree release budgets and capacity requirements before the
   load test; validate exact return values and scope isolation under load.
5. Follow the separate migration preservation/rollback gates. Implement and
   independently verify dual-write or change capture, copy verification,
   cutover, recovery and reverse reconciliation only when justified by an
   approved rollout. No automatic runtime activation, and no production
   changes or schema migration from these test results.
