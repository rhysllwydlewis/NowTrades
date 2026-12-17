# NowTrades branding coverage and interaction register

This is the scoped release register against **staging**, not a claim that every control works or that production is ready. A template name, rendered route, verified click and verified persisted outcome are different kinds of evidence.

## Prior exact staging checkpoint

- Admin dashboard [PR #17](https://github.com/rhysllwydlewis/NowTrades/pull/17), exact checked head `2430015f73ee6f42fe77aa9fbabf23c0d53273ab`: all five applicable Actions workflows and all four analyzer contexts passed. The [acceptance logs](https://github.com/rhysllwydlewis/NowTrades/actions/runs/50082103320) recorded 22 Jest suites (1,974 tests), 67 public/synthetic Chromium cases, 45 hosted PostgreSQL Chromium cases, and 10 adapter tests. The 112 Chromium cases passed on their first attempts. Both hosted [Lighthouse profiles](https://github.com/rhysllwydlewis/NowTrades/actions/runs/50082103306) passed their configured budgets.
- The independent strict readiness verifier confirmed the isolated [Render staging readiness endpoint](https://nowtrades-demo.onrender.com/api/ready) served merged revision `8640c88567e51b72c67c303c0e84c8a9b03a62ab`. This is not a production deployment or evidence that later branding changes are live.

## Source inventory

On base `8640c885`, running `QA_DIR=test-results/nt-inventory node scripts/qa/inventory.cjs` on tracked files produced **197 HTML templates, 8,618 static control occurrences, 1,215 Express registration calls, and 596 public client/asset paths**. The inventory step in hosted staging saves `pages.tsv`, `controls.tsv`, `routes.tsv`, `dependencies.tsv` and the new per-family `coverage.tsv`.

| Source family | Baseline templates | Runtime scope and limit |
| --- | ---: | --- |
| Public shell candidates | 24 | Targeted canonical and brand checks; raw filenames do not prove clean URL mappings. |
| Article sources | 64 | Includes active and retained articles. Existing retirement case verifies selected historic redirects/410s; public sweep uses one active guide. |
| Community shells | 11 | Static and generated dispositions. Bare-shell redirect coverage is separate from community API CRUD. |
| Data-driven public detail shells | 6 | Dynamic detail/SEO acceptance is representative; inventory cannot count all real slugs. |
| Auth and account recovery | 4 | Synthetic sign-in, sign-out, verification and password recovery; no actual Google sign-in or provider delivery. |
| Customer and overview shells | 8 | Synthetic customer dashboard, draft, marketplace and planning journeys; not every data/error state. |
| Trade account shells | 4 | Synthetic enquiry handoff and calendar checks; customer email replies simulated, not externally sent. |
| Messaging entry/compatibility shells | 3 | Protected entry and cross-role synthetic conversation; not all realtime/notification states. |
| Admin shells | 26 | Authenticated overview, permissions, moderation, queue, modal and mobile fixture tests; not all admin tabs or controls. |
| Partner/newsletter shells | 7 | Candidate inventory only in this branding check. No payment or live subscriber actions. |
| Fallback/preview/compatibility candidates | 12 | Source files retained for different reasons and not assumed public or all retired. |
| Email templates | 26 | Generate/check and render with synthetic values; no email is sent and no client-inbox rendering is assumed. |
| Reusable fragments | 2 | Source inventory, not standalone routes. |

Neither the static control count nor the Express registration count measures unique reachable interactions. Registrations include middleware, route prefixes and mounted routers. The browser denominators likewise count only named test cases, not the proportion of the whole site. The older [visual/interaction report](nowtrades-independent.md) contains complete historical scope and limitations; it is not current-pass evidence.

## Local browser and email observations

A pre-integration branding worktree sweep using `scripts/qa/render.cjs` rendered the eight named public routes with HTTP 200 and no index fallback. Across the requested nine viewport widths (72 layout observations), it recorded zero measured horizontal overflows, uncaught page errors, local HTTP errors, or matches for the script’s legacy-copy heuristic. The sweep recorded 524 deduplicated per-route control observations, not 524 verified clicks. `scripts/qa/fragments.cjs` found exactly one target for each of `/#about`, `/#launch-section` and `/#request-quotes` and clicked the Marketplace terms link through to its specific heading. Browser evidence blocked external origins; these paths do not establish remote integrations or mobile hardware behaviour.

Email checkpoint `68907f0` passed all 191 generator, renderer and asset tests across three suites, with 26 local templates matching the generator. The separate no-send Chromium email artwork check exercised both light/dark colour preferences and blocked/loaded images. Real email clients and provider delivery remain explicitly unverified.

## Broader read-only fixture census

Start the loopback static fixture with node scripts/serve-static.js, then run node scripts/qa/brand-census.cjs with the same PORT and a QA_DIR. The crawler checks the fixture marker, then requests only its explicit URL-safe allowlist and tracked article slugs with no queries or redirects. It checks local referenced assets with HEAD, logs source routes, and writes three separate TSVs for pages, links and assets. It does not click buttons, submit a form, follow provider URLs or request auth-dependent, payment, confirmation or unsubscribe destinations.

The first local branding census returned **38 real HTML documents and 56 retired HTTP 410 routes** from 94 fixture requests. None fell into the index catch-all. All **163** sampled unique referenced local assets served as non-HTML. Of 43 unique local or legacy-host link targets, 30 mapped to tested HTML, nine were deliberately unrequested as private or role-dependent, one was a checkout path deliberately not requested, and two directory hubs (/categories and /locations) were verified separately through the actual isolated backend. At this checkpoint the remaining legacy-host link was in the Partner Programme eligibility text on /legal and legacy-name signals occurred on /data-rights, /legal, /privacy and /terms. This is historical observation before the owner-authorised legal-brand edit, not a current failure count.

The owner confirmed that NowTrades replaces EventFlow and VEXI remains the operator/technology group. The restored source at d94f6d4 passed the 94-route census again: zero retired-brand copy signals or old-host link targets and 163/163 declared assets served. The legal, privacy and terms titles and canonical URLs use NowTrades; data rights retains its intentional noindex. Chromium followed the visible data-rights Contact link to the first-party contact form without submitting it. Specific contact, delivery and policy facts are not verified by a brand change. The asset census checks declared HTML references and responsive image candidates, not all nested CSS URLs, visual quality or every scripted lazy state. Existing browser and stylesheet contracts remain separate.

## Representative checks and expected results

| ID | Surface / action | Expected | Observed or gate |
| --- | --- | --- | --- |
| BR-01 | Chromium opens home, join trade, guides, one active article, Community, directory, calendar and marketplace | Real fixture shell, not index fallback; expected title/heading and no retired brand in headings or visible old-site links; public canonical on supported shells | 8 local static browser cases; run again on the exact integrated candidate. Community source fixture has no rendered production canonical and is excluded from that assertion. |
| BR-02 | Isolated customer, trade and admin sign in and open their normal dashboards | Correct route, title and visible greeting, with no retired brand in headings | 3 local Chromium/PostgreSQL cases using disposable accounts. Role-denial and sign-out are covered elsewhere, not established by BR-02. |
| BR-03 | Community drawer keyboard navigation, retired shell compatibility, mobile/desktop rendered palette | Right destination or redirect; visible controls and expected painted roles | Existing focused specs remain gated. They are not a full WCAG audit or a count of every accessible control. |
| BR-04 | Admin opens moderation, cancels then confirms a seeded review; customer separately opens normal admin URL | Cancel does not write; confirm persists one approved review; non-admin sees ordinary forbidden redirect | Exact prior #17 hosted first-attempt pass; current candidate must rerun this same test. |
| BR-05 | Supplier presses Quotes, opens an owned request, reconnects; private calendar continues without external visual calendar | Stable reply intent on reconnect; own calendar data survives reload | Existing synthetic acceptance: provider reply acknowledgement mocked by design; private calendar uses genuine isolated persistence. |
| BR-06 | Generator checks email templates; ordinary renderer interpolates synthetic preview values | Byte-matching generated files, proper escaped content/CTA links and local asset contracts | Existing generator, template and asset Jests included in the staging gate. No SMTP call, delivery confirmation or client rendering claim. |

Still separate: untested dynamic records and integrations, comprehensive accessibility and runtime navigation, provider mailbox/delivery, production cutover, and independent confirmation of business contact and policy details. Existing verified brand evidence does not permit inventing legal details or repointing live policy contacts without an approved route.
