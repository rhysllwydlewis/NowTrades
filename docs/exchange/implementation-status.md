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
