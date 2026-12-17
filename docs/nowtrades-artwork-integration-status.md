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
