# Private media registry pilot

This component is **dormant**: it has no HTTP route, no startup schema changes, no production credentials and no provider selection. It does not change the existing Media Centre or make uploads on the web host durable.

## One asset, end to end

1. An authorised caller supplies a trusted owner, a stable UUID request key, the media type and one accepted buffer (maximum 10 MiB). Authentication and file decoding are the eventual caller's job; the registry does not infer format or ownership from an upload.
2. PostgreSQL locks that owner's configured quota, checks the retry key, then records an immutable asset ID, byte count, type and digest and reserves capacity in the **same** transaction. There is no unlimited fallback for an unknown owner. A conflicting retry is rejected.
3. Outside the database transaction, the adapter atomically creates the private object if absent. It never replaces bytes. The registry fetches the object's revision and length, reads that exact revision and verifies its full digest. Only then can the reserved metadata move to ready. Concurrent acknowledgements of the same revision converge.
4. An owner-scoped read selects a ready row by owner and asset ID and requests an inclusive range pinned to its saved revision. It checks the revision, offsets, total and byte count; full reads additionally verify the original digest. Partial reads depend on the adapter enforcing immutable revision semantics. No signed or public URL is issued.
5. A failure after reserving or depositing bytes leaves an unreadable, quota-charged reservation. Retrying the **same** request with the **same** content and type can finish it without another debit. The pilot deliberately has no automatic data deletion or quota release.

### Adapter contract

- `putIfAbsent({key,bytes,contentType})`: atomically publish complete bytes for a new key or retain the original. Retrying after an uncertain acknowledgement must not overwrite the previous object.
- `head({key}) -> {size,revision}`: an opaque, immutable revision, not an assumed checksum or multipart ETag.
- `readRange({key,revision,from,to}) -> {revision,from,to,total,bytes}`: inclusive offsets. A different or missing revision must fail; responses must not silently fall back to the latest object. A real adapter must bound what it downloads before buffering (maximum 10 MiB here).

### Verification

Run `node --test scripts/homepage-media/registry-proof.test.cjs` with Node 22, installed package dependencies, and native PostgreSQL 16 `initdb` / `pg_ctl` / `postgres` on PATH. Do not supply application/database environment settings. It starts its own password-protected loopback database on a generated high port, uses fresh private fixture files, stops/restarts the database, reopens the object store, then removes only its own fixtures. The staging backend CI variant uses its already-provisioned PostgreSQL 16 service and a new isolated schema, **without restarting the shared service**. It never connects to a remote provider. Focused unit coverage: `npx --no-install jest --runInBand --no-coverage --runTestsByPath tests/unit/homepage-media-registry.test.js`.

### Not cleared for launch

A real private-store adapter still needs provider acceptance/credentials, conditional create and version-pinned range verification, encryption/access configuration and capacity evidence. The named schema is not an instruction to apply it to live data. Before enabling real upload traffic: bind ownership to the authenticated caller; add content inspection and bounded upload concurrency; coordinate legacy/current settings and all publish, unassign and cleanup writers; provide independent metadata/object recovery; and implement reconciliation of abandoned reservations/retired objects. Do not interpret an unassigned or old reservation as permission to delete. Public homepage delivery, legacy URLs, cache invalidation, signed access, real-provider restart/restore and production migration are not proved by this fixture.
