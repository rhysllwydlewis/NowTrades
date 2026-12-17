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

### J08 P1 — seller enquiry fallback

When QuickCompose was unavailable, the inline composer treated conversation creation as successful message delivery. A second click could submit again while navigating. The fallback now checks the message API response, preserves input and the conversation on failure, and replaces rather than stacks its click handler. Share actions and catalogue retry use event listeners rather than inline scripts. Missing dates/conditions no longer appear as a current timestamp or "undefined".

Chromium fixture in e2e/nowtrades-listings.spec.js now opens the listing deep link and seller modal, returns a synthetic 503 to the first message, retries once in the same thread and checks the inbox redirect without a third send. Both listing tests passed. This does not verify the primary composer or actual delivery. A separate unit run found a baseline homepage Venues assertion in no-internal-supplier-query-links.test.js; escalated to CI workstream.

### J09 P1 — project timeline and budget; J10 P1 — legacy directory check

- Timeline always chose the first plan, reused unrelated browser data when the selected schedule was empty, and reported changes before PATCH confirmation. Re-rendering stacked handlers; the save button was outside the viewport on the baseline modal. Added an explicit picker and ?plan= selection, account-specific drafts only when no project exists, serialised API writes, retry status, trade activity types, stable IDs, scoped listeners and scrollable editing. Unattributed old browser data is left untouched.
- Chromium e2e/nowtrades-timeline.spec.js on synthetic API fixtures: selected second project, added inspection, rejected first save, retried, reloaded, edited quoted title, deleted once. Passed on 1280×720 and repeated at 320×600. Backend persistence, drag-and-drop and multi-tab edits not verified here.
- Corrected budget and timeline text. The legacy homepage check expected four retired categories; it now asserts the four corresponding quick trade searches in both templates. The budget title check still verifies branding and noindex. Targeted Jest: signed-in mobile quality, directory and budget suites 176/176; separate directory, page detection and marketplace messaging/dialog rerun 52/52 (overlapping coverage, do not sum).

### J11 P1 — retries after a lost send response

Independent review identified a duplicate risk if the server accepted a message but the client lost its response. Both quick and fallback composers now send a stable clientMessageId for unchanged text in the same conversation while that composer is mounted. Chromium verifies the key across two fallback attempts. The two listing scenarios passed; nine targeted quick compose and messaging unit checks passed. Backend deduplication is scoped to conversation, sender and ID; not a guarantee of exactly-once socket delivery or across reloads.

### J12 P1 — former list page and global search

The protected /guests URL now links to the plan's Project contacts section and offers existing owners their prior exports. The previous editor is not mounted. Its API and data are untouched. The old template is archived under tests/fixtures only; CSV and rendering regression tests run against the compatibility fixture and are not evidence of active product functionality. No separate seating page found.

Global keyboard search had displayed invented venue businesses. It now uses the trade directory, canonical profile links, actual customer tools, a controlled unavailable state and keyboard selection limited to visible results. In the local browser suite e2e/customer-guests-budget.spec.js, 13 checks passed: 6 current budget scenarios, 5 compatibility fixture scenarios, 1 transition/owner export link and 1 keyboard search/profile result. No private records read. Guest-manager Jest suite: 76 checks passed. Actual export downloads, authenticated server isolation and remote directory quality still require integrated checks.

### J13 P1 — quote journey and authenticated trade copy

The 375×720 Chromium homepage fixture used an approved trade with a linked synthetic owner. It opened Request a quote, verified empty-form rejection, submitted a repair enquiry, simulated HTTP 503, checked retained description, retried with the same recipient and verified the confirmation, focus restoration, clean re-open and Escape dismissal. No real enquiry or email was sent. Earlier attempts used an ownerless profile (correctly not offered a quote action) and checked a mounted but inert dialog by its bounding box rather than its CSS opacity, focus and inert state. The working scenario lives in e2e/nowtrades-quote.spec.js.

A separate review found Event-Flow copy in the authenticated trade onboarding, reply help and calendar. Replaced these prompts, event-based dashboard progress text, and the enquiry detail labels. Corrected the date assertion to match the intended preferred start date. Five Jest suites passed (70 tests); lint passed on these four modules. Actual delivery and supplier response remain unverified.

### Follow-up browser-to-database acceptance

| Priority | Journey | Resolution | Evidence | Not yet verified |
| --- | --- | --- | --- | --- |
| P1 | Selected-project notes and schedule | Added per-project notes via the existing project PATCH API. A failed notes write preserves the text, and the browser-only planner scratchpad remains separate and clearly labelled. | Mobile Chromium + disposable PostgreSQL: failed note write then successful retry, schedule create, correct project ID, unchanged second project, notes and schedule in a fresh authenticated context, edit visible on reload. | Server restart and simultaneous edits from separate tabs. |
| P1 | Supplier dashboard private calendar with unavailable third-party calendar script | Add button becomes active only when wired. If FullCalendar cannot load, show an accessible private-entry list with create, refresh and delete. Fixed undefined date formatter and the public-event creation button callback. | Mobile Chromium + disposable PostgreSQL with CDN route deliberately blocked: create via dashboard form, reload, open mobile calendar, assert API readback and rendered entry, then delete from the fallback list. | FullCalendar grid with CDN available, publishing/moderation in hosted preview. |
| P1 | Mobile quote and marketplace-message retry | Added end-to-end acceptance against isolated database and accounts. Quote card selection uses a deterministic featured-search fixture; sends, reads and in-app recipient alert use the backend. | A quote rejected before commit preserves the form and retries to one stored request and a supplier bell alert. A seller message whose successful response was interrupted retries the same ID; the seller reads exactly one stored message. Both Chromium paths passed at 375px. | This earlier evidence did not cover quote response loss after commit. See the follow-up below. Email, socket delivery, floating compose and reload-spanning retries were not validated. |

### Authenticated quote replay

The quote modal reuses a random UUID for unchanged retries by the same authenticated user in the open form. A changed form or a new intentional submission gets its own key; guest submissions remain keyless. The mobile browser regression now simulates both a rejection before writing and a lost response after a real write. It asserts the same key on all three attempts, one stored request ID and one supplier bell notification. Authentication and PostgreSQL use isolated fixtures; featured-card selection remains stubbed. This does not verify guest deduplication, retries after reloading or closing the form, or external mail delivery.

### Mobile listing lifecycle

Confirmed on the baseline that a free listing published correctly, but edit incorrectly populated a required blank price. The editor now preserves £0, does not enable writes before initialisation or after a failed edit load, and offers an in-place reload. The 375px Chromium journey published a free listing, exercised a temporary editor read failure and retry, updated its description without losing the price, verified the sold filter and database state, and deleted it. Disposable PostgreSQL backend browser suite: 10/10. Photo upload was not exercised by this case.

### Saved item after it sells

Reproduced with separate seller and buyer accounts. A listing saved from the public catalogue correctly opened its own detail modal, but after sale the saved card still offered a link to the now unavailable public detail. The saved card now shows Sold (or Unavailable for other inactive states), drops the unusable link, and keeps Remove Saved. Chromium at 375px verified save, correct detail, sale, new status, removal and persisted removal. Two targeted real-backend Chromium cases and two static marketplace cases passed.

### Marketplace photo removal

Reproduced successful mobile upload and guest image display, followed by a misleading editor success: removing a photo from the preview and saving left its public listing attachment unchanged. The editor now sends explicit removals; the existing owner-scoped API removes only exact matching references, preserves other photos added after the editor loaded, and does not physically delete files on edit. Mobile Chromium against disposable PostgreSQL verified image upload, decoded guest display, removal, preservation of a second uploaded photo and seller reload. Six focused Jest suites passed (47 tests). Provider storage and direct URL revocation after detachment are not covered.

### Retired AI planner handoff

The authenticated compatibility endpoint remains HTTP 410 and non-cacheable. It no longer sends people to EventFlow for an unsupported workflow: the response identifies the NowTrades planner and guides, and the signed-in project plan now links to both. Five route checks passed, and Chromium at 375px followed both live destinations after synthetic customer login. This does not reinstate the legacy AI planner or claim any chat provider integration.

### Trade profile website

A pasted email address in the website field was treated as a URL with a username and saved. The editor and server now reject user info/email-like values and malformed text; a bare domain still saves as its normalised HTTPS URL and the field uses a URL keyboard on mobile. Actual Chromium at 375px exercised focused invalid feedback, direct API rejection, saving a bare address, canonical HTTPS on public guest profile and seller reload, and removal of the public link after clearing. Both field/dashboard suites passed (79 checks). The synthetic website itself was not contacted.

### Marketplace photo picker

The historical test stopped before it reached the bubbling check because its copy of the editor omitted the real page’s load-retry button. It now executes the production HTML and keeps the exact pointer/keyboard click counts, with a repeated-key check added. Actual Chromium reproduced a separate defect: one click opened the picker correctly, but the native input retained the chosen path, so removing its preview did not prepare the input to detect selection of the same file again. The editor clears the native selection after copying the File objects, and ignores repeated key activation. At 375px, pointer, Enter and Space each opened exactly one chooser; one synthetic PNG was selected again after removing it each time and ultimately published against disposable PostgreSQL. Eleven targeted Jest assertions passed.

### Supplier profile readiness and asset chain

The trade dashboard rendered an enabled Edit profile button before its asynchronous load and event binding. It now disables that opener until the profile read succeeds and the handler is attached. Mobile Chromium verified this with the real profile request held pending, then reopened the editor and completed the website save/clear journey.

The public profile now fingerprints its trust script in both the normal HTML and fallback injector. The package entry, theme, base and owner imports and loaded profile styles all use the exact child content fingerprints. When changing a leaf, refresh its importer before recalculating the entry hash. Three focused suites passed (31 checks). Chromium at 390px against disposable PostgreSQL requested all six expected current script URLs, rendered the approved synthetic package card, and followed its canonical record route with no uncaught errors.

A failed initial profile read also keeps the opener disabled. The profile card’s Try again control now retries the profile read itself, not the unrelated dashboard summary. The 375px acceptance check holds the first GET, returns 503, verifies the editor remains unavailable, clicks Try again in place and completes the website edit after a real successful read. The focused supplier dashboard suite passed 66 checks.
