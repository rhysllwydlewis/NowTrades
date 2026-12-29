# NowTrades release integration and hosting

Use the [production checklist](../../docs/PRODUCTION_DEPLOYMENT_CHECKLIST.md) and [database release gates](../../docs/NOWTRADES_DATABASE_RELEASE.md) before a release. This guide replaces the former EventFlow/MongoDB deployment instructions. It does not authorise a deployment.

## Integrate the reviewed staging release without undoing the rebrand

The old main branch was deliberately restored to EventFlow and has since received dependency/security commits. The NowTrades staging branch is the approved application snapshot. A normal merge can silently restore old branding or runtime contracts, even when conflicts are resolved.

For an explicitly reviewed pair of immutable main and staging SHAs:

1. Confirm the merge base and inspect **every** main-only commit and file diff. The legacy restore is intentionally superseded by NowTrades; port and independently verify every later applicable fix instead of retaining the legacy application snapshot. For the reviewed December 29 snapshot, the six dependency PRs were synchronised by staging PR #87; compare lockfile versions **and integrity**, the SBOM action pin, the WebKit lazy-image test and security overrides. Repeat this review whenever either head changes.
2. In an isolated local clone, prove a release integration commit with main as first parent and staging as second parent, using the exact reviewed staging tree:

   ```sh
   MAIN=$(git rev-parse "$REVIEWED_MAIN_SHA")
   STAGING=$(git rev-parse "$REVIEWED_STAGING_SHA")
   git log --oneline "$STAGING..$MAIN"
   git diff --stat "$MAIN" "$STAGING"
   # Only after independent source review establishes that this exact staging
   # tree contains all applicable main-only fixes:
   CANDIDATE=$(printf '%s\n' 'Local release integration rehearsal' |
     git commit-tree "$STAGING^{tree}" -p "$MAIN" -p "$STAGING")
   git merge-base --is-ancestor "$MAIN" "$CANDIDATE"
   git merge-base --is-ancestor "$STAGING" "$CANDIDATE"
   git diff --exit-code "$STAGING" "$CANDIDATE"
   ```

   The last check must report no source difference. This is a local history/tree proof, **not** approval to push main, deploy, or silently discard newly arrived changes. Do not use this approach for unreviewed heads.

3. Re-run independent source review and exact-head CI (including dependency audit, Docker build, protected role/backend browser tests and asset-version gate). Stop on any failing or untested release gate. Rehearse an authorised isolated deployment of that same SHA; verify its health and revision. Database migration, recovery, domain and provider readiness are separate gates.
4. Only after the release is explicitly approved, raise a reviewed release PR. Do not push main directly; do not allow GitHub or hosting auto-deploy to surprise the release owner. Select an approved deployment window and rollback owner.

## Hosting contract

- The production service is a **dynamic HTTP web service**, not a static site. Both Railway and Render must run the Node server and its protected APIs.
- The Dockerfile and Railway web config run `node scripts/preflight.mjs && exec node scripts/start-production.js`. The supervisor starts the web and messenger worker together, and `/api/ready` requires their delivery dependencies. Do not also provision a duplicate worker by default.
- Set `NODE_ENV=production`, first-party HTTPS `BASE_URL` (`https://nowtrades.com` or `https://www.nowtrades.com`), matching canonical origin if configured, and genuine production PostgreSQL `DATABASE_URL` with certificate verification. MongoDB variables are legacy names, not a second required database. The compatibility adapter is not a commercial-scale migration.
- Redis, its environment-specific queue namespace, and verified Postmark delivery are required. Keep preview/sandbox flags and integrations isolated. Follow the production checklist for secret, legal and provider configuration; never copy example credentials or an old site database.
- Existing Render demo uses its isolated dynamic service and preview configuration, not production's launcher. Do not convert the demo or the old production site into a live NowTrades release as part of a source-only check.
- Use `/api/ready` plus exact deployment SHA. A 200 static page, parked domain or old deployment is not release readiness. Test a real authorised login, representative role journeys and provider sandbox paths separately.

See the [Railway setup notes](../../docs/guides/RAILWAY_SETUP_GUIDE.md) for service configuration.
