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

### Integrated remediation and evidence

| Finding | Priority | Resolution and evidence | Remaining verification |
| --- | --- | --- | --- |
| Hovering or tabbing to the tablet Log in action could place it outside the viewport | P1 | Constrained the shared header, kept keyboard focus return, and checked 28 browser navigation paths across four widths | Run again on the final preview |
| Saved listings did not consistently take users to the selected listing; failed loads looked empty | P1 | Pinned the selected listing, repaired retry and removal controls, and added a Chromium regression with a synthetic API | Confirm with independent accounts on staged API |
| Project drafts, export and editor layout did not consistently respect account and device boundaries | P1 | Isolated local drafts by account, restored usable exports, and exercised the new UI at nine widths | Repeat on the integrated preview with persisted data |
| A write could be acknowledged before ownership or persistence was confirmed; calendar updates included immutable fields | P0 gate | Narrow changes to owner-scoped records and edited fields; separate listing media cleanup from deletion; wrap sensitive calendar operations in transactions | Final Compose/preview write and restart acceptance |
| Adapter dependencies were installed at preview startup; database fallback could obscure bad configuration | P1 | Locked PostgreSQL adapter dependencies at build time; fail closed on invalid configuration. Independent disposable PG19 run passed 5/5 for persistence, rollback, concurrency, expiry and transaction visibility | Exact head PG16 GitHub workflow and indexed migration rehearsal |
| Hero and plumbing assets were served at unsuitable dimensions | P2 | Used approved native-resolution artwork and separate small WebP variants; Chromium checked source selection and overflow at mobile and desktop widths | Visual check on exact integrated preview |
| Public SEO lost homepage and trade signup structured data | P2 | Added truthful NowTrades WebSite/Service metadata; JSON parsing, canonical and placeholder checks passed (179 tests) | Confirm preview remains noindex; confirm production canonical owner separately |
| Inherited ad technology was incompletely wired, and checkout attempted an unsupported telemetry post | P1 | Keep Ads off by default, require a NowTrades-specific ID, exclude preview/admin/private/token routes, and remove unsupported checkout tracking. 44 focused consent/analytics unit checks passed; no tag was enabled | Test real provider settings only if approved |
| Unused link-preview and Workbox build packages enlarged the installed tree and advisory surface | P2 | Removed two direct dependencies with no surviving version changes; the local runtime audit went from 13 to 5 moderate advisories, no high/critical in that snapshot. Do not force broad upgrades | Verify clean exact-head package install; review remaining BullMQ and documentation-tool advisories |

### Check evidence and release boundaries

- [Review Signals run 50023583936](https://github.com/rhysllwydlewis/NowTrades/actions/runs/50023583936) passed after the PR description identified the changed dependencies. The earlier failure was not suppressed.
- [NowTrades acceptance run 50023326072](https://github.com/rhysllwydlewis/NowTrades/actions/runs/50023326072) passed for the earlier PR head `80a9898`. It is not evidence for changes added afterwards.
- On local integrated tree `6b9b523`, sequential Chromium passed 9 fixture/browser checks and 2 real PostgreSQL fixture journeys. An earlier local two-worker Chromium run crashed at page launch; the one-worker run passed without retries. This is separate from the GitHub browser result.
- Main-only workflow gates (including full CI, CodeQL, dependency review, backend E2E, coverage and visual/quality workflows) do not run just because the PR targets the demo branch. Do not open or merge a production PR to trigger them. Use non-production equivalents or record the gap.
- Existing Render demo returned `200` and emitted `X-Robots-Tag: noindex, nofollow, noarchive` and `Cache-Control: no-store`. This verifies the prior demo revision, not PR #12. The demo is designed for synthetic data and is not a production data architecture or an external integration test.
- Launch gates include confirmed operator/legal/privacy text, separately configured and tested email, OAuth and payment integrations (no live communications or payments during this work), a query/index and migration plan beyond the JSONB preview adapter, and an exact-commit preview verification with separately approved production cutover.

### Expanded acceptance

- Browser, pinned local tree `8481cac`: **17/17** Chromium scenarios on static fixtures, including saved listings, seller retry, project edits, and retired-route/archived-renderer boundaries; **5/5** Chromium with real disposable PostgreSQL, including project, listing and the three account roles. Both ran sequentially without retries. The role checks included access refusal for unauthorised roles and sign-out.
- Actual demo start command, pinned local tree `861bfbe`: ran against an isolated scratch PostgreSQL instance with TLS certificate verification, fake accounts and vendor services disabled. `/api/ready` returned HTTP 200 with the matching revision. Startup proved write/read-back, synthetic login and dashboards, 10 named extended checks including project/calendar/listing create-read-delete and messenger send/recipient-read. This is not a hosted preview deploy.
- Inventory snapshot `a8144ae`: 197 tracked HTML/email templates, 8,588 interactive source occurrences, 1,214 registration call sites, 569 client code/asset entries. Direct, redirected, template-only, retired, and unresolved fixture-fallback observations are separate. These denominators are not claims of coverage.
- Deployment handoff: [isolated preview checker and database migration gates](NOWTRADES_DATABASE_RELEASE.md). The existing hosted demo still identifies as older than the candidate. Do not count the preview gate until exact revision verification passes and the independent review is complete.

### Candidate status

- Newest locally executed Chromium checkpoint `fd5e911`: **18/18** static and fixture cases, including schedule edit/error/reload, and **5/5** real backend cases against disposable PostgreSQL (no retries); subsequent admin, quote and PWA patches have their own targeted evidence and must be checked together by hosted CI. Do not treat the earlier hosted success as the final candidate result.
- Independent evidence: [browser and route observations](qa/nowtrades-independent.md); [full 16-shard diagnostic at a8144ae](nowtrades-jest-a8144ae.md). That historical diagnostic had **18,165 passed / 193 failed / 50 pending**. It classifies failures, not pardons them. Subsequent patches addressed known causes, but the full exact-head suite and repository-wide coverage are not green-verified.
- Kept application startup fixture creation out of production, retained untouched archived data, and preserved draft-only rollback and isolated preview check instructions. Synthetic fixture tests do not establish data security across all permissions or establish live external services.
- Next acceptance: rerun exact-head failing suites and full coverage with adequate resources, inspect desktop and mobile Lighthouse and any GitHub logs, and complete authenticated/dynamic interaction coverage using isolated accounts. Verify the candidate revision on a hosted non-production preview before any approved production cutover. Legal/business identity and configured provider verification remain owner/environment gates.

### Second remediation pass

- The first exact-head [hosted acceptance run](https://github.com/rhysllwydlewis/NowTrades/actions/runs/50026981116) passed its PostgreSQL-backed job but failed the browser prerequisite: 64 article assertions still expected the old navigation script version. The articles shipped the updated script. The regression now checks the exact current file hash while still requiring the scripts to be present, consecutive and ordered. The focused article/navigation rerun passed 1,243 assertions.
- Fixed a real private-calendar failure exposed by a blocked CDN: the normal enhancement remains, but the calendar can now list, create and delete entries when the visual library is unavailable. Project schedule and notes read back in a fresh signed-in context against disposable PostgreSQL. No hosted persistence claim.
- Hosted fixture protections, role-specific supplier pages, consistent account counts, safe retries, trade guide indexing and legacy-shell retirement have additional tests on this pass. The whole-platform diagnostic and exact hosted reruns remain release gates.
- One local Lighthouse run per profile at `52e910f` (homepage only, static fixtures): desktop performance 86, mobile 75, both accessibility 100, best practices 96 and SEO 92. Mobile simulated LCP was 9.9 s despite a roughly 0.29 s observed local paint; the trace includes about 4.66 MB of transfers, chiefly oversized lower-fold artwork. This is a genuine optimisation target, not field performance or an all-page accessibility pass. Full hosted profiles are separate.

### Performance and retry follow-up

- The five largest homepage images now use responsive, locally hosted copies of the approved artwork. Chromium requested 99 KB at 390px/1× instead of 3.20 MB for those five files; 184 KB at 1440px/1×. Also checked 2× selection. The original assets are retained. Re-run Lighthouse on the candidate to measure the result, not infer a score from bytes.
- Independent isolated-backend rerun at `2b65eaa` passed all seven Chromium backend scenarios; an actual supplier private calendar entry survived reload with the calendar CDN blocked. Public visitors and customers were redirected from both supplier-account pages; the supplier received them.
- Mobile quote failure-before-commit and message failure-after-commit were tested end to end with synthetic accounts. The seller independently saw one stored message after retry. Quote failure *after* the backend has already committed remains an explicit duplicate-submission gap; do not equate it with the already-verified pre-commit retry.

The post-optimisation mobile Lighthouse sample at `e6e67a4` measured 1.77 MB transferred (down from 4.66 MB), simulated LCP 6.35 s (down from 9.93 s) and performance 77 (from 75). Accessibility/best-practices/SEO remained 100/96/92 in the single homepage fixture run. Remaining simulated LCP is still too slow to call the mobile performance work complete.

[Hosted browser + PostgreSQL acceptance](https://github.com/rhysllwydlewis/NowTrades/actions/runs/50028384119) passed at PR head `c4ddb7d` after fixing the article-shell cache-key assertion. Exact subsequent revisions still need their own check. An authenticated quote retry key is being connected through the browser and must be verified against committed-response loss before the duplicate-quote gate closes.

- Authenticated quote retries on an unchanged open form are now safe against response loss after commit. Actual mobile Chromium and disposable PostgreSQL verified the repeated key returned one quote ID and one supplier notification; independent backend test exercised eight simultaneous callers. Guest and reload-spanning deduplication, notification delivery after a process crash and real vendor delivery remain outside this result.
- Another six homepage category photos now transfer 33 KB combined at 1× instead of 1.11 MB, with native responsive copies and originals unchanged. The integrated tree passed all four viewport/density artwork browser fixtures. Do not extrapolate field performance or the final Lighthouse result from bytes.

### Six-agent follow-up

- Historical failing-suite rerun: at `b6d2b0e`, the same 75 suites that failed the first diagnostic produced **3,254 passing / 46 failing assertions** (48 green suites). This is not a new whole-repository result. The exact-head broad and coverage gates stay open.
- The integrated local Chromium checkpoint `0ac4815` passed **29 browser scenarios**, **12 Chromium scenarios against disposable PostgreSQL**, and **8 adapter tests**. A previous planner run stopped only while writing the screenshot because the temporary filesystem was full; it passed on rerun with artifacts on persistent scratch. The PostgreSQL tests confirmed fresh restore of a scoped synthetic export, not full production backups or recovery objectives.
- Verified a full browser password recovery using captured fixture mail, including successful sign-in and rejection of a used link. Mobile £0 listing editing now survives retry and persistence. Sold saved items no longer link users to an unavailable listing. Mobile customer navigation and real synthetic trade/profile and package details were exercised with no uncaught errors in those cases.
- Keyboard skip links now move focus to main content on all five tested signed-in screens. The public trade FAQ has usable keyword/topic filtering and a no-JavaScript fallback; standalone pages retain their favicon/app metadata. Date fallback and dynamic URL escaping in the active trade sitemap are covered separately.
- Local mobile Lighthouse at `b6d2b0e`, one homepage sample: **87 performance, 749 KB transferred, 4.02 s simulated LCP**. These local improvements are not a claim about hosted budgets, field performance, or full-site accessibility.
- [Hosted browser and PostgreSQL run](https://github.com/rhysllwydlewis/NowTrades/actions/runs/50029175306) passed at `d7975f55`. The current Render demo still serves `f7c8271` (prior #11 merge). It is not candidate staging evidence; no production was changed.

### Broad recheck and release tooling

- A full 16-shard Jest diagnostic on `9b6fe9f` (same source tree as PR `3625c2d`): **18,372 passed / 49 failed / 50 pending** across 893 distinct suites; 28 suites contained a failure. [Exact failing assertions](qa/9b6fe9f-jest-failures.tsv). Coverage was not collected in this diagnostic; neither global coverage nor the changed-code gate is waived. A subsequent rerun of the original 75 historically failing suites at `7716fae` reported **3 failed / 3,308 passed**. These are different scopes and commits, not a claim of three full-site failures.
- Retired wedding and AI planner contracts now keep their intended retirement and point towards real NowTrades projects and guides. Active trade category tests reject retired categories while keeping existing profile compatibility. Configured PostgreSQL failures do not split reads or writes into local JSON; truly offline storage is independently exercised.
- Marketplace photo removal persists on the owning listing and preserves newer photo references. A synthetic mobile browser verified real publish and removal. It does not delete the object or revoke existing public URLs. The browser also exercised the supplier website field: a bare domain becomes an HTTPS link, an email is rejected, and clearing removes the link.
- Release checks no longer default to EventFlow or report a missing registry response as clean. Local smoke verified expected HTTP security headers and public health endpoints; disconnected fixture readiness was reported as not ready. The subsequent scoped dependency update passed clean install, synthetic Redis job and an unchanged OpenAPI contract comparison. A fresh registry audit at `92d6ecc` reported **zero known production dependency findings**; that is not a security certification.
- [Exact hosted browser and PostgreSQL acceptance](https://github.com/rhysllwydlewis/NowTrades/actions/runs/50030697088) was green on `3625c2d`, including added password recovery, keyboard and detail journeys. Subsequent commits still require their own fresh run. The active hosted demo still tracks the prior integration and is not a candidate preview sign-off.

### Latest design and account follow-up

- A one-sample desktop Lighthouse sweep at `7716fae` covered six static-fixture pages. Performance ranged from 77 (marketplace) to 99 (homepage, pricing and trade guide); all six scored 96 for best practices and 100 for SEO. A heading-order issue on trade results and insufficient contrast on two guide links were then independently fixed in Chromium. The sampled guide action links measured 5.78:1 after the fix (previous 4.36:1); the test is not a WCAG conformance claim. Keep field performance and official multiple-run desktop/mobile checks separate.
- Customer signup now reserves the account before requesting mail, and it distinguishes a mail request accepted by the provider from test or skipped dispatch. Independent Chromium and disposable PostgreSQL verified normal signup and resend with a fixture outbox. Partner recovery uses route/UI fixture checks only; no external mail was sent. Cookie choice now restores focus for first-visit keyboard users without taking focus away from a control they reached.
- Independent mobile Chromium verified the Cardiff shortcut applies and clears an actual directory filter, not just a query string. Actual file input tests cover selecting the same local photo after removal, with only one chooser per keyboard or pointer action. The supplier detail checks exercise real approved synthetic packages and document every fingerprinted script in that module chain.

### PR #12 merge gate

- The next diagnostic completed the 222 previously unrun or new suites at `c0beb5a`: 4,340 passed, 6 failed and 12 skipped. The older interrupted 12-shard diagnostic at `863fd82` remains separately recorded (14,077 passing, 16 failing and 38 pending assertions). These are different snapshots; do not sum them as a clean full run.
- Targeted integration rerun at `edddbeb`: 11 previously failing suites and 210 assertions passed without rerunning the passing bulk suites. The earlier admin settings, false-save and homepage controls regressions were also reverified separately. The fixes strengthen functional assertions, correct stale asset expectations and align actual asset cache keys; they do not lower release gates.
- [DeepSource JavaScript](https://app.deepsource.com/gh/rhysllwydlewis/NowTrades/run/fb1f26db-35b2-46f7-9d2c-7e11cba59fe9/javascript/) is red on `c0beb5a`. It is a separate commit status from Actions. Its report recorded 254 introduced and 146 resolved findings, 22 marked Major and none Critical, with a warning that the parent branch can affect attribution. No analysis settings were changed. A green prior commit or a GitHub mergeability flag is not sign-off: only merge the exact final head into the integration/demo branch when all applicable statuses and relevant tests are green.

### Follow-up delivery order after PR #12

Work on a single follow-up PR at a time. Use six workstreams for implementation and review, with an independent verification pass by someone who did not author the relevant changes. Start each branch from the latest approved integration head; verify actual browser behaviour, relevant tests and every check on the exact head before merging into the verified non-production integration branch. Rerun failed tests after correcting the underlying problem; a green CI summary alone is not an acceptance test. Do not start the next implementation until the previous PR merges.

1. **Staging and rollback evidence:** verify the exact merged revision, isolated backing stores, noindex/no-store, representative synthetic role journeys, health and rollback.
2. **Customer dashboard:** verify quote → messages → project, budget and schedule, with empty, invalid, offline and save-recovery states; review mobile and desktop visual quality.
3. **Trade dashboard:** verify enquiry handling, listing and photo lifecycle, and calendar recovery without the external library; review role boundaries and layouts.
4. **Admin dashboard:** verify permission denial, moderation, audit trail and safe fixture exports; review clarity, responsive layout and keyboard access.
5. **Data migration and recovery:** rehearsal against isolated representative fixtures, reconcile records/owners, verify indexes, backup restore and operational limits.
6. **Legal and provider integrations:** confirm the real operator and legal copy; test authentication, email and payments in authorized sandboxes without enabling live services.
7. **Remaining public conversion and polish:** finish active route/asset and interaction evidence; fix legacy product copy, broken paths, accessibility and measured mobile performance.

Preserve verified work. Production promotion and irreversible deployment are outside this integration merge authority.

- The next published regression-fix head `b292a92` passed hosted browser/PostgreSQL, review, asset-version and conversion checks. DeepSource JavaScript still failed; the observed Major count fell from 22 to 15 and the seven fixed guide, marketplace and adapter findings were absent. The next startup patch validates supported PostgreSQL configuration and makes required database failure drain the listener and exit nonzero. Independently reproduced SIGINT and SIGTERM during synthetic rollback; each completed one cleanup and preserved exit code 1. A bounded last-resort stop is deliberately retained, not hidden. No claim of safety for every post-ready in-flight scheduler.
- The anonymous session state and Lighthouse fixture now reflect the same actual wire contract: an anonymous `/me` response is HTTP 200 with `user: null`. A missing marketplace fixture endpoint returned HTML instead of JSON and stalled the audit's idle phase. Focused local audits of the formerly stalled pages completed in 6.8–8.3 seconds without their old warnings. Hosted runs, thresholds, route lists and profiles are unchanged and must rerun on the new head.

### JavaScript analysis baseline

[The public DeepSource report for `57d98bd`](https://app.deepsource.com/gh/rhysllwydlewis/NowTrades/run/4aa161e8-5594-4a67-9ba1-d73240a8c63f/javascript/) lists 245 introduced and 147 resolved findings. The independently enumerated [finding register](qa/57d98bd-deepsource-findings.tsv) contains all 245 reported occurrences by file, rule and original line, including duplicates at the same line when the analyzer identified separate occurrences. DeepSource classifies them as 238 Minor, 7 Major and none Critical; 207 anti-pattern and 38 bug-risk labels do not mean 245 confirmed runtime defects. The seven Major findings in this report concern server shutdown and startup. The analyzer's warning about its parent-branch baseline is not permission to ignore findings or bypass the check.
