# NowTrades Railway setup

This guide supersedes the former EventFlow/MongoDB setup. Do not use old EventFlow origins, MongoDB settings, or an existing service/database without an approved migration.

## Dynamic web service

Use the repository Dockerfile and `railway.json` (not a static service). The configured launcher runs production preflight, then supervises the web server and messenger worker. Use the platform-assigned `PORT`; `/api/ready` is the health path. Its worker health port must remain distinct from the web port. Do not start a second worker unless an independently reviewed scaling configuration calls for one. The optional separate worker template `railway.worker.json` also runs preflight and has its own readiness endpoint.

## Required configuration

- `NODE_ENV=production`
- `BASE_URL`: `https://nowtrades.com` or `https://www.nowtrades.com`; any `CANONICAL_BASE_URL` must match.
- `DATABASE_URL`: the authorised PostgreSQL database connection, with TLS certificate verification. Do not point this at the former EventFlow database, a staging database or a loopback address.
- `JWT_SECRET`, `REDIS_URL`, environment-specific `EVENTFLOW_QUEUE_NAMESPACE` and verified `POSTMARK_API_KEY` are required. Configure other credentials, company/legal details and integrations using the [production checklist](../PRODUCTION_DEPLOYMENT_CHECKLIST.md).
- No demo, local acceptance, degraded-startup or Exchange sandbox/simulator flags in production. Do not enable paid infrastructure or attach credentials without approval.

There is no live deployment instruction in this guide. The current adapter requires migration/recovery acceptance before commercial use; the [database release document](../NOWTRADES_DATABASE_RELEASE.md) explains why.

For source integration, deployment provenance, exact-SHA verification and rollback gates, see the [release integration guide](../../.github/docs/DEPLOYMENT_GUIDE.md).
