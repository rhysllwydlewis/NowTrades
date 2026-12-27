# Exchange implementation and operating boundary

The Exchange is a private, synthetic-data-only sandbox. Its default setting is
disabled. The production server rejects both the page and API, even if
EXCHANGE_MODE is accidentally set to sandbox. Existing NowTrades authentication
and verified app accounts are used; dedicated Exchange membership is separate.
The design includes both participant and staff workspaces, not a public order
book. No actual customer credits, payments, registry credentials or live
provider accounts belong in this sandbox.

## Private evaluation

Use an isolated disposable PostgreSQL database separate from all production and
site demo data, a secure JWT secret and a non-production NODE_ENV. Explicitly
set EXCHANGE_MODE=sandbox. Supply private allowlists of consenting synthetic
account IDs for EXCHANGE_SANDBOX_USER_IDS and EXCHANGE_ADMIN_USER_IDS, and a
least-privilege EXCHANGE_ADMIN_SCOPES JSON map. Account verification and a
current OTP session are required; a site admin role alone is not enough.
The canonical participant and staff paths are /exchange and /exchange-admin.
A static page alone cannot grant membership, establish eligibility, release
funds or confirm a transfer.

The simulator is a local fixture mechanism, not an HTTP webhook or payment
provider. EXCHANGE_SIMULATOR=enabled is for isolated synthetic development.
Use only the packaged evidence samples. No live bank information, private
records, registry credentials or arbitrary files are accepted. Provider and
registry availability can be independently paused to verify fail-closed
behaviour. Do not expose these flags or operators to an untrusted environment.

## Acceptance

- `acceptance-matrix.md`: 80-view interaction inventory, independent test
  coverage and limitations. Screenshot captures depict purpose-built synthetic
  states; they are not evidence that every external service is connected.
- `security-review.md`: trust boundaries, second-pass regressions and
  conditions for releasing a real-money service.
- The full-app integration test expressly requires an isolated localhost
  PostgreSQL instance named nowtrades_e2e, NODE_ENV=test, CI=true,
  E2E_MODE=full and NOWTRADES_LOCAL_ACCEPTANCE=true. Set
  EXCHANGE_TEST_REAL_APP=1 only in this environment. It exercises real password
  and TOTP sessions, scopes, reservations, dual evidence review and a complete
  synthetic settlement. EXCHANGE_TEST_POSTGRES=1 also checks atomic persistence,
  concurrent writes, idempotency and a disconnected/reopened pool.
- The independent Playwright suite exercises the real Exchange router and
  presentation using isolated synthetic identities and an ephemeral store.
  Run with Chromium and an isolated environment. The standard app login and
  database are tested separately by the full-app integration test.
- The CI workflow runs these checks on changes to the staging branch only.
  It does not provision live payments, modify the regulator's registry, or
  deploy production services.

## Before trading real credits

Separately confirm regulatory scope and legal terms, verify the official
registry transfer process, obtain the independent escrow provider's written
acceptance, fees and API/security specifications, implement and audit the
actual provider and registry evidence handling, harden storage/retention and
operational controls for identifiable data, and complete independent
end-to-end acceptance against approved provider and registry test systems.
Only then consider a restricted real-world pilot. Real trading is deliberately
not an activation switch in this implementation.

## Website-hosted preview (Render / Railway)

The public navigation includes **Exchange** at `/exchange-info` on the hosted
site. This page contains the proposed service and fee model, not a fabricated
live order book. It is available even when trading is disabled. The participant
and staff workspaces remain separately protected at `/exchange` and
`/exchange-admin`; the public page obtains a non-identifying availability hint
and sends verified test accounts to the correct workspace after sign-in.

The existing isolated staging launcher `node scripts/nowtrades-demo.cjs` runs
on Render and can run on a future isolated Railway deployment. The default
preview origin is the existing Render demo; set `DEMO_BASE_URL` to the actual
HTTPS staging origin (or use the Railway-provided domain). Production continues
to use its ordinary launcher and never enables the sandbox. No local PC is
needed to visit, authenticate to, or exercise the hosted preview.

Hosted operator configuration (staging only):

1. Provision a logical PostgreSQL database named `nowtrades_exchange_preview`
   separate from the ordinary site database, with TLS and the appropriate
   restricted connection. Use the existing staging compute where suitable;
   no new service or compute is required. The preview never falls back to the
   ordinary application's collection. A separate explicitly supplied
   `EXCHANGE_HOSTED_DATABASE_URL` is recommended; the existing staging launcher
   can derive the dedicated database by replacing the known `/nowtrades` path.
2. Set `EXCHANGE_HOSTED_PREVIEW=true` and a private, randomly generated
   64-character hexadecimal `EXCHANGE_HOSTED_SEED_KEY` in staging deployment
   secrets. Require the persistent existing `DEMO_JWT_SECRET` and trusted
   hosting proxy. Never commit keys or put fixture passwords/OTP secrets in a
   public page. Dedicated synthetic account passwords and authenticator keys
   are deterministically derived from the private seed; operator access can be
   supplied securely to the owner. Never use real manufacturer records.
3. The launcher automatically issues narrowly scoped allowlists for reserved
   synthetic identities, verifies their current account records, requires
   real password and current TOTP sessions, and provisions the dedicated
   aggregate once. It independently checks the actual database name and uses
   verified TLS. Atomic compare-and-swap protects concurrent state changes.
   The hosted workspace remains disabled if provisioning or configuration
   fails, leaving the existing site available. Disable `EXCHANGE_HOSTED_PREVIEW`
   at any time to take the workspace offline, retaining the public page.
4. Verify the deployed commit, public menu and landing on mobile and desktop,
   anonymous and unlisted account denial, independent buyer/seller and staff
   access, no cross-origin credential reads, no external payments/registry,
   and persistence across ordinary service restarts before handing out preview
   access. Quotes expire according to the sandbox rules, so staff can create
   new synthetic orders when existing offers expire.

The existing local launcher remains a developer-only disposable QA tool, not a
user deployment requirement. This is a hosted synthetic preview, not a live
exchange: the pre-production evidence register and independent escrow/registry
launch gates above still apply. Production is not enabled by any hosted flag.
