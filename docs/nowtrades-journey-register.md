# Customer and trade interaction register

Scope: journeys workstream on dot-nt/journeys (f7c8271 base; marketplace and packages 2cf173c, planner changes in this register's commit). These results describe isolated development checks, not deployment, full backend or release approval.

|ID / priority|Page and intended interaction|Observed defect|Resolution and evidence|
|---|---|---|---|
|J01 P1|My listings → Saved Items → View in Marketplace|All cards went to the catalogue regardless of selected item.|Encoded listing-specific deep link. Synthetic browser check verifies href; actual destination modal still needs integrated testing.|
|J02 P1|My listings → Saved Items → Remove; retry failed API|Inline actions blocked under strict script policy. An early 503 looked like an empty list when switching tabs.|Delegated actions, scoped errors, session token fallback. Chromium test covers failure, retry, remove and empty state with mocked writes.|
|J03 P1|Listing create, edit, mark sold, delete, save|Write requests could submit blank CSRF headers; stale share branding.|Fetch tokens if missing and encode links. Not all writes tested end to end.|
|J04 P1|Trade dashboard → package editor → select work types|Wedding types offered and enforced in client and API. Existing unchecked selections leaked between edits.|Trade work types in editor and discovery API, legacy API input retained. Integration test checks server/form agreement. Updated supplier browser selector; full supplier publication pending.|
|J05 P1|Customer plan → budget, contacts, tasks, schedule, notes|One unowned browser key shared across logins. Budget edits re-entered planner, leaving duplicate handlers. Guest and wedding prompts.|Scope new drafts to user ID, leave old data untouched without automatic attribution, and refresh budget only. Chromium fixture fills, checks, saves, reloads and switches simulated accounts. Browser-only drafts explicitly labelled. Not proof of server persistence.|
|J06 P1|Plan → download, print, message|No connected handlers, redundant add-to-plan control on shortlisted cards and retired AI UI.|CSV download checked including formula-safe text. Browser print and inbox link wired, not bulk messaging. Print output and authenticated inbox pending.|
|J07 P2|Plan → use rows on small screens|320px screenshot showed clipped Remove buttons despite no page overflow.|Stacked labelled rows; Chromium checks viewport overflow and action boundaries at 320, 375, 390, 430, 768, 1024, 1280, 1440, 1920. Playwright captures 320, 768 and 1440 screenshots.|

## Development evidence

- Playwright: e2e/nowtrades-listings.spec.js and e2e/nowtrades-plan.spec.js, both passed on local Chromium with static assets and synthetic API fixtures. The planner fixture loads the packaged Socket.IO client because the static server returned HTML at its script path. No live sockets or customer records used.
- Targeted Jest at 2cf173c: 290 passed, 5 already skipped (marketplace-peer-to-peer-messaging.test.js conditional on absent routes/threads.js). Used test-only local acceptance settings, no production connection. Includes supplier dashboard, supplier packages, marketplace-* and my-marketplace-listings unit suites and me-packages-read-only integration. The first unconfigured run failed while importing the PostgreSQL adapter; correcting test environment configuration did not change the assertions.
- Sign-off outstanding: actual backend and restarts, other planning surfaces, trade publication, messaging and quotes, calendar permissions, independent integration on final commit, all hosted checks and staging.
