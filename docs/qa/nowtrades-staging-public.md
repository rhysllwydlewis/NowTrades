# NowTrades public staging HTTP evidence

## Hosted sample, 17 December 2026

Read-only, unauthenticated GET requests to [NowTrades Render demo](https://nowtrades-demo.onrender.com/), UTC 12:08:41–12:09:08. No cookies, account sign-in, writes, deployment actions or production traffic. These are hosted HTTP observations, not screenshots or browser interaction results.

At 12:07 the demo was reachable (200 and ready) but omitted a revision; matching a public asset shared by multiple commits could not pin the live server. At **12:08:41** the exact [readiness endpoint](https://nowtrades-demo.onrender.com/api/ready) returned **200**, `status: "ok"`, `mode: "public-isolated-demo"`, `database: "postgresql"`, `externalDatabase: true`, and `revision: "8014334e56ba50b9bf1449f4967cdf396ee335ba"`. This matches the merged integration head. It does not by itself verify rollback or readiness of later commits. Use the exact endpoint without a query string; the demo gateway handles that path before the application router.

| Hosted GET | Status | Robots response header | Cache-Control |
|---|---:|---|---|
| `/api/ready` | 200 | noindex, nofollow, noarchive | no-store |
| `/` | 200 | noindex, nofollow, noarchive | no-store, no-cache, must-revalidate, private |
| `/suppliers?location=Cardiff` | 200 | noindex, nofollow, noarchive | no-store, no-cache, must-revalidate, private |
| `/guides` | 200 | noindex, nofollow, noarchive | no-store, no-cache, must-revalidate, private |
| `/articles/choosing-a-tradesperson` | 200 | noindex, nofollow, noarchive | no-store, no-cache, must-revalidate, private |
| `/marketplace` | 200 | noindex, nofollow, noarchive | no-store, no-cache, must-revalidate, private |
| `/start` | 200 | noindex, nofollow, noarchive | no-store, no-cache, must-revalidate, private |
| `/faq` | 200 | noindex, nofollow, noarchive | no-store, no-cache, must-revalidate, private |
| `/auth` | 200 | noindex, nofollow, noarchive | no-store, no-cache, must-revalidate, private |
| `/community` | 200 | noindex, nofollow, noarchive | **public, max-age=60, stale-while-revalidate=300** |
| `/articles/wedding-venue-selection-guide` | 410 | noindex, nofollow, noarchive | no-store |
| `/robots.txt` | 200 | noindex, nofollow, noarchive | no-store |
| `/assets/js/config/canonical-base.js` | 200 | noindex, nofollow, noarchive | no-store |
| `/assets/js/pages/nowtrades-home.js?v=e5e73d8fc6e5` | 200 | noindex, nofollow, noarchive | public, max-age=604800, must-revalidate |

- Sampled public HTML had NowTrades or trade-specific titles. No element with an exact visible EventFlow label matched the sample check. That check does not cover rendered dynamic text or every page.
- The served canonical helper uses the preview's own origin. Robots permits the crawler to read public HTML, while the observed response headers explicitly exclude the sampled pages from indexing. Robots permissions alone are not an indexability test.
- The versioned home script's SHA-256 begins `e5e73d8fc6e5`, matching its URL cache key. Static asset caching is distinct from staging HTML caching.
- **Open: staging HTML is not uniformly no-store.** The anonymous Community response explicitly allows caching even though the preview gateway sets a default no-store. This sample shows an effective header difference, not disclosure of authenticated content or proof of cache reuse. If the preview must enforce no-store on all HTML, separately verify response precedence and add an HTTP regression before closing that requirement.
- No new public production readiness, rollback, signed-in journey or visual acceptance claim is made here.

## Local gateway regression for the cache gap

The follow-up preview launcher enforces the HTML cache policy when Node commits response headers, after the application has had a chance to set its defaults. This is preview-only; production response caching is unchanged. An isolated HTTP test reproduced the original Community headers and verified the replacement `Cache-Control: no-store`, plus `X-Robots-Tag: noindex, nofollow, noarchive` and `Referrer-Policy: no-referrer`. The test also covers explicit headers on retired HTML, no-store readiness and a cacheable static script. The new code has not been deployed, so the hosted Community result above remains the last observed state.
