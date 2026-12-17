'use strict';

const request = require('supertest');
const app = require('../../server');

describe('NowTrades public homepage after retirement of the wedding showcase', () => {
  test('GET / serves usable trade discovery after template rendering and anonymous sanitising', async () => {
    const res = await request(app).get('/').expect(200);

    expect(res.headers['x-eventflow-public-sanitizer']).toBe('anonymous-v2');
    expect(res.text).toMatch(/<h1>Find local tradespeople, <em>fast\.<\/em><\/h1>/);
    expect(res.text).toMatch(/<form[^>]+action="\/suppliers"[^>]+method="get"[^>]+role="search"/);
    expect(res.text).toMatch(/<select[^>]+name="category"/);
    expect(res.text).toMatch(/<input[^>]+name="location"/);
    expect(res.text).toMatch(/id="request-quotes"/);
    expect(res.text).toContain('href="/start">Plan a project</a>');
    expect(res.text).toMatch(/nowtrades-home\.css\?v=[\w.-]+/);
    expect(res.text).toMatch(/nowtrades-home\.js\?v=[\w.-]+/);

    const schema = res.text.match(/<script type="application\/ld\+json">([^<]+)<\/script>/);
    expect(schema).not.toBeNull();
    const { '@graph': graph } = JSON.parse(schema[1]);
    expect(graph).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ '@type': 'Organization', name: 'NowTrades' }),
        expect.objectContaining({ '@type': 'WebSite', name: 'NowTrades' }),
      ])
    );
    expect(res.text).not.toMatch(
      /wedding-website-rsvp|home-wedding-showcase|\/articles\/wedding-website-guide/i
    );
    expect(res.text).toContain('Customer reviews<small>Where available</small>');
    expect(res.text).not.toMatch(/Verified Suppliers|What Our Customers Say|Sarah &amp; Tom/i);
  });

  test.each(['/wedding', '/wedding.html', '/wedding/retired-acceptance?preview=1'])(
    'GET %s serves an inert retirement response, not the archived application',
    async route => {
      const res = await request(app).get(route).expect(410);
      expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text).toContain('Page retired | NowTrades');
      expect(res.text).toContain('href="/suppliers">Find local tradespeople</a>');
      expect(res.text).not.toMatch(/<form\b|<script\b|public-wedding-site\.(js|css)|\/api\//i);
    }
  );
});
