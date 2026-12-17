# NowTrades regression diagnostic: a8144ae

**Historical snapshot, not release sign-off.** Commit `a8144ae77ca2047ece84a43424e80c29384fa093`, 17 December 2026. Isolated checkout stayed unchanged throughout. Every shard finished. No test process crashed in this diagnostic.

| Result | Passed | Failed | Pending | Total |
|---|---:|---:|---:|---:|
| Unique suites | 806 | 75 | 7 | 888 |
| Tests | 18,165 | 193 | 50 | 18,408 |

[Each failed assertion and its follow-up](nowtrades-jest-a8144ae.tsv). Triage describes what failed **at the snapshot**, not the result after subsequent commits. Neither a legacy assertion nor a machine-specific issue counts as passing. Unconfirmed includes mixed signals needing reproduction. Follow-up IDs identify the source commits before cherry-picking.

## Reproduction and limits

Node 22.23.1, test mode, email disabled, synthetic test data. Clean install hit a Chromium CDN failure and the install retry was killed; this diagnostic reused the integration workspace's available dependencies (not proof of a clean lockfile install). The local proxy also emitted Node warnings to stderr. A single full-coverage baseline run on an earlier revision was killed, so this diagnostic bounded memory by using one process per shard, without collecting coverage. The full coverage gate remains required and unchanged.

```sh
export CI=true NODE_ENV=test EMAIL_ENABLED=false HUSKY=0
status=0
for shard in $(seq 1 16); do
  node_modules/.bin/jest --runInBand --coverage=false --shard="$shard/16" --json --outputFile="../jest-$shard.json" || status=1
done
exit "$status"
```

## Suite register

| Shard | Suite | Failed | Initial triage | Next action |
|---:|---|---:|---|---|
| 1 | `tests/integration/funnel-features.test.js` | 1 | Legacy expectation | Quote contract now requires work details and registered recipients; rejects over ten, rather than silently truncating. Follow-up bc4113b. |
| 1 | `tests/unit/budget-page.test.js` | 1 | Legacy expectation | Verify the NowTrades title, brand or destination against the intended page and canonical origin. |
| 1 | `tests/unit/canonical-host-redirect.test.js` | 3 | Unconfirmed | Retest canonical, www, protocol and query preservation with current host configuration. |
| 1 | `tests/unit/mop-up-audit.test.js` | 6 | Active defect | Three trades missing from both public calendar controls; old event category count and HTML syntax assumptions also drifted. Check all four submitted option sets. Follow-up bc4113b. |
| 1 | `tests/unit/package-detail-image-fix.test.js` | 1 | Legacy expectation | Verify the NowTrades title, brand or destination against the intended page and canonical origin. |
| 2 | `tests/unit/gated-links-nofollow.test.js` | 1 | Active defect | The budget article linked to a gated page without nofollow. Follow-up bc4113b. |
| 2 | `tests/unit/sitemap.test.js` | 1 | Legacy expectation | Historic inventory threshold is not the active trade-guide manifest. Match every intended live route and confirm legacy redirects. |
| 2 | `tests/unit/supplier-enquiry-notifier.test.js` | 2 | Legacy expectation | Quote contract now requires work details and registered recipients; rejects over ten, rather than silently truncating. Follow-up bc4113b. |
| 3 | `tests/integration/jadeassist-launcher-behaviour.test.js` | 1 | Unconfirmed | Check subprocess exit codes and stderr independently on a clean runner. Local Node proxy warnings pollute stderr; do not suppress assertion failures. |
| 3 | `tests/unit/homepage-image-renditions.test.js` | 1 | Unconfirmed | Check subprocess exit codes and stderr independently on a clean runner. Local Node proxy warnings pollute stderr; do not suppress assertion failures. |
| 3 | `tests/unit/public-html-head.test.js` | 2 | Unconfirmed | Confirm favicon, manifest and Apple icons in the rendered head, allowing only intentional version queries. |
| 4 | `tests/unit/backend-e2e-quarantine-retirement.test.js` | 1 | Active defect | Backend role spec omitted from blocking classification. Follow-up bc4113b; rerun all three checks. |
| 4 | `tests/unit/home-mobile-signup.test.js` | 1 | Unconfirmed | Check subprocess exit codes and stderr independently on a clean runner. Local Node proxy warnings pollute stderr; do not suppress assertion failures. |
| 5 | `tests/integration/home-v3-concept-render.test.js` | 6 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 5 | `tests/integration/supplier-profile-photo-active-routes.test.js` | 1 | Legacy expectation | Old namespace, supplier copy or retired category used in fixture. Follow-up 8da63fb. |
| 5 | `tests/unit/article-review-automation.test.js` | 1 | Unconfirmed | Compare live guide catalogue, sitemap and metadata; verify article dates, route warmup and legacy retirements. |
| 5 | `tests/unit/community-shell-generator.test.js` | 2 | Active defect | Committed pages drift from community generator. Review the generated diff before updating pages and rerun check mode. |
| 5 | `tests/unit/faq-page-regressions.test.js` | 1 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 5 | `tests/unit/homepage-flow.test.js` | 9 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 5 | `tests/unit/supplier-dashboard-fixes.test.js` | 1 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 6 | `tests/integration/admin-locations-api.test.js` | 1 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 6 | `tests/integration/supplier-profile-save.test.js` | 1 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 6 | `tests/unit/backend-suite-classification.test.js` | 1 | Active defect | Backend role spec omitted from blocking classification. Follow-up bc4113b; rerun all three checks. |
| 6 | `tests/unit/current-state-hardening.test.js` | 1 | Active defect | Backend role spec omitted from blocking classification. Follow-up bc4113b; rerun all three checks. |
| 6 | `tests/unit/homepage-guidance.test.js` | 3 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 6 | `tests/unit/skeleton-loader-surface-compatibility.test.js` | 1 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 7 | `tests/unit/aria-hidden-focus.test.js` | 2 | Legacy expectation | Old fixtures or removed control assertions. Verify the corresponding trade, price, focus or ingestion path. Follow-up 7252a57. |
| 7 | `tests/unit/guides-seo-ux.test.js` | 4 | Unconfirmed | Compare live guide catalogue, sitemap and metadata; verify article dates, route warmup and legacy retirements. |
| 7 | `tests/unit/hero-collage-module.test.js` | 1 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 7 | `tests/unit/launch-polish-home-planner.test.js` | 6 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 7 | `tests/unit/navbar-auth-hint.test.js` | 1 | Active defect | Versioned navbar references differ. Compare all page and generator references; verify loaded assets before republishing. |
| 7 | `tests/unit/service-worker-image-cache.test.js` | 1 | Legacy expectation | Old namespace, supplier copy or retired category used in fixture. Follow-up 8da63fb. |
| 8 | `tests/integration/locations-category-pages.test.js` | 1 | Legacy expectation | Old namespace, supplier copy or retired category used in fixture. Follow-up 8da63fb. |
| 8 | `tests/integration/mongodb-admin-integration.test.js` | 1 | Legacy expectation | Expects fallback writes on configured database failure. Check fail-closed behaviour and isolation; never introduce silent fallback. |
| 8 | `tests/unit/homepage-lower-photo-renditions.test.js` | 1 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 8 | `tests/unit/package-price-guard.test.js` | 1 | Unconfirmed | Demo updates package metadata but price literals are for marketplace fixtures. Review collection-specific guard and assert every real price writer. |
| 8 | `tests/unit/sitemap-guides.test.js` | 1 | Unconfirmed | Compare live guide catalogue, sitemap and metadata; verify article dates, route warmup and legacy retirements. |
| 9 | `tests/integration/ai-plan-route.test.js` | 1 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 9 | `tests/unit/auth-signup-layout.test.js` | 2 | Unconfirmed | Check actual sign-up entry points, account type selection and labels with a browser. |
| 9 | `tests/unit/home-v2-hero-parity.test.js` | 8 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 9 | `tests/unit/template-renderer-public-sanitizer.test.js` | 1 | Unconfirmed | Inspect rendered responses, cache policy and anonymous data handling separately from retired variant markers. |
| 9 | `tests/unit/wedding-widget-contract.test.js` | 1 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 10 | `tests/integration/static-files.test.js` | 1 | Legacy expectation | Verify the NowTrades title, brand or destination against the intended page and canonical origin. |
| 10 | `tests/unit/hero-collage-media-economy.test.js` | 12 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 10 | `tests/unit/test-audit-script.test.js` | 1 | Unconfirmed | Check subprocess exit codes and stderr independently on a clean runner. Local Node proxy warnings pollute stderr; do not suppress assertion failures. |
| 11 | `tests/unit/lockfile-consistency.test.js` | 2 | Unconfirmed | Check subprocess exit codes and stderr independently on a clean runner. Local Node proxy warnings pollute stderr; do not suppress assertion failures. |
| 11 | `tests/unit/public-build-meta.test.js` | 2 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 11 | `tests/unit/supplier-routes-followup.test.js` | 1 | Legacy expectation | Old namespace, supplier copy or retired category used in fixture. Follow-up 8da63fb. |
| 12 | `tests/integration/anonymous-public-render-path.test.js` | 5 | Unconfirmed | Inspect rendered responses, cache policy and anonymous data handling separately from retired variant markers. |
| 12 | `tests/integration/home-wedding-showcase-render-path.test.js` | 1 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 12 | `tests/unit/home-v3-concept.test.js` | 2 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 12 | `tests/unit/location-category-auto-publish.test.js` | 2 | Legacy expectation | Old namespace, supplier copy or retired category used in fixture. Follow-up 8da63fb. |
| 12 | `tests/unit/service-worker.test.js` | 2 | Unconfirmed | Verify whether the prompt is intentionally suppressed, then test install and dismissal on supported pages. |
| 13 | `tests/unit/admin-partner-route.test.js` | 1 | Legacy expectation | Verify the NowTrades title, brand or destination against the intended page and canonical origin. |
| 13 | `tests/unit/css-minify.test.js` | 1 | Active defect | Project sheet was already compressed; three stylesheets used off-scale typography. Follow-up 6fe1217; verify minification and responsive layouts. |
| 13 | `tests/unit/dashboard-keyboard-a11y.test.js` | 2 | Legacy expectation | Old fixtures or removed control assertions. Verify the corresponding trade, price, focus or ingestion path. Follow-up 7252a57. |
| 13 | `tests/unit/hero-collage-mobile-video-guardrail.test.js` | 2 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 13 | `tests/unit/llms-txt.test.js` | 1 | Legacy expectation | Verify the NowTrades title, brand or destination against the intended page and canonical origin. |
| 13 | `tests/unit/location-navigation-discovery.test.js` | 1 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 13 | `tests/unit/signup-popup-ui.test.js` | 1 | Unconfirmed | Check actual sign-up entry points, account type selection and labels with a browser. |
| 13 | `tests/unit/supplier-profile-owner-edit-category-sync.test.js` | 1 | Legacy expectation | Old fixtures or removed control assertions. Verify the corresponding trade, price, focus or ingestion path. Follow-up 7252a57. |
| 13 | `tests/unit/type-scale.test.js` | 4 | Active defect | Project sheet was already compressed; three stylesheets used off-scale typography. Follow-up 6fe1217; verify minification and responsive layouts. |
| 14 | `tests/unit/no-internal-supplier-query-links.test.js` | 1 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 14 | `tests/unit/package-placeholder-consistency.test.js` | 1 | Unconfirmed | Reproduce against current integration and compare live behaviour with this assertion before changing either. |
| 14 | `tests/unit/premium-articles-invariants.test.js` | 37 | Legacy expectation | Test strips previous canonical origin and assumes all historical articles are active. Verify redirect/retirement inventory separately; check current manifest and public metadata. |
| 14 | `tests/unit/search-package-price-order.test.js` | 4 | Legacy expectation | Old fixtures or removed control assertions. Verify the corresponding trade, price, focus or ingestion path. Follow-up 7252a57. |
| 14 | `tests/unit/supplier-venue-category-validation.test.js` | 5 | Legacy expectation | Assert current trade eligibility and preserve safe migration of legacy fields. |
| 14 | `tests/unit/template-renderer-homepage-versions.test.js` | 1 | Unconfirmed | Inspect rendered responses, cache policy and anonymous data handling separately from retired variant markers. |
| 15 | `tests/integration/supplier-bot-pilot-ingestion-route.test.js` | 3 | Legacy expectation | Old fixtures or removed control assertions. Verify the corresponding trade, price, focus or ingestion path. Follow-up 7252a57. |
| 15 | `tests/integration/supplier-bot-public-unclaimed-ingestion-route.test.js` | 4 | Legacy expectation | Old fixtures or removed control assertions. Verify the corresponding trade, price, focus or ingestion path. Follow-up 7252a57. |
| 15 | `tests/unit/catalog-api.test.js` | 2 | Legacy expectation | Assert current trade eligibility and preserve safe migration of legacy fields. |
| 15 | `tests/unit/home-init-marketplace-thumbnails.test.js` | 1 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 16 | `tests/unit/homepage-approved-lower.test.js` | 2 | Legacy expectation | Targets prior homepage or wedding controls. Assert retirement and the actual replacement journey, responsive artwork and asset loading. |
| 16 | `tests/unit/supplier-theme-core.test.js` | 1 | Active defect | Trade-specific automatic profile themes missing. Verify editor and public CSS parity. Follow-up 7252a57. |
| 16 | `tests/unit/trust-copy-integrity.test.js` | 2 | Unconfirmed | Compare the accessible label and notification eligibility wording with actual behaviour. |
