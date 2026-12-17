/**
 * NowTrades replaced the V2 event collage with a shared trade hero and nine
 * photo links. Test that live interface on all variants; retain the independent
 * geometry and scoping checks on the archived design layer below.
 */

const fs = require('fs');
const { createHash } = require('node:crypto');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const homeV2Html = fs.readFileSync(path.join(ROOT, 'public/home-v2.html'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const designCss = fs.readFileSync(
  path.join(ROOT, 'public/assets/css/home-v2-hero-design.css'),
  'utf8'
);
const navbarCss = fs.readFileSync(
  path.join(ROOT, 'public/assets/css/home-v2-navbar-parity.css'),
  'utf8'
);
const heroModernCss = fs.readFileSync(path.join(ROOT, 'public/assets/css/hero-modern.css'), 'utf8');
const searchBarCss = fs.readFileSync(
  path.join(ROOT, 'public/assets/css/ef-search-bar.css'),
  'utf8'
);

const HERO_PATTERN = /<section class="nt-hero">[\s\S]*?<\/section>/;
const homeV3Html = fs.readFileSync(path.join(ROOT, 'public/home-v3.html'), 'utf8');
const homeCss = fs.readFileSync(path.join(ROOT, 'public/assets/css/nowtrades-home.css'), 'utf8');
const variants = [indexHtml, homeV2Html, homeV3Html];

function extractHero(html) {
  const match = html.match(HERO_PATTERN);
  return match ? match[0] : null;
}

function selectorsOf(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .map(block => block.split('{')[0].trim())
    .filter(Boolean)
    .flatMap(group => group.split(','))
    .map(selector => selector.trim())
    .filter(selector => selector && !selector.startsWith('@') && !/^\d/.test(selector));
}

describe('homepage V2 hero design layer', () => {
  test('every rule is scoped to the V2 page', () => {
    // An unscoped rule here would reach V1 and V3 through the shared
    // stylesheets, which is exactly what the parity bridge exists to avoid.
    const unscoped = selectorsOf(designCss).filter(selector => !selector.includes('.home-v2-page'));

    expect(unscoped).toEqual([]);
  });

  test('each page loads the active design after the shared navigation, not the retired collage', () => {
    for (const html of variants) {
      const nav = html.indexOf('/assets/css/navbar.css');
      expect(nav).toBeGreaterThan(-1);
      expect(html.indexOf('/assets/css/nowtrades-home.css')).toBeGreaterThan(nav);
      expect(html).not.toMatch(/home-v2-hero-(?:parity|design)\.css/);
    }
  });

  test('the hero is actionable and uses trade copy across the variants', () => {
    for (const html of variants) {
      const hero = extractHero(html);
      expect(hero).toContain('<h1>Find Local Trades, <em>Now.</em></h1>');
      expect(hero).toContain('placeholder="Enter town or postcode"');
      expect(hero).toContain('action="/suppliers" method="get"');
      expect(hero).not.toMatch(/venues|weddings|catering|event planning/i);
    }
  });

  test('all nine trade photo links submit values supported by the hero selector', () => {
    for (const html of variants) {
      const links = [
        ...html.matchAll(
          /data-photo="([^"]+)"[^>]+href="\/suppliers\?category=([^"]+)" data-trade-category="([^"]+)"/g
        ),
      ];
      expect(links).toHaveLength(9);
      expect(new Set(links.map(link => link[1])).size).toBe(9);
      for (const [, slug, encoded, label] of links) {
        expect(decodeURIComponent(encoded)).toBe(label.replace('&amp;', '&'));
        expect(extractHero(html)).toContain(`<option value="${label}">`);
        expect(homeCss).toContain(`[data-photo="${slug}"]`);
        expect(fs.existsSync(path.join(ROOT, 'public/assets/nowtrades', `${slug  }.webp`))).toBe(
          true
        );
      }
    }
  });

  test('each category label has its own decorative vector icon', () => {
    for (const html of variants) {
      const icons = [
        ...html.matchAll(
          /class="nt-category-icon" aria-hidden="true"><img src="([^"]+)"[^>]+alt=""/g
        ),
      ];
      expect(icons).toHaveLength(9);
      expect(new Set(icons.map(icon => icon[1])).size).toBe(9);
      for (const [, icon] of icons) {
        expect(icon).toMatch(/^\/assets\/nowtrades\/icon-[a-z-]+\.svg$/);
        expect(fs.existsSync(path.join(ROOT, 'public', icon))).toBe(true);
      }
    }
  });

  test('the old masks remain scoped to archived styles and never reach the active layout', () => {
    for (const category of ['venues', 'catering', 'entertainment', 'photography']) {
      expect(designCss).toContain(`--hv2-mask: url(#hv2-mask-${category})`);
    }
    for (const html of variants) {
      expect(html).not.toMatch(/hv2-mask-|hero-collage-card|hero-collage-icon/);
    }
    expect(homeCss).toContain('@media(max-width:760px)');
    expect(homeCss).toContain('grid-template-columns:repeat(2,minmax(0,1fr))');
  });

  test('the collage cards sit on the geometry measured from the design', () => {
    // The design measures 757 x 659, with each card a fixed percentage of that
    // box. Keeping the numbers here means a nudge to one card cannot quietly
    // pull the composition off the measurements.
    expect(designCss).toContain('aspect-ratio: 757 / 659');

    const boxes = {
      venues: ['top: 0;', 'left: 0;', 'width: 85.2%;', 'height: 74.96%;', 'z-index: 1;'],
      catering: ['top: 3.64%;', 'left: 62.35%;', 'width: 37.65%;', 'height: 39.3%;', 'z-index: 3;'],
      entertainment: [
        'top: 54.78%;',
        'left: 3.3%;',
        'width: 40.16%;',
        'height: 43.1%;',
        'z-index: 4;',
      ],
      photography: [
        'top: 53.72%;',
        'left: 59.05%;',
        'width: 40.82%;',
        'height: 46.28%;',
        'z-index: 4;',
      ],
    };

    for (const [category, declarations] of Object.entries(boxes)) {
      const block = designCss.match(
        new RegExp(`\\.hero-collage-card\\[data-category='${category}'\\] \\{([^}]*)\\}`)
      );
      expect(block).toBeTruthy();
      for (const declaration of declarations) {
        expect(block[1]).toContain(declaration);
      }
    }
  });

  test('the white separator follows each mask rather than a rectangle', () => {
    // A `border` would draw around the card's box, which the mask has already
    // cut away from. The separator is the same mask on a box 3px larger.
    const backing = designCss.match(
      /\.home-v2-page \.hero-collage \.hero-collage-card::before \{([^}]*)\}/
    );

    expect(backing).toBeTruthy();
    expect(backing[1]).toContain('inset: -3px');
    expect(backing[1]).toContain('background: #fff');

    // Both the shared rules that would clip it away have to be lifted.
    expect(designCss).toContain('overflow: visible');
    expect(designCss).toMatch(/contain: layout style;/);
  });

  // Pulls the selector list immediately before a declaration, by walking
  // plain string indices rather than a regex — a `(repeated-group)+` pattern
  // over a shared character class is exactly the shape that gives a regex
  // engine exponential backtracking to do when the input doesn't match.
  function selectorsBefore(css, declaration) {
    const declarationIndex = css.indexOf(declaration);
    if (declarationIndex === -1) {
      return null;
    }
    const selectorStart = css.lastIndexOf('}', declarationIndex) + 1;
    const braceIndex = css.indexOf('{', selectorStart);
    if (braceIndex === -1 || braceIndex > declarationIndex) {
      return null;
    }
    return css.slice(selectorStart, braceIndex);
  }

  test('the mask reaches video as well as images', () => {
    // The collage swaps a card's `<img>` for a `<video>` whenever the admin
    // widget serves a clip, so a rule that only named `img` left video cards
    // as bare rectangles sitting on top of a masked white backing.
    const maskedSelectors = selectorsBefore(designCss, 'clip-path: var(--hv2-mask);');

    expect(maskedSelectors).toBeTruthy();
    expect(maskedSelectors).toContain('::before');
    expect(maskedSelectors).toContain(' img');
    expect(maskedSelectors).toContain(' video');

    // And the hover zoom stays off both, since scaling a clipped element
    // scales its clip with it.
    const hoverSelectors = selectorsBefore(designCss, 'transform: none;');

    expect(hoverSelectors).toBeTruthy();
    expect(hoverSelectors).toContain(':hover');
    expect(hoverSelectors).toContain(':focus');
    expect(hoverSelectors).toContain('video');
  });

  test('the collage carries no creator credit', () => {
    // Two of them: the static pill in the markup, and the one the collage
    // module builds at runtime. V2 does not carry V1's inline styles for
    // `.pexels-credit`, so an uncaught one renders as raw text over the photo.
    const hidden = designCss.match(
      /\.home-v2-page \.hero-collage-credit,\s*\.home-v2-page \.hero-collage \.pexels-credit \{([^}]*)\}/
    );

    expect(hidden).toBeTruthy();
    expect(hidden[1]).toContain('display: none');
  });

  test('the mobile hero selects native responsive photos and preserves the full-width desktop artwork', () => {
    const sha = data => createHash('sha256').update(data).digest('hex').slice(0, 12);
    const heroRevision = sha(fs.readFileSync(path.join(ROOT, 'public/assets/nowtrades/hero-primary.webp')));
    const cssRevision = sha(homeCss);
    expect(homeCss.match(/hero-primary\.webp\?v=[a-f0-9]{12}/g)).toEqual([
      `hero-primary.webp?v=${heroRevision}`,
      `hero-primary.webp?v=${heroRevision}`,
    ]);
    for (const html of variants) {
      const hero = extractHero(html);
      expect(html).toContain(`/assets/css/nowtrades-home.css?v=${cssRevision}`);
      expect(hero).toContain(`src="/assets/nowtrades/hero-primary.webp?v=${heroRevision}"`);
      expect(hero).toContain('media="(max-width: 760px)"');
      expect(hero).toContain('sizes="(max-width: 440px) 440px, 100vw"');
      expect(hero).toContain('width="1859" height="846"');
      expect(hero).toContain('fetchpriority="high"');
      const candidates = [
        ...hero.matchAll(/(\/assets\/nowtrades\/hero-primary(?:-\d+)?\.webp)\?v=([a-f0-9]{12}) (\d+)w/g),
      ];
      expect(candidates.map(match => Number(match[3]))).toEqual([640, 960, 1859]);
      for (const [, src, revision, width] of candidates) {
        expect(revision).toBe(heroRevision);
        const image = fs.readFileSync(path.join(ROOT, 'public', src));
        expect(image.toString('ascii', 8, 16)).toBe('WEBPVP8 ');
        expect(image.readUInt16LE(26) & 0x3fff).toBe(Number(width));
      }
    }
  });

  test('the header and the hero agree on the header height and the container', () => {
    // The hero is pulled up by exactly the header's height so its wash runs
    // behind the header with no seam. The navbar layer owns that height and
    // the design layer consumes it — if the two drift the hero jumps.
    expect(navbarCss).toContain('--hv2-header-height: 96px');
    expect(navbarCss).toContain('min-height: var(--hv2-header-height)');
    expect(designCss).toContain('calc(var(--hv2-header-height) * -1)');
    expect(designCss).toContain('calc(var(--hv2-header-height) + ');

    // Both also have to resolve to the same gutter, or the wordmark stops
    // sitting over the search bar's left edge.
    const container = 'min(1585px, 94.5%)';
    expect(designCss).toContain(`width: ${container}`);
    expect(navbarCss).toContain(`calc((100% - ${container}) / 2)`);
  });

  test('the default template and variants offer the same native trade categories', () => {
    const options = html =>
      [...extractHero(html).matchAll(/<option value="([^"]+)"/g)].map(m => m[1]);
    expect(options(indexHtml)).toHaveLength(13);
    expect(options(homeV2Html)).toEqual(options(indexHtml));
    expect(options(homeV3Html)).toEqual(options(indexHtml));
    expect(extractHero(indexHtml)).not.toContain('hv2-quick-tag-icon');
  });

  test('the shared stylesheets the design overrides are still unedited', () => {
    // The design works by overriding these from a scoped layer. If a value
    // moves into the shared file instead, V1 and V3 inherit it silently.
    expect(heroModernCss).toContain('border-radius: 16px;');
    expect(heroModernCss).toContain('--hero-stack-gap: 12px;');
    expect(searchBarCss).toContain('--search-bar-radius: 20px;');
    expect(searchBarCss).not.toContain('home-v2-page');
    expect(heroModernCss).not.toContain('home-v2-page');
  });
});
