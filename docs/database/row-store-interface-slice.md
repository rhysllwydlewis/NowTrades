# Scoped row-store interface slice (29 December 2026)

**Test fixture only.** The current PostgreSQL compatibility adapter is
unchanged. Nothing imports this module from the server, chooses it in a
deployment, or migrates stored records.

## Current adapter surface and application usage

The existing adapter in [index.js](../../scripts/neon-adapter/index.js) exposes:

| Area                  | Current adapter surface                                                                                                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reads and cursor      | find, findOne, countDocuments, estimatedDocumentCount, distinct, aggregate, sort, skip, limit, project, next, hasNext, forEach, async iteration                                                                              |
| Writes                | insertOne, insertMany, insertIfAbsent, replaceAll, updateOne, updateMany, replaceOne, findOneAndUpdate, findOneAndReplace, findOneAndDelete, deleteOne, deleteMany, bulkWrite                                                |
| Query semantics       | Mingo Query over recursively normalised BSON ObjectIds; aggregation with cross-collection lookup/union/facet/graphLookup; typed projection; natural order and in-memory sort/paging                                          |
| Updates               | ordinary field modifiers, set-on-insert/upsert, replacement, aggregation pipeline updates, positional/array filters; $set, $unset, $inc, $mul, $min, $max, $currentDate, $rename, $push, $addToSet, $pull, $pullAll and $pop |
| Schema and operations | create/list/drop indexes and collections, compound/sparse/partial uniqueness, TTL expiry/sweep, stats, ping, transaction/session helpers and optional collection locks                                                       |

A textual inventory of operator mentions in routes and services at staging
commit f4b30d1 found $set (368), $in (61), $ne (51), $gte (32), $unset (30),
$or (29), $elemMatch (21), $gt (16), $exists (15), $inc (14), $regex (13),
as well as $type, $options, $lte, $match, $and and additional update and
aggregation operators. These are textual occurrences rather than dynamic
coverage or a complete list of required query shapes. In particular, the
first slice does not support every common expression used by the app.

## Implemented subset and deliberate constraints

The module [row-store-slice.cjs](../../scripts/neon-adapter/rehearsal/row-store-slice.cjs)
requires an explicit synthetic collection name and a fixed tenant/account
scope at construction. These are not inferred from untrusted filters. Every
SQL read, mutation and deletion includes these boundaries. A collection
may contain independently scoped fixtures while global collection ID
uniqueness is enforced against exact EJSON ID values.

It stores each document as its own JSONB value with an ordinal and revision.
String and ObjectId IDs are supported. The current adapter's normalisation
makes an ObjectId and its equal hexadecimal string match the same filter,
even though the two stored ID types are distinct. The row index therefore
uses the **normalised lookup string** together with collection, tenant and
account, then applies the same scoped Mingo predicate. Both matching typed
records retain their stored types and natural ordering. Direct scalar ID
equality and an explicit scalar $eq can use this index. Other validated
bounded predicates read only the constructor-bound scope, never the whole
database or another account, and use Mingo for compatibility rather than
pretending general SQL JSONB equality is equivalent.

This first reusable slice includes find/findOne/countDocuments; natural
ordering; simple sort/skip/limit and inclusion/exclusion projections;
insertOne/insertMany and generated ObjectIds; $set/$unset/$inc ordinary
object-path updateOne/updateMany; deleteOne/deleteMany; cross-collection
transactions on one fixture connection. The modifier implementation
executes one Mingo field operation at a time in the existing adapter's
order, since Mingo does not accept a multi-operator update in one call.
Documents are encoded as the legacy relaxed BSON EJSON and decoded on
return, keeping dates and ObjectIds. The tests compare actual returned
values and result fields against the untouched adapter, not a mock. The
older adapter's deleteOne scans backward, so the fixture explicitly
preserves that last-matching-document behavior; reconsider it only in a
separately reviewed compatibility decision.

Supported filters are ordinary field conditions using $eq, $ne, $in,
$nin, $gt, $gte, $lt, $lte, $exists and $and/$or. Unsupported operators,
replacement/general upsert/positional or pipeline updates, aggregate, index
operations, unsupported cursor operations, unusual paths or unrecognised
options fail explicitly. Bounds are 500 records per scope/read and 50
documents per insertMany. Other BSON ID types, non-object parent updates,
complex projections, additional value types, concurrent clients using this
module, streaming cursors, full unique-index semantics and automatic TTL
remain outside this slice. The earlier native query rehearsal separately
proves independent row-level clients, not this interface's concurrency.

Multi-document inserts prevalidate the entire batch and capacity, and
updates compute every replacement before the first row write. Caught
JavaScript validation errors cannot commit a partially executed operation.
A callback transaction is committed only on an actual COMMIT result.
The database's native unique constraint may abort a transaction on a
duplicate, unlike a legacy pre-write in-memory duplicate check caught by
a caller. The fixture explicitly refuses to acknowledge a silent rollback;
caught-error parity requires a later design for savepoints/error handling.
One fixture connection rejects parallel or expired transaction contexts
rather than let work accidentally enter a different transaction.

## Follow-on: exact-ID upsert and returned document slice

This bounded fixture extension supports explicit scalar `_id` equality
(string or ObjectId, also `$eq`) upsert with optional logical lease
predicates, `updateOne`/`updateMany` and `findOneAndUpdate` with
before/after, projection and optional result metadata. It applies
`$setOnInsert` only to newly created records with the current
adapter's `$set` precedence. The constructor scope is fixed and
immutable; new rows inherit it, never a user-supplied scope. Other
filter-generated insert values and compound-key upserts are refused.

The differential tests follow the actual query/update shapes (with
synthetic fixed scope added by the harness) of
[`messenger-v4.service.js` `_nextSeq`](../../services/messenger-v4.service.js)
(ObjectId, `$inc`, after-return) and
[`partnerRewardAwardLockService.js` `acquire`](../../services/partnerRewardAwardLockService.js)
(explicit ID plus expiry/owner `$or`, `$set` and `$setOnInsert`,
active lease duplicate 11000, expired lease reacquisition). They compare
typed returned documents, metadata, immutable creation dates,
transaction rollback and rejected cross-scope duplicate IDs. These
are sequential differential tests, not actual service integration or
proof of atomic allocation from concurrent row clients. The existing
legacy adapter's initial filter does not derive equality from `$and`,
so the comparator adds fixture scope at top level rather than nesting it.

The real [`analyticsService.js`](../../services/analyticsService.js)
uses `(supplierId,date)` compound-key upserts and `$push` with
`$each/$slice`; that remains explicitly unsupported, as do arbitrary
upsert seeds, application session objects and savepoint parity. The
actual service is not redirected to this module. Independent client
pooling, exact uniqueness for all real lease/counter keys, concurrency
and rollback under caught SQL errors remain mandatory before deployment.

## Follow-on: correlated messaging predicates and remaining real call sites

Textual inventory on staging base 27c894b (plus the preceding fixture-only
upsert patch), across `routes/`, `services/` and `db-unified.js`, counted
469 findOne, 458 find, 368 updateOne, 241 createIndex, 116 insertOne,
59 deleteOne, 23 deleteMany, 13 aggregate, 10 countDocuments, five
updateMany and four findOneAndUpdate call occurrences. In routes and
services, operators include $set (369), $in (63), $ne (51), $gte (32),
$unset (30), $or (29), $elemMatch (21), $gt (16), $exists (15), $inc (14),
$regex (13), $type (12), $lte (11), $and (8), $push (7) and $nor (3).
These textual counts include non-adapter abstractions/comment mentions,
not execution frequency, and exclude many scripts and test fixtures.

| Workflow                   | Actual source/query shape                                                                                                                                                                                                                                                                                                                     | Compatibility gate                                                                                                                                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account                    | [middleware/auth.js](../../middleware/auth.js) finds users by custom `id` (not `_id`); checks current account and restrictions. [db-unified.js](../../db-unified.js) creates unique `id` and `email`, sparse `googleSub`.                                                                                                                     | Existing scoped predicates can compare fields; no native secondary schema/index uniqueness or actual auth service coverage.                                                                               |
| Public/service marketplace | [routes/marketplace.js](../../routes/marketplace.js) reads approved active listings with price ranges, category, limit/sort and listing `id`; PostgreSQL currently uses compatibility read-and-filter paths rather than Mongo-only optimized branch.                                                                                          | Basic predicate/sort proof only; public directory cross-account authorization and database-native indexed range/text queries remain necessary.                                                            |
| Messaging                  | [messenger-v4.service.js](../../services/messenger-v4.service.js) `sendMessage` checks `_id` and same participant's `userId/isDeleted`. [messenger-v4-lifecycle-patch.js](../../services/messenger-v4-lifecycle-patch.js) adds unread/pinned/archived/deleted element premises and `$nor` exclusion of any hard-deleted participant in reuse. | New bounded object-array `$elemMatch` and `$nor` proof below. Positional updates, array filters, shared multi-participant authority, aggregate/regex and real service concurrency remain unproved.        |
| Exchange                   | [services/exchange/store.js](../../services/exchange/store.js) reads aggregate `_id`, `insertIfAbsent`, then compares `seq` with `$set`/`$inc` retry.                                                                                                                                                                                         | Existing typed ID and CAS predicate shapes covered in fixture; Bounded conditional insert proved below; actual aggregate storage transition and multi-client correctness still require independent proof. |
| Index/TTL                  | [db-unified.js](../../db-unified.js) 154 textual createIndex calls including unique/sparse/partial and TTL.                                                                                                                                                                                                                                   | Exact native metadata, `$type` partial criteria, compound/multikey and TTL worker semantics remain required.                                                                                              |

The test-only slice now accepts `$elemMatch` only as a nonempty ordinary
object-field predicate over a direct array field and `$nor` as a nonempty logical
list, using the same interpreter as the legacy adapter. Scalar array
operator syntax, mixed operators on an element expression and unsupported
nested operators are refused explicitly. No SQL JSONB predicate guesses
at element correlation: all candidates remain constructor-scoped,
with exact ID narrowing where supported. Tests establish unread/pinned/
visible flags are from the correct participant, a different element's
flags cannot authorize a deleted sender, foreign scopes cannot be read
or mutated and deleted participants prevent conversation reuse. Absent,
null and empty participant fields do not satisfy positive predicates.
Malformed stored values are outside this fixture contract. The bounded
implementation rejects selected candidates with non-object array fields
before read or mutation. Audit legacy data shape before migration;
no existing adapter changes or production behavior claims are made.
A real ObjectId and its normalized hex string retain typed return values.
The native suite also compares whole-document updates for matching
records and rollback, leaving excluded records unchanged. It does not
redirect the messenger or infer an account owner from shared
conversation participant fields; that authority design remains a release gate.

The next highest priority is typed native uniqueness for actual account
and marketplace keys, concurrent conditional inserts for Exchange,
and real compound-key analytics `$push`/`$each`/`$slice` and messaging
positional/array update semantics; no code selects this fixture at runtime.

## Follow-on: scoped conditional inserts and idempotent row initialization

`insertIfAbsent` is used by [shortlists](../../routes/shortlist.js),
[calendar saves](../../routes/public-calendar.js), [quote request retry
keys](../../routes/quote-requests.js), [community interactions](../../services/communityInteractions.service.js)
and [Exchange aggregate initialization](../../services/exchange/store.js),
among other callers. These shapes commonly use one direct string ID or a
compound equality tuple. The fixture extends only that bounded subset:
nonempty direct string/ObjectId equality keys, a matching valid document,
and the constructor's immutable scope. It refuses empty, operator or
nested key filters, mismatching documents and unsupported values. The
legacy helper accepts a wider surface, so this is deliberately not full
API parity. No real service is wired into this test module.

A first conditional insert returns `{ inserted: true, document }` with
legacy-compatible generated ObjectId behavior; a repeated matching request
returns the first stored document with `inserted: false` and does not
replace data, creation timestamp, generated ID or row revision. The native
differential compares generic singleton initialization followed by a
revision-checked update and stale retry, compound equality-key saves,
unchanged existing payloads, ordinary typed values, two independent scopes,
rejected duplicate exact IDs across scopes and an explicitly rolled-back
transaction. All data is synthetic.

This fixture is still deliberately single-connection. Conditional insert
requires a safe database-level uniqueness or locking design for every
business key before a multi-client implementation. A read followed by
insert, even under a transaction, does not guarantee compound-key
idempotency if two live connections can both find no row. No cross-client
atomicity, throughput, external service processing, or complete business-key
index semantics are claimed. Native concurrency with exact scoped unique
keys, conflict resolution, deadlock handling and rollback remains a
release gate. Compound-key upsert and array push modifiers remain
separate, unsupported surfaces.

## Executable differential test

The [acceptance test](../../scripts/neon-adapter/row-store-slice-acceptance.test.cjs)
requires a newly provisioned, disposable PostgreSQL 16 instance listening
only on 127.0.0.1, non-default high port, database **nowtrades_e2e** (the
existing adapter's strict local acceptance name) and a uniquely dedicated
role **nt_row_slice_rehearsal**. Use a fresh random password at least 24
characters long. Set NOWTRADES_ROW_SLICE_REHEARSAL_DATABASE_URL to this
dedicated URL. Do not set ordinary application DATABASE_URL, MONGODB_URI,
MONGODB_LOCAL_URI or nonempty PG connection overrides; the test refuses
them. The test verifies actual connection metadata and a blank database
before instructing the existing adapter to connect to that very same
guarded local URL. It does not start the web server.

    NODE_ENV=test NOWTRADES_ROW_SLICE_REHEARSAL=true node --test scripts/neon-adapter/row-store-slice-acceptance.test.cjs

The harness creates only synthetic legacy collections and its randomly
named row fixture schema. It drops only the generated fixtures and closes
connections after completion. Stop the disposable database instance
afterwards.

The initial differential run exposed a multi-operator update mismatch.
The revised implementation applies fields in legacy order and passes the
native comparison for tested shapes. Exact type preservation, ordering,
matched/modified/deleted counts, unmodified scopes, generated IDs, rollback,
duplicate refusal and unsupported-operation errors are assertions in the
suite.

## Required next implementation and release gates

1. Extend the differential suite before expanding each operator/option.
   Prioritise $elemMatch, ranges and regex (with complexity and timeout
   guards), array/positional updates, and upsert because they occur in active
   journeys. Include null/missing/type edge cases, BSON types and collations;
   validate an index's candidate superset against the legacy predicate.
   Never turn an unsupported operator into an unscoped scan.
2. Add typed index metadata, sparse/partial/compound and multikey uniqueness,
   expiry/index workers, distinct and aggregation including cross-collection
   scope. Match actual call sites and business authority requirements rather
   than assuming the fixture's tenant/account field names fit every collection.
3. Use independent real PostgreSQL clients with a pool and verified
   transactional isolation/lock ordering. Prove concurrent inserts,
   conflicting upserts, no-op writes, cross-collection effects, idempotency,
   retry and error recovery. Preserve collection ordering under concurrent
   writes. The fixture's single-client refusal is intentionally narrower.
4. Integrate only test-selected adapter candidates and run actual customer,
   trade, admin, billing, community and Exchange acceptance gates as
   appropriate. Measure representative data, mixed operation patterns, cold
   and warm caches, concurrent request load, p50/p95/p99 latency and query
   plans before setting availability or performance claims.
5. Only after full independent parity and scale review, return to the
   separate preservation, query and cutover/recovery rehearsal gates. A
   live database migration still requires an explicitly approved runbook,
   tested backup/restore and independent verification.
