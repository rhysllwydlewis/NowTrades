# NowTrades homepage integration

Homepage variants share the same responsive markup, current-origin links, EventFlow authentication/nav, category registry and quote modal. No sample reviews or fictional tradespeople. Direct quote requests use the existing persisted quote flow; this is not a public jobs board. Featured records come from /api/v2/search/suppliers and must have valid server-supplied publicProfilePath. Categories are registered in model, browser registry, supplier form and empty-database seed. New categories require an isolated empty database; do not run old EventFlow data migration against production.

## Release blockers

- Provision separate database, auth secrets, email sender, OAuth, Stripe, upload storage, analytics and deployment. Review copied CI and deployment config; do not connect EventFlow production credentials.
- Complete rebranding of all remaining destination pages, legal copy, SEO, category-specific rules, admin and supplier registration, email templates, pricing and seed demo fixtures. Remove event-specific test expectations, wedding pages and feature flags.
- Public job posting is not implemented by EventFlow's directed quotes API. Homepage uses Request Quotes instead of promising a job board.
- Replace illustrative hero and category art with approved photographic assets matching the render. Social links remain absent until real accounts exist.
- Run full CI and browser E2E against an isolated staging environment; verify actual registration, search, postcode matching, notifications, quote persistence and email deliveries.
- No production deployment or live customer-data migration from this branch.

## QA pass 2

- Explicit quote controls are constrained to owned, approved and non-test trade listings; server verifies recipients and ignores client-supplied business names. Request fields are bounded; secure request preparation retries token acquisition. Search excludes legacy/non-trade and test listings. Inherited Google Ads tag is disabled. Demo seeding defaults off and is blocked in production. Confirm new NowTrades mailboxes and separate business/legal settings before launch.
- This branch remains staging-only until the full inherited suite is adapted and browser/database acceptance checks pass. The 25-mile radius is a deliberate default and is visible to users.

- Added error/retry and mobile navigation browser tests, native SVG category artwork, real-owner gating in directory cards and protection from legacy preview CSS injection.

- Replaced the old wedding-specific trade onboarding and FAQ pages with real NowTrades journeys; updated directory and contact copy. The category directory now displays every registered category, even at launch with no listings. Existing per-category noindex rules remain in place. Pricing remains inherited and must not be enabled for transactions until independent Stripe setup and commercial review. The original EventFlow legal templates and all remaining destination pages still require launch review.

- Postcode resolution now fails closed rather than showing misleading nationwide matches; the directory provides a specific recovery message. Featured trade cards use actual profile photography with initials fallback. Quote recipients with missing or blocked owner accounts are rejected. Deep links to trust disclosures now open their content.

## Responsive and click-target completion pass

- Added locally hosted photographic hero crop extracted from the approved render; source asset is 340×306 WebP, so a higher-resolution production asset remains desirable for large displays. Mobile now retains the photo.
- Refined intrinsic sizing, tablet breakpoints, touch targets, footer spacing, quote dialog sizing and narrow-screen layout.
- Added a dedicated browser QA workflow with 17 viewport widths (320–2560 CSS pixels), actionability checks, representative full-page screenshots, category mapping, cookie preferences, quote submission/reopening with mocked API, and same-origin href validation. This is browser/static acceptance coverage, not evidence of live database writes, payment or email delivery. The existing backend and security workflows remain required.
- Removed the inherited unsupported claim of 24–48 hour quote response times.

- Fixed the specific accessible-name mismatches reported by axe-core in the prior visual workflow: decorative brand mark no longer conflicts with a redundant link label; mobile navigation text and accessible labels now consistently describe trades, quotes and categories across the main destination pages. Prior visual workflow also flagged marketplace screenshot differences, which are outside the homepage redesign; those have not been accepted or suppressed.

- First dedicated Chromium run: 9/10 tests passed. The responsive test exposed a late-appearing consent dialog and sticky header intercepting clicks. Corrected consent setup to wait for an explicit saved choice, scroll-position handling, and scroll padding; added a 320×568 small-phone check. The full 17-width matrix still needs a clean rerun on the amended commit.

## Post-merge homepage polish

- Previous dedicated Chromium job 49896690411: all 10 tests passed, including all 17 widths. This confirms static browser journeys, not live backend delivery. Previous Mongo-backed jobs failed during Docker Hub authentication/rate-limit setup, before application tests ran.
- Added location-aware quick trade searches, normalised compact postcodes, direct review links, deduplicated featured results, useful empty and loading states, neutral category card treatments and footer navigation. Removed unsupported promise of getting more work. The original hero crop is still low resolution.
- Quote modal now guards in-flight submission and duplicate opens, preserves form on failure, displays errors as text instead of HTML, bounds network waits, and restores previous scrolling state. New browser tests cover those cases. New PR tests must run before signoff.

## CI infrastructure repair

The latest homepage browser suite passed all 13 tests (run 49898172266). Backend E2E failed before checkout/test execution because the third-party MongoDB Docker action could not authenticate with Docker Hub (401/429). The three workflows now use the existing mongodb-memory-server dependency to provision a real MongoDB 7.0.24 single-node replica set on the runner, check for an elected primary, and fail loudly if setup fails. Replica-set transaction tests retain a real Redis instance, started locally rather than pulled through Docker Hub. No tests have been removed or marked optional. DeepSource JavaScript reported a blocking issue without exposing the underlying finding via GitHub; this remains unresolved until a new analysis or detailed report is available.

DeepSource inline review exposed a misleading negative assignment and a complexity score of 26 in submitRequest, plus string concatenation warnings. Refactored the quote request into focused methods, corrected assignment formatting and template literals. Codex noted unconditional AbortSignal.timeout could break older browsers: replaced it with an AbortController-based timeout that covers response body reads and always clears its timer. Added a regression test for CSRF acquisition and submission without AbortSignal.timeout. All original test gates remain enabled.

### Targeted failure repair

The latest Mongo replica-set transaction job passed. Corrected the three ESLint eqeqeq failures in quote validation, the new DeepSource findings and CodeQL's insecure temporary-file warning in the Mongo setup helper. Added Jest interoperability for PDFKit/fontkit's ESM dependencies, retaining real PDF tests. A targeted CI diagnostic job runs formatting and the failed suites and emits the formatting patch for review; existing gates are unchanged. GitHub's dependency-review API returns 403 and requires repository dependency-graph access, not a code-level suppression.

The invalid Jest configuration was corrected and parsed successfully. The next diagnostic run isolated an `import.meta.url` incompatibility in unicode-properties; native PDF generation under Node 22 passed. Jest now delegates PDFKit to the real Node module loader instead of attempting to transform its dependency graph. A regression test renders a real PDF through that bridge. The formatter's exact reported diff has been committed; no application tests were disabled.
