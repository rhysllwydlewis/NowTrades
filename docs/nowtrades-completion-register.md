# NowTrades completion register

Baseline: [PR #11](https://github.com/rhysllwydlewis/NowTrades/pull/11) merged into `nowtrades/demo-render` at `f7c827103e3640b6f31efe1d610800ac7e58738c`; this is not `main`. The completion branch is `dot-nt/completion`. No production cutover is included. Earlier artwork and migration evidence remains in [the integration record](nowtrades-artwork-integration-status.md).

| ID | Priority | Area / owner | Status | Evidence or next verification |
| --- | --- | --- | --- | --- |
| NT-01 | P1 | Checks and build / CI | In progress | On #11, identify historical versus active reds. Review Signals [run 50017304516](https://github.com/rhysllwydlewis/NowTrades/actions/runs/50017304516) failed on PR metadata, not on the browser suite. The merged baseline had no commit-matched push runs in the first check. Re-run applicable checks on the integrated head. |
| NT-02 | P1 | Public brand, assets and SEO / Brand | In progress | Compare against prior artwork and route inventories; separate intentional legacy compatibility from customer-visible content. |
| NT-03 | P1 | Customer and trade journeys / Journeys | In progress | Verify role-specific forms, navigation, persistence, errors, and empty states using fixture accounts. |
| NT-04 | P0 gate | Data integrity and API contracts / Backend | In progress | Verify Postgres compatibility with synthetic data, restart durability, server validation and ownership. Gate does not imply a confirmed P0 defect. |
| NT-05 | P0 gate | Accounts and admin / Auth & Admin | In progress | Verify role boundaries, admin navigation and account flows against isolated fixtures. |
| NT-06 | P1 | Route and interaction inventory / QA | In progress | Maintain separate public, authenticated, administrative, dynamic, and retired coverage; capture browser screenshots. |
| NT-07 | P2 | Accessibility and responsive layout / QA | In progress | Exercise 320, 375, 390, 430, 768, 1024, 1280, 1440 and 1920 px; keyboard and visual checks alongside browser assertions. |
| NT-08 | P0 gate | Preview isolation and external services / Integration | In progress | Verify branch and database isolation before write tests. No live payment, messages, real customer data, production mutation or extra spend. |

## Acceptance and evidence

Record each finding separately with priority, affected route or dependency, owner, fix/retirement decision, exact commit, test and evidence. Failed, untested and externally blocked are different states. Every verified interaction must name the expected result and actual observed result, including persistence where applicable.

Use fixture-only identities and storage. Record committed-image/asset changes without exposing credentials or customer data. Verify the exact integrated revision in Chromium and on an appropriate isolated preview. A green fixture build is development evidence, not production readiness or approval to deploy.

### First verification, 17 December

- Hosting: the existing [Render demo](https://nowtrades-demo.onrender.com/) tracks `nowtrades/demo-render`. Render reports the #11 merge `f7c8271` live, and `GET /api/ready` returned HTTP 200 with status `ok`. The separate `nowtrades-web` service tracks `main`; it was not changed. No NowTrades-named Railway project appeared in the connected workspace. Do not treat either existing service as an exact PR #12 preview.
- Fixture baseline: a disposable local PostgreSQL 19 and Chromium ran both existing backend acceptance cases: persisted project creation and marketplace create/read/edit/delete. This supplements but does not replace CI on PostgreSQL 16 or a restart test.
- Preview readiness now includes the exact running revision when Render provides a full SHA; five unit assertions passed. Require a matching commit before claiming a new staging deployment was verified.
- Browser inventory: initial automated scan used 171 route candidates and made 666 viewport observations, including retired article routes. This is not a completion count or proof of all interactions. A real navigation overflow at 1024px is being fixed and retested. Mocked legacy records are not evidence of live database contents.
