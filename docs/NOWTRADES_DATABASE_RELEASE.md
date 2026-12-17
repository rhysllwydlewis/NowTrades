# NowTrades database release and preview acceptance

## Read-only preview check

From an integrated checkout, run `node scripts/check-nowtrades-preview.cjs "$(git rev-parse HEAD)"`. Use the specific full SHA that CI verified. The script makes one public HTTPS GET to the existing Render demo, sends no credentials, follows no redirects and requires a ready JSON response naming that exact revision, PostgreSQL and isolated-demo mode, with noindex and no-store headers. It does not log the response body. There are no deploys, retries or writes; a missing revision fails closed.

As checked 17 December 2026, the existing demo returned HTTP 200 and the expected mode and database, but emitted no revision. Hosting metadata identifies the previous #11 merge, not the new candidate. An opt-in smoke run cannot be claimed for a candidate until an authorised isolated deployment reports its own exact SHA. Do not use the separate production service or an old preview as a substitute. Confirm through hosting configuration that preview storage is separate, integrations are disabled and no live credentials or customer records are present. Readiness cannot verify these controls or substitute for browser, role or persistence tests.

## Convert preview storage before commercial load

The preview document adapter stores each whole collection in one JSONB row. Mingo handles filtering in memory, nonunique index definitions are metadata and writes serialize on collection rows. Its isolation, TTL and persistence acceptance do not establish safe production scaling or migration readiness. Do not repoint it at the previous site's database.

1. Inventory persisted collections and consumers. On a disposable fixture database, count documents, BSON field types, unique keys, ownership references, authorization flags and TTL fields. Document every supported field and wire contract; do not silently default approved/paid/owner status. Identify and quarantine invalid IDs, conflicting rows and dangling references with an operator-approved decision for every category.
2. Design versioned PostgreSQL tables and schema migrations for users/ownership, trades, projects, marketplace, messages, audit and related records. Use row-level keys, explicit foreign keys, unique constraints for public IDs and scoped keys, check constraints for permitted states, and indexes driven by actual query/sort patterns. Keep original external IDs and typed dates; convert money without floating-point units, preserve original currency, and do not coerce unknowns to zero. Reserve JSONB for truly variable attributes. Keep large media in verified private/public object storage with ownership metadata and reference validation.
3. Build a repeatable import from a consistent snapshot into a fresh staging schema. Keep source read-only, preserve the raw snapshot encrypted with access restricted, track migration version and per-table counts/checksums, and produce a reject report without sensitive values. Use deterministic identifiers and transactional batches. Trial import twice from the same snapshot and confirm identical results, counts, ownership and approved exclusions.
4. Verify backup and recovery on a separate, access-restricted disposable database. Take encrypted backups of original data and media with manifest, verify integrity, restore and record duration, counts, checksums and all required object references. Prove that restoration alone is sufficient (not a warm cache). Have an accountable operator sign off recovery time and recovery point targets and test against them.
5. Run real role journeys on the target revision and PostgreSQL deployment: customer, tradesperson and admin; prohibited ownership operations remain unavailable. Verify saved changes after restart and exercise simultaneous edits, rollback, large representative fixtures, bad input, private object access and retention. Record query plans and latency at representative sizes, not just one small fixture. Test integrations separately with sandbox credentials and synthetic inboxes; leave live messaging, payments and OAuth disabled until approved.
6. Plan a separately approved release window. Rehearse cutover and rollback on staging; choose and record either a read-only window or a validated change journal, preventing lost or split writes. Require restore success, reconciled source/destination totals, verified release SHA, passing integrated checks, authorized rollback owner and signed-off migration results before live cutover. Never run a production migration, connection change or database restore based on this runbook alone.

## What the isolated restore trial demonstrates

The PostgreSQL acceptance suite exports only a named synthetic collection to JSON and loads it into a newly created loopback database. It checks presence, row metadata, stored index definitions, BSON dates and matching customer/project/quote identifiers after restore, and removes the temporary database. The disposable PostgreSQL test role needs CREATE DATABASE; do not grant that privilege to the production application role for this test.

This is a logical round trip for the current adapter format, not a complete server backup or recovery drill. It does not prove point-in-time restore, privileges, infrastructure configuration, object-storage recovery, large data performance, multi-collection snapshot consistency, or a production recovery time objective.

## Remaining gates

- No production schema, versioned migration or rehearsal with representative data is established by the current preview. Snapshot, backup, restore and media reconciliation results are unverified.
- Exact candidate staging, real service settings and external integrations remain separate verification gates.
- Live credentials, genuine customer data, production connectivity, spending, domains and irreversible changes require explicit authorization. No production or paid actions are part of the preview helper.
