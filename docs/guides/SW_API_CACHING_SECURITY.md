# NowTrades offline and private data

The service worker never stores or replays API photos, account uploads, customer pages, or password-protected content. The origin checks access on every request. Going offline does not grant access to a previously viewed record. Updating from an old worker removes its legacy image and API caches.

| Request                                                              | Online                                                                                                                     | Offline                                           |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Exact `/api/config` and `/api/meta`, without query or Authorization  | Anonymous request, no browser HTTP cache. Only an explicitly public, successful JSON response can replace the stored copy. | Last shareable configuration, otherwise 503 JSON. |
| Any other API, including `/api/public/*` and both photo API versions | Network only, no HTTP cache.                                                                                               | 503 JSON; no Cache Storage lookup.                |
| Navigation                                                           | Current page, no HTTP cache.                                                                                               | Bundled offline page.                             |
| Bundled static assets                                                | Successful shareable responses only. Bundled images use cache-first; scripts and styles prefer the network.                | Previously cached asset if present.               |
| Other same-origin GETs, including account uploads                    | Network only, no HTTP cache.                                                                                               | Network error; no cached body.                    |

Cache Storage is shared across sessions in a browser profile. A successful or public-looking URL alone is never sufficient proof that content is shareable. Restricted responses and errors invalidate earlier shared metadata. Cookies and explicit Authorization are never forwarded for shared metadata, and cookie- or authorization-varying representations are never written there.

Run `npx jest --runInBand --coverage=false tests/unit/service-worker-image-cache.test.js` for request/response policy tests, and `npx playwright test e2e/sw-api-caching.spec.js --project=chromium` for active-worker coverage including account changes and loss of connectivity.
