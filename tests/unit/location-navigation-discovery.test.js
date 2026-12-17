/**
 * Location discovery entry points: the primary navigation stays compact while
 * the homepage and footer retain crawlable, useful routes into the city hub.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');

function navigationMarkup(fileName) {
  const html = fs.readFileSync(path.join(root, 'public', fileName), 'utf8');
  const header = html.match(/<header\b[\s\S]*?<\/header>/i);
  return { html, header: header ? header[0] : '' };
}

describe('public location discovery', () => {
  it.each(['locations.html', 'location.html'])(
    'keeps Locations out of the primary and mobile navigation in %s',
    fileName => {
      const { html, header } = navigationMarkup(fileName);

      expect(header).not.toMatch(/href=["']\/locations["']/i);
      expect(html).toMatch(/<footer[\s\S]*?href=["']\/locations["']/i);
      expect(html).toContain('/assets/css/locations-public-refresh.css?v=3');
    }
  );

  it('offers postcode search and genuine directory and city search links before the how-it-works section', () => {
    for (const name of ['index.html', 'home-v2.html', 'home-v3.html']) {
      const html = navigationMarkup(name).html;
      const start = html.indexOf('id="trade-locations"');
      expect(start).toBeGreaterThan(html.indexOf('id="trade-categories"'));
      expect(start).toBeLessThan(html.indexOf('id="launch-section"'));
      const discovery = html.slice(start, html.indexOf('</section>', start));
      expect(discovery).toContain('Find tradespeople near you');
      expect(discovery).toContain('href="/locations"');
      for (const city of ['Cardiff', 'London', 'Glasgow', 'Belfast']) {
        expect(discovery).toContain(`href="/suppliers?location=${city}"`);
      }
      expect(discovery).not.toMatch(/popular|verified|event suppliers/i);
      expect(html).toContain('action="/suppliers" method="get" role="search"');
      expect(html).toContain('name="location"');
    }
  });
});
