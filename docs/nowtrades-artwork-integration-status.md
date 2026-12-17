# NowTrades artwork integration — 17 December 2026

Target: isolated `nowtrades/production-artwork-integration` branch, based on the Render/Neon demo. Do not merge into the live deployment before acceptance.

## Verified
- Ten browser/application icon files replaced using the approved branch SVG mark geometry and palette. PNGs: 16, 32, 48, 96, 144, 180, 192, 512 and maskable 512. ICO embeds 16/32/48 images.
- Read back from GitHub: all nine PNGs and three embedded ICO images passed signature, dimensions, chunk CRC, stored-deflate and Adler checksum checks; maskable alpha is opaque.
- PWA manifest references valid icon sizes and NowTrades name. Three homepage variants link the manifest, SVG/ICO and Apple touch icon.
- Three homepage variants use NowTrades canonical metadata and hero WebP social preview. Hero WebP file signature verified; social platform rendering is not yet verified.
- Canonical helper corrected for static pages; demo script continues overriding origin to the Render demo and sending noindex headers.
- Customer dashboard static brand copy, supplier profile metadata, template directory copy corrected.
- 16/16 independent repository read-back checks passed. Standalone Node regression script added at `scripts/check-nowtrades-artwork.cjs`; full CI/browser execution remains a release gate.

## Outstanding
- Customer dashboard retains wedding website/RSVP feature and event-centric UI/JS; requires a functional product conversion, not deceptive relabeling.
- Start wizard, marketplace, public calendar still contain event-specific workflows/categories and metadata. Audit and adapt backend data contracts together with UI, keeping existing route compatibility.
- Review legal/privacy texts and business identity before rebranding them; do not mechanically rewrite contractual statements.
- Audit dynamic SEO routes, robots/sitemap, guide/article content, email templates, service worker/cache invalidation, remaining social imagery and other old branding.
- Verify all public and authenticated templates on a separate staging deployment, responsive dimensions, keyboard interaction, accessibility, links, network failures, real database read/write and messaging. Verify all artwork visually, including social previews and installed PWA.
- Run Node regression script and full CI; resolve failures before merge. No production deploy performed.

Commits: cbf5dfbb073d55f942f7274862c13441a73bd3d4 (icons); 6e7b3adad71404b4936f7fd8dec313d72805a0a4 (metadata and regression script).

## 17 December follow-up
- Marketplace UI, listing editor, category labels and create/update API now accept seven trade goods categories; legacy records remain compatible. Replaced wedding hero cards with local trade images and removed illustrative prices.
- Public calendar now offers trade event types and preserves legacy event types, with existing publisher approval checks unchanged.
- Replaced the event wizard at `/start` with a project form backed by the existing authenticated/CSRF-protected plans API. Draft restoration is session-scoped; saving requires explicit user action after sign-in. Removed the wedding card and RSVP call from customer dashboard and changed milestone and budget categories.
- Shared SEO helper and robots branding updated. Existing legal texts, old direct wedding routes, other legacy template copy, full site asset inventory integration, dynamic content review and browser/CI acceptance are still open. This is not production-ready.

## Whole-site audit follow-up
- 105 original asset rows: 40 changed, 32 retained, 13 public QA screenshots archived, 20 event-specific compatibility images archived but retained at their old paths for obsolete scripts/legacy data. Their proposed replacement remains outstanding; active marketplace fallback no longer uses those photos.
- 163 page templates: 96 changed, 67 unchanged (56 articles, 4 information/legal pages, 3 legacy planning pages and 4 other templates). Shared chrome was updated without silently rewriting contractual or editorial content.
- Native photo import: 12 assets meet proposed dimensions; hero and plumbing retain existing originals below target. Recruitment van already meets target. Existing hero is retained rather than replacing with unrelated stock. No upscaling claimed.
- Email exports and generated templates updated; production sender/domain/DNS and actual email delivery require separate verification before launch. No live email or production data used.
- New focused Playwright public-page and isolated MongoDB acceptance workflow added; full legacy CI remains a gate. Keep PR draft pending real results and remaining feature/content review.

## Acceptance and guide conversion — 17 December, morning
- Root cause of signed-out project draft loss: the central auth manager cleared all session storage on a 401. It now retains only the explicit tab-scoped project draft during an anonymous auth check. Explicit logout and forbidden responses still clear it.
- Corrected acceptance workflow to install the adapter dependencies and exercise disposable local PostgreSQL rather than a non-existent MongoDB backend. TLS remains required outside the tightly scoped loopback CI test database.
- GitHub Actions run 50014781996 (commit 31e6440): seven browser checks and two real PostgreSQL checks passed, including responsive public templates, search, draft restoration, actual project persistence and marketplace create/read/update/delete. Evidence: https://github.com/rhysllwydlewis/NowTrades/actions/runs/50014781996.
- Eight new trade guides, metadata, local artwork, search/filter catalogue and sitemap entries now replace event guides in NowTrades discovery. The 56 original catalogue entries remain archived and their former article routes now return 410/noindex on the NowTrades branch rather than misrepresenting their content. Added guide navigation, image and archive-boundary browser acceptance tests; these require a fresh run.
- Remaining launch blockers: 20 old compatibility images (archived but still retained under historic paths), hero and plumbing source resolution below target, other legacy planning pages and admin/dynamic content, legal/business identity review, full browser matrix and legacy CI, production PostgreSQL design/migration, integrations and live deployment. This is not a production readiness claim.

## Responsive sources and public trade discovery | 17 December 2026

Base f7c8271, public fixes 61a9ce2 and 5d5d2b9 (branch dot-nt/brand). The supplied NowTrades consolidated review ZIP was matched against its SHA-256 manifest, not resampled. The active 960 × 600 plumbing photo exactly matches the review's 960px variant. The original 1536 × 960 WebP shows a sink trap, not the unrelated rejected doorknob from the later photo set. The 1774 × 887 primary hero is identical to the review's full WebP and the PNG source is also only 1774 × 887. Keep that composition pending a genuinely larger original rather than upscale or substitute a different scene.

| Public asset in assets/nowtrades | Native size | Bytes | Decision |
|---|---:|---:|---|
| hero-primary-640.webp | 640 × 320 | 25,554 | Mobile picture, smallest source |
| hero-primary-960.webp | 960 × 480 | 49,450 | Mobile picture, medium source |
| hero-primary.webp | 1774 × 887 | 157,720 | Desktop background and high-density mobile |
| plumbing-640.webp | 640 × 400 | 41,302 | Category background at 1× |
| plumbing.webp | 960 × 600 | 76,284 | 2×, fallback and marketplace |
| plumbing-1536.webp | 1536 × 960 | 229,624 | Original supplied image at 3× |

Chromium, local static entry point, external requests blocked: 320px/1× and 390px/2× requested the small and medium pairs respectively. 430px/3× requested both full versions. 768, 1440 and 1920px at 1× requested only the full hero and smallest plumbing image. No duplicate hero request or document overflow observed. Not an external CDN or Lighthouse result. Hero design Jest suite: 14 passed, now covering the live three variants rather than expecting the retired wedding collage.

| Priority | Public surface | Finding and disposition | Verification |
|---|---|---|---|
| P1 | Trade discovery | Five quick filters were not valid trade options. Replaced labels, icons and choices; corrected project CTA, FAQ schema, guide links and map query. | Chromium selected all 10 matching dropdown values. Submitted SW1A 1AA and checked the generated map query; external map rendering not tested. |
| P1 | Marketing / pricing | Wedding disciplines and legacy authenticated customer notice, partner copy and old support address. Replaced with project language and a contact link. | Public pricing, partner, contact and support opened in Chromium. No paid operations exercised. |
| P1 | Community | Public hero had unsupported social proof. Replaced hero, generator, stage labels, metadata, trade categories and project filters while retaining stored eventType keys. | Community, guide metadata and SEO helper: 869 passed across 18 suites with isolated fixtures. Existing records not migrated. |
| P1 | Existing records | Existing operator categories and legacy discussions need an approved data migration before using an existing database. New seeds do not overwrite operator changes. | Open. Review and map or archive records in staging with an authorised backup first. |
| P1 | Operator wording | Community guidelines and partner terms include legacy contractual references. | Open. Verify contracting identity and policies with the operator before editing or launch. |

### Dynamic search and location follow-up

Fixed NowTrades canonical origins, generated titles and fallback descriptions for trade profiles, packages, public trade events, city pages and city × category combinations. Retained internal route IDs and social image compatibility path; changed image revision to the active v6. Corrected brand container heights to fit the 458.03:96 logo artwork without relying on the previous teal logo filter. Targeted Jest assertions passed for 327 cases in 12 suites (including the 14 hero tests above). This and the earlier focused Jest selections do not establish overall suite success: the repository-wide coverage thresholds are unmet on filtered runs. No threshold or test configuration changed. Complete integrated suite remains the gate.

### Home feature transfers

The homepage now uses WebP derivatives of five approved photos, with no source crops or modifications. Originally these requests totalled 3,198,356 bytes. Chromium selected 99,346 bytes for 390px at 1×, 306,730 bytes for 390px at 2×, 183,798 bytes for 1440px at 1×, and 439,572 bytes for 1440px at 2×. No original of these five was requested in the local static run. Other uses of the original artwork are unchanged.

Second homepage pass: six remaining large category photos fell from 1,110,240 bytes to 32,636 at 1× and 85,066 at 2×. All original crops, current card overlays and non-home consumers are preserved. Plumbing already has density-aware imagery, so those references were left unchanged.
