# Proposed NowTrades visual classification

Baseline: deployed commit 7c99ff46f47804beb06e928e511b3e964b3ebcaa. All proposals require approval. This does not change application assets or functionality.

## Registers

- [105 existing static assets](static-assets.csv)
- [163 public page templates](page-templates.csv)
- [Source and styling audit ZIP](https://github.com/rhysllwydlewis/NowTrades/actions/runs/49929772644/artifacts/17060625172)
- [Original artwork catalogue](https://github.com/rhysllwydlewis/NowTrades/actions/runs/49929578700/artifacts/17060850372)

## Shared and dynamic components

| Family | Proposal | Scope | Implementation constraint |
| --- | --- | --- | --- |
| Global visual identity | REPLACE | Main wordmark, square mark, social share, PWA, email and BIMI marks | One vector master; derive variants; no new identity rendered into UI screenshots. |
| Navigation layout, desktop | RECOLOUR / REPLACE | Header, login, sign up, desktop menus, active states, dropdowns | Keep interactive markup, accessibility and session state. Replace branding and event navigation labels. Use native HTML/CSS. |
| Mobile navigation and bottom bar | RECOLOUR / REPLACE | Mobile drawer, bottom navigation, badges, safe areas | Keep keyboard/touch behavior; proposed trades-specific navigation needs separate responsive design. |
| Footer and newsletter | RECOLOUR / REPLACE | Shared footer, legal links, social icons, subscription fields | Use HTML links and text; keep functional routes and unsubscribe behavior; update branding/terminology. |
| Generic interface icon geometry | KEEP / RECOLOUR | Search, location, arrows, menu, close, calendar, camera, user, notification, upload, delete, messaging | Retain semantic geometry. Recolour via currentColor or semantic token only where applicable. |
| Trade-category icon geometry | NEW / REPLACE | Plumbing, electrical, roofing, carpentry, decorating, heating, landscaping, tiling, handyman | Build consistent SVG set; do not reuse event-category icons by superficial resemblance. |
| Verification, tier, status and safety icons | KEEP / RECOLOUR | Verification badges, stars, locks, subscription tiers, warning/error/success indicators | Preserve semantics and status colours; only decorative brand tint changes. No false verification claims. |
| Seasonal art | KEEP / REVIEW | Seasonal SVG artwork and holiday accents | Keep genuine illustration colours and optional feature logic, review placement with new logo. |
| Assistant artwork and controls | KEEP / RECOLOUR | Jade avatar, launcher, close icon, notification badge | Keep character and control geometry; review brand backgrounds and all raster variants. |
| Charts and dashboards | KEEP / RECOLOUR | Chart series, KPI cards, status indicators and data visualization | Retain data mapping and semantic palette, adjust brand accent and neutral surfaces only. |
| Design tokens, backgrounds and surfaces | RECOLOUR | Primary/accent, decorative gradients, light/dark surfaces, link and focus colour | Role-based token mapping, contrast testing, not global replacement of every hex code. |
| Semantic colours and data colours | KEEP | Success, warning, error, informational, destructive and chart series | Keep distinctions unless accessibility tests require a specific adjustment. |
| Typography, spacing, elevation | KEEP / REVIEW | Existing Inter files, line heights, spacing, border radii and shadow system | Reuse working system; adjust only to match approved component layout. Preserve accessibility. |
| Photography and imagery | KEEP / REPLACE | City photos, category heroes, event photography, marketplace and guide images | Keep genuine relevant photos; replace event imagery; audit image rights and exact use; never recolour real imagery wholesale. |
| Supplier, package and listing media | KEEP / REPLACE | User-generated photos and logos vs fictional event demo placeholders | Preserve genuine user data. Replace only fictional/event-specific defaults; sample portraits must be clearly demo. |
| Email and system states | RECOLOUR / REPLACE | All 26 email templates, password, verification, offline and maintenance | Preserve deliverability, accessibility, transactional semantics and CTA destinations. |
| Legal and editorial | KEEP / REVIEW | Legal routes, articles, informational pages | Rebrand shared visuals; no automatic deletion or rewriting of legal content or event articles without scope decision. |
| QA evidence | REMOVE FROM PUBLIC / KEEP ARCHIVE | 13 public QA screenshots and 269 other visual documentation/test files | Archive public QA assets after dependency checks; retain non-public evidence and fixtures. |
| External media | REVIEW | 331 distinct external media path literals; article, marketplace, location and provider assets | Review actual destination, subject matter, licensing and active route; no mass deletion. |
| Unresolved tracked files | REVIEW | 26 static files without a literal source match | Not proven unused; verify generated references, fallbacks, manifest/protocol and archived use. |

## Proposed production asset requirements

The pixel sizes are proposed source artwork targets, not claimed existing resolution. Raster renders of entire page sections are reference mockups only, not final deployable photographs, logos or interactive UI. All photos must be new standalone artwork or approved originals, never upscaled screenshot crops. The list contains 32 work packages, some of which comprise multiple deliverables. Additional editorial and catalogue assets depend on agreed product scope.

| ID | Asset | Format | Target resolution | Notes |
| --- | --- | --- | --- | --- |
| N-001 | Primary wordmark, light background | SVG | Vector | One master horizontal NowTrades lockup |
| N-002 | Primary wordmark, dark background | SVG | Vector | Same mark; white/navy contrast variant |
| N-003 | Standalone N brand symbol | SVG | Vector | Approved geometry, scalable; derives favicon/PWA outputs |
| N-004 | Main hero photograph | WebP + high-res source | 2400×1600 target | Tradesperson beside branded van, no headings or buttons baked in |
| N-005 | Plumbing category photograph | WebP + high-res source | 1600×1000 target | Standalone photographic asset, no text, icon or overlay |
| N-006 | Electrical category photograph | WebP + high-res source | 1600×1000 target | Standalone photographic asset, no text, icon or overlay |
| N-007 | Roofing category photograph | WebP + high-res source | 1600×1000 target | Standalone photographic asset, no text, icon or overlay |
| N-008 | Carpentry category photograph | WebP + high-res source | 1600×1000 target | Standalone photographic asset, no text, icon or overlay |
| N-009 | Decorating category photograph | WebP + high-res source | 1600×1000 target | Standalone photographic asset, no text, icon or overlay |
| N-010 | Heating & Gas category photograph | WebP + high-res source | 1600×1000 target | Standalone photographic asset, no text, icon or overlay |
| N-011 | Landscaping category photograph | WebP + high-res source | 1600×1000 target | Standalone photographic asset, no text, icon or overlay |
| N-012 | Tiling category photograph | WebP + high-res source | 1600×1000 target | Standalone photographic asset, no text, icon or overlay |
| N-013 | Handyman category photograph | WebP + high-res source | 1600×1000 target | Standalone photographic asset, no text, icon or overlay |
| N-014 | Homeowner feature photograph | WebP + high-res source | 1200×1600 target | UK front door, vertical crop; no UI |
| N-015 | Tradesperson feature photograph | WebP + high-res source | 1200×1600 target | Toolbelt, vertical crop; no UI |
| N-016 | Recruitment photograph | WebP + high-res source | 2400×1200 target | Branded van on right; no text/buttons |
| N-017 | Job planning / FAQ photograph | WebP + high-res source | 1600×1000 target | UK property improvement planning |
| N-018 | Trade onboarding supporting photograph | WebP + high-res source | 1600×1000 target | Working tradesperson, authentic context; no UI |
| N-019 | Demo portrait — plumber | WebP | 1024×1024 target | Fictional demo profile only |
| N-020 | Demo portrait — electrician | WebP | 1024×1024 target | Fictional demo profile only |
| N-021 | Demo portrait — builder | WebP | 1024×1024 target | Fictional demo profile only |
| N-022 | Social sharing card | PNG/WebP | 1200×630 | Dedicated share card |
| N-023 | Trade category icon set | SVG | 9 vector icons minimum | Consistent strokes; standalone files or reusable SVG components |
| N-024 | Generic work/project placeholder | SVG | Vector | Replace event-package fallback; accessible neutral imagery |
| N-025 | Trade business placeholder | SVG | Vector | Replace event-specific supplier fallback; avoid fake business logos |
| N-026 | Property/service hero placeholder | SVG | Vector | Replace rustic venue fallback |
| N-027 | Additional trade category media | WebP/SVG | Scope dependent | Building, renovations, EV charging and other real taxonomy items; enumerate after category review |
| N-028 | Guide/editorial image library | WebP | Scope dependent | Map each retained or newly commissioned guide; do not replace every existing article blindly |
| N-029 | Marketplace category imagery | WebP | Scope dependent | Map trade-related listings/categories after product scope decision |
| N-030 | Mobile navigation and account templates | HTML/CSS/SVG | Responsive | Not raster assets; separate layouts for drawer, bottom bar and signed-in states |
| N-031 | Profile/card/empty-state design system | HTML/CSS/SVG | Responsive | Reusable, data-driven components; no fictional reviews on public production |
| N-032 | Email, favicon, PWA and brand export variants | SVG/PNG/ICO | Manifest and template-specific | Derived from approved master, not independently generated logos |

## Decision safeguards

- No deletion until references (including dynamic and email references), fallback paths, tests and deployment impact have been verified. Keep archived copies and Git history.
- Generic icons keep geometry; review each of the 555 distinct SVG markup variants by its role. The 2,359 colour literals and 1,157 token names are lexical inventories, not approved colour mappings. Individual colour/icon review and external media licensing remain outstanding.
- Database: retain badge and notification semantics; redesign event-category icons/hero data when taxonomy is approved; replace the three fictional supplier logos and default package-event imagery. Never invent verification or reviews; preserve real user media.
- Main and deployed branches remain unchanged; classify both homepage-integration/polish candidate files (nowtrades-hero.webp and nowtrades-icon.svg) as REVIEW against approved production masters.
- Live audit exceptions: eight public browser states remained rate-limited; live authenticated visuals and external upload storage are not independently verified. Local authenticated checks used fictional data. No production change approved.
