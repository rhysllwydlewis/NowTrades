'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../utils/homepage-manager', () => ({
  getActiveHomepageVersion: jest.fn().mockResolvedValue('v1'),
  getHomepageToggles: jest.fn().mockResolvedValue({}),
  normaliseHomepageVersion: value => value,
}));

const { templateMiddleware, clearCache } = require('../../utils/template-renderer');
const { getActiveHomepageVersion, getHomepageToggles } = require('../../utils/homepage-manager');
const app = express();
app.use(templateMiddleware());

beforeEach(() => {
  clearCache();
  getActiveHomepageVersion.mockResolvedValue('v1');
  getHomepageToggles.mockResolvedValue({});
});

describe('V3 concept routing', () => {
  test.each(['/home-v3', '/home-v3.html', '/home-v3-preview', '/home-v3-preview.html'])(
    '%s serves the new page with preview indexing protection',
    async route => {
      const res = await request(app).get(route).expect(200);
      expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(res.text).toContain('<meta name="robots" content="noindex,nofollow" />');
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.text).toContain('Find local tradespeople, <em>fast.</em>');
      for (const id of [
        'nt-search',
        'trade-categories',
        'featured-trades',
        'request-quotes',
        'listing-standards',
        'reviews-info',
      ]) {
        expect(res.text).toContain(`id="${id}"`);
      }
      expect(res.text).toMatch(/<footer[^>]*class="nt-footer"/);
      expect(res.text).not.toContain('This concept shows a captured selection');
      expect(res.text).not.toContain('Self-drive supercar hire');
      expect(res.text).not.toContain('/assets/css/home-v2.css');
      expect(res.text).not.toContain('/assets/js/pages/home-v3-video.js');
    }
  );

  test('regular root and V2 continue to serve their existing templates', async () => {
    const v1 = await request(app).get('/').expect(200);
    const v2 = await request(app).get('/home-v2-preview').expect(200);
    expect(v1.text).toContain('class="nt-hero"');
    expect(v2.text).toContain('class="nt-hero"');
    expect(v2.text).not.toContain('home-v2-navbar-parity.js');
    expect(v2.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(v1.text).not.toContain('home-v3-concept');
    expect(v2.text).not.toContain('home-v3-concept');
    expect(v1.headers['x-robots-tag']).toBeUndefined();
    expect(v1.text).toContain('pwa-install.js');
  });

  test('selecting V3 through the existing manager serves it at root without preview robots', async () => {
    getActiveHomepageVersion.mockResolvedValue('v3');
    const res = await request(app).get('/').expect(200);
    expect(res.text).toContain('Find local tradespeople, <em>fast.</em>');
    expect(res.text).not.toContain('pwa-install.js');
    expect(res.headers['x-robots-tag']).toBeUndefined();
    expect(res.text).not.toMatch(/name="robots"[^>]*noindex/);
  });
  test.each(['/home-v3', '/home-v3-preview', '/home-v3.html', '/home-v3-preview.html'])(
    'V3 display switches remain live on %s',
    async route => {
      getHomepageToggles.mockResolvedValue({ guidance: false, quickLinks: false });
      const off = await request(app).get(route).expect(200);
      const body = off.text.match(/<body[^>]*>/)[0];
      expect(body).not.toContain('ef-home-guidance');
      expect(body).not.toContain('ef-home-quicklinks');
      getHomepageToggles.mockResolvedValue({ guidance: true, quickLinks: true });
      const on = await request(app).get(route).expect(200);
      expect(on.text.match(/<body[^>]*>/)[0]).toContain('ef-home-guidance ef-home-quicklinks');
    }
  );
});
