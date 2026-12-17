'use strict';

// Preserve the original suite path for CI. Wedding showcase and interactive
// RSVP demo are retired: enforce their absence and exercise the replacement.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, 'public', file), 'utf8');
const pages = ['index.html', 'home-v2.html', 'home-v3.html'];
describe.each(pages)('%s trade showcase', file => {
  const html = read(file);
  test('no retired section, script, structured data or FAQ is served', () => {
    expect(html).not.toMatch(/wedding|seating plan|rsvp|hws__|event-flow\.co\.uk/i);
    expect(html).not.toMatch(/home-wedding-showcase|hws:start|hws:end/);
  });
  test('visible project discovery has the same section and heading hierarchy on all variants', () => {
    const region = page => page.match(/<section[^>]+id="launch-section"[\s\S]*?<\/section>/)?.[0];
    const how = region(html);
    expect(how).toEqual(region(read('index.html')));
    expect(how.match(/<h2\b/g)).toHaveLength(1);
    expect(how.match(/<h3\b/g)).toHaveLength(2);
    expect(how).not.toMatch(/<h[1456]\b/);
    expect(how).toContain('How NowTrades works');
    expect(how).toContain('id="request-quotes"');
    expect(how).toContain('href="/suppliers"');
    const homeownerPanel = how.match(
      /<article[^>]*id="request-quotes"[^>]*>([\s\S]*?)<\/article>/
    )?.[1];
    expect(homeownerPanel).toBeDefined();
    expect(
      [...homeownerPanel.matchAll(/<li><a href="([^"]+)">([^<]+)/g)].map(match => match.slice(1))
    ).toEqual([
      ['#nt-search', 'Find the trade you need'],
      ['/suppliers', 'Request quotes from local trades'],
      ['/start', 'Plan a project'],
    ]);
    expect(homeownerPanel).not.toContain('href="/dashboard/customer"');
    const start = read('start.html');
    expect(start).toContain('id="nt-project-form"');
    expect(start).toContain('name="location"');
    expect(how).toContain('href="/for-suppliers"');
  });
  test('search metadata identifies NowTrades and a real supplier query, not the removed wedding offer', () => {
    const nodes = [
      ...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    ].flatMap(m => JSON.parse(m[1])['@graph'] || []);
    const org = nodes.find(n => n['@type'] === 'Organization');
    expect(org.name).toBe('NowTrades');
    const site = nodes.find(n => n['@type'] === 'WebSite');
    expect(site.publisher['@id']).toBe(org['@id']);
    expect(site.potentialAction.target.urlTemplate).toBe(
      'https://nowtrades.com/suppliers?q={search_term_string}'
    );
  });
  test('versioned trade assets are shipped rather than an inline showcase demo', () => {
    for (const asset of [
      'assets/css/nowtrades-home.css',
      'assets/js/pages/nowtrades-home.js',
      'assets/js/components/quote-request-modal.js',
    ]) {
      expect(html).toContain('/' + asset + '?v=');
      expect(read(asset).length).toBeGreaterThan(0);
    }
  });
  test('static discovery, loading, quote and retry controls work with synthetic data', () => {
    expect(
      execFileSync(process.execPath, ['tests/helpers/nowtrades-home-scenarios.cjs', file], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    ).toContain('verified');
  });
});
