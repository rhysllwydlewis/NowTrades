/**
 * V1 and V2 share the NowTrades homepage template, while V2 remains an
 * independently served preview. Pin real entry-point contracts, not retired
 * EventFlow styling hooks or their exact implementation.
 */
const fs = require('fs');
const path = require('path');

const pages = ['index', 'home-v2'].map(name =>
  fs.readFileSync(path.join(__dirname, '../../public', `${name}.html`), 'utf8')
);
const hero = html => html.match(/<section class="nt-hero">[\s\S]*?<\/section>/)[0];

describe('homepage V2 hero parity with V1', () => {
  test('both variants render identical trade search and media markup', () => {
    expect(hero(pages[1])).toBe(hero(pages[0]));
    const markup = hero(pages[1]);
    expect(markup).toMatch(/<form[^>]*action="\/suppliers"[^>]*method="get"/);
    expect(markup).toMatch(/<select name="category"/);
    expect(markup).toMatch(/name="location"/);
    expect(markup).toMatch(/<button[^>]*type="submit">Find Trades/);
    expect(markup).not.toMatch(/hero-collage|<video|hv2-search/);
  });

  test.each(pages.map((html, i) => [i + 1, html]))(
    'variant %i retains active assets and a shared accessible header',
    (_version, html) => {
      expect(html).toMatch(/nowtrades-home\.css\?v=[\da-f]+/);
      expect(html).toMatch(/nowtrades-home\.js\?v=[\w.-]+/);
      expect(html).not.toMatch(/hero-collage\.js|home-v2-hero\.js|home-v2-navbar-parity\.js/);
      expect(html).toMatch(/href="\/" class="ef-brand">\s*<img[^>]*alt="NowTrades"/);
      expect(html).toMatch(/id="ef-auth-link"[^>]*>\s*Log in\s*</i);
      expect(html).toMatch(/<nav[^>]*>[\s\S]*?href="\/\#request-quotes"/);
      expect(html).toMatch(/id="ef-mobile-menu"[^>]*>[\s\S]*?href="\/\#request-quotes"/);
    }
  );
});
