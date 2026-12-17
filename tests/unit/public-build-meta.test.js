'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const PUBLIC = path.join(ROOT, 'public');
const KEY_PUBLIC_PAGES = [
  'index.html',
  'start.html',
  'public-calendar.html',
  'guides.html',
  'pricing.html',
  'faq.html',
  'marketplace.html',
  'suppliers.html',
  'for-suppliers.html',
  'legal.html',
];

function readPublic(file) {
  return fs.readFileSync(path.join(PUBLIC, file), 'utf8');
}

describe('public build marker and launch-state guardrails', () => {
  test('public/build-meta.json exists and matches package version', () => {
    const meta = JSON.parse(readPublic('build-meta.json'));
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(meta.app).toBe('NowTrades');
    expect(meta.version).toBe(pkg.version);
    expect(meta.marker).toBe('nowtrades-trades-platform');
    expect(meta.source).toBe('static-public-build-marker');
    expect(meta.purpose).toContain('does not confirm a deployment');
  });

  test('key public pages do not contain stale visible version loading text', () => {
    KEY_PUBLIC_PAGES.forEach(page => {
      const html = readPublic(page);
      expect(html).not.toMatch(/Version:\s*loading/i);
      expect(html).not.toMatch(/Version:\s*<span[^>]*>loading/i);
    });
  });

  test('homepage explains listing scope without fabricated testimonials', () => {
    const html = readPublic('index.html');
    expect(html).toContain('How NowTrades works');
    expect(html).toContain('Reviewed for publication');
    expect(html).toContain('Where available');
    expect(html).not.toMatch(/Event-Flow\.co\.uk|every trade is verified|guaranteed quotes/i);
    expect(html).not.toMatch(/What Our Customers Say/i);
    expect(html).not.toMatch(/Sarah\s*&(?:amp;)?\s*Tom/i);
    expect(html).not.toMatch(/James Wilson|Emma Davies/i);
  });

  test('/start renders a usable project form before scripts load', () => {
    const html = readPublic('start.html');
    expect(html).toContain('Plan your next home project');
    expect(html).toContain('<form id="nt-project-form"');
    expect(html).toContain('<label for="nt-type">Project type</label>');
    expect(html).toContain('Save project');
    expect(html).not.toMatch(/wizard-preload|Plan your event in minutes/);
  });
});
