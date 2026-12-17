# NowTrades website and app icons

The source artwork is `public/assets/nowtrades/mark.svg`, a 96×96 SVG with one
`nowtrades-symbol` group. Update that source, then regenerate the assets with
the repository's pinned version of Sharp:

```sh
node scripts/generate-nowtrades-marks.mjs
node scripts/generate-email-logos.mjs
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
icons. If changing the rendered asset URL, refresh references and the cache
versions of styles or scripts that contain them.

Typical HTML head links:

```html
<link rel="icon" href="/favicon.ico" sizes="any" />
<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
<link rel="manifest" href="/site.webmanifest" />
```

`public/site.webmanifest` lists the PNG install icons. The maskable version
uses an opaque background and sizes the symbol to fit Android's safe area.
