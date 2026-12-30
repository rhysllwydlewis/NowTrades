# Homepage collage storage: catalogue and recovery rehearsal

The media centre, upload response and the admin management overview share one supported-format catalogue. They expose the same filename, stable same-site URL and media type; identical original names still receive distinct upload IDs. The uploader accepts the same JPEG, PNG, GIF, WebP, MP4, WebM and MOV formats the picker advertises. If a directory read fails, the file list reports the error and the overview shows that one count as unavailable without hiding the other dashboard information. This change does **not** reassign existing assets or migrate historical IDs.

## Run the isolated proof

From the repository root, run `node scripts/rehearse-collage-storage.cjs`. It takes no arguments, reads no database or account settings and never connects to a provider. It creates its own temporary directory, four synthetic image/video byte payloads and a fixture homepage configuration. The command inventories, copies, reopens, restores to a fresh directory, verifies and removes only its disposable fixture. Failure returns a nonzero status. Codec playback and HTTP delivery are outside this test.

For the recovery and route test cases:

```sh
npx --no-install jest --runInBand --no-coverage --runTestsByPath \
  tests/unit/homepage-collage-storage-proof.test.js \
  tests/integration/admin-collage-catalog.test.js
```

### What is verified

- The manifest pins sorted filenames, existing public URL/ID conventions, sizes and SHA-256 digests of the actual bytes. The media-settings digest covers raw legacy settings and every version's media settings, so changing a saved ID, placement, signed query, or playlist order can be detected without recording those raw settings in the manifest.
- Raw URL references include top-level legacy galleries, preview, published and draft homepage settings, and thumbnails. Effective hero selections and playlist order are resolved using the same normalisation as the player. Query strings and fragments do not become new asset filenames. A separately supplied trusted origin is required for absolute URLs under the local collage namespace; no remote URL is fetched.
- The inventory distinguishes files with no known **homepage** references from referenced files that are absent. Unclassified entries and missing or ambiguous playlist IDs block a verified copy. Being unassigned is **not** permission to delete; unassigned files are copied and verified too.
- Each copy gets a new directory, never overwriting a previous good archive. Both the copied bytes and the source inventory are rechecked before the completion manifest is written. Verification compares the reopened destination, its stored manifest and a manifest retained independently by the caller. The tests also exercise incomplete copies, same-length corruption, changed settings, a missing object and preservation of the last good copy.

## Still required before durable hosted uploads

The runtime catalogue still reads the web host's local filesystem. Do not treat this as durable storage on Render Free or as a backup of any live files. This offline proof is not a managed backup, a production migration or a permission check. The independently backed-up database remains the source of the actual assignments, not the fixture manifest. Disk creation times are not portable upload metadata.

1. Implement an authoritative, versioned database catalogue with immutable asset keys, ownership and quota reservations, and preserve old gallery URLs/IDs/ordering. Use an adapter against an approved private object store; verify scoped reads/short-lived delivery, video range requests, retry/recovery and realistic capacity.
2. Coordinate all legacy and newer settings editors, publishing, unassignment and physical cleanup atomically (or through an equivalent recoverable protocol). A stale settings snapshot, a restarted worker or a second editor must not expose unpublished assets or make a published asset disappear. This PR does not enable cleanup.
3. With approval, briefly quiesce the legacy writers or use a consistent snapshot, reconcile unknown/missing files, retain a separately trusted manifest and database snapshot, prove rollback/recovery independently and only then move existing URLs. A read-before/after comparison alone does not give an atomic snapshot of live writers. Test using an isolated provider project before real accounts/uploads.
