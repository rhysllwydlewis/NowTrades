# NowTrades website and app icons

The source artwork is `public/assets/nowtrades/mark.svg`, a 96×96 SVG with one
`nowtrades-symbol` group. Update that source, then regenerate the assets with
the repository's pinned version of Sharp:

```sh
node scripts/generate-nowtrades-marks.mjs
node scripts/generate-email-logos.mjs
node scripts/version-nowtrades-identity.mjs
node scripts/check-nowtrades-artwork.cjs
```

The checked-in exports cover the navbar and footer wordmarks, SVG and legacy
ICO favicons, PNG favicon sizes, iOS home-screen icon, Android PWA icon and
maskable safe-area version, Safari pinned-tab silhouette, structured data and
existing compatibility aliases. The full-colour wordmarks retain their
separate light and dark text colours. The Safari silhouette intentionally
uses one colour. This does not set up or verify external BIMI delivery.

For an emblem change, refresh the existing social preview card with
`node scripts/generate-nowtrades-marks.mjs --refresh-social` and rotate its
metadata URL revision. When replacing the icon pack
increment `CACHE_VERSION` in `public/sw.js` so installed clients discard cached
icons. The identity versioning script refreshes existing browser, HTML and
CSS references and derives fresh explicit tab icon filenames. The stable
legacy favicon paths remain available for browsers that request them directly.

Typical HTML head links:

```html
<link rel="icon" href="/assets/nowtrades/tab-<hash>.ico" sizes="any" />
<link rel="icon" type="image/svg+xml" href="/assets/nowtrades/tab-<hash>.svg" />
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=<hash>" />
<link rel="manifest" href="/site.webmanifest?v=<hash>" />
```

`public/site.webmanifest` lists the PNG install icons. The maskable version
uses an opaque background and sizes the symbol to fit Android's safe area.
