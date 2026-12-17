'use strict';

const http = require('node:http');
const express = require('express');
const request = require('supertest');
const { enforcePreviewResponse } = require('../../scripts/nowtrades-preview-response.cjs');

function previewHarness() {
  const app = express();
  app.get('/community', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.set('X-Robots-Tag', 'index, follow');
    res.set('Referrer-Policy', 'unsafe-url');
    res.send('<h1>Example trade discussion</h1>');
  });
  app.get('/assets/sample.js', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=604800, must-revalidate');
    res.type('application/javascript').send('void 0;');
  });

  return http.createServer((req, res) => {
    enforcePreviewResponse(res);
    if (req.url === '/explicit') {
      res.writeHead(410, 'Archived', [
        'Content-Type',
        'text/html',
        'Cache-Control',
        'public, max-age=60',
        'X-Robots-Tag',
        'index',
        'Referrer-Policy',
        'unsafe-url',
      ]);
      res.end('<h1>Retired fixture</h1>');
      return;
    }
    if (req.url === '/api/ready') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"status":"ok"}');
      return;
    }
    app(req, res);
  });
}

describe('isolated preview HTTP policy', () => {
  test.each([
    ['/community', 200],
    ['/explicit', 410],
  ])('forces no-store and privacy headers on HTML %s', async (route, status) => {
    await request(previewHarness())
      .get(route)
      .expect(status)
      .expect('Cache-Control', 'no-store')
      .expect('X-Robots-Tag', 'noindex, nofollow, noarchive')
      .expect('Referrer-Policy', 'no-referrer');
  });

  test('keeps readiness no-store and a fingerprinted script cacheable', async () => {
    await request(previewHarness())
      .get('/api/ready')
      .expect(200)
      .expect('Cache-Control', 'no-store');
    await request(previewHarness())
      .get('/assets/sample.js?v=fixture')
      .expect(200)
      .expect('Cache-Control', 'public, max-age=604800, must-revalidate')
      .expect('X-Robots-Tag', 'noindex, nofollow, noarchive');
  });
});

test.each([
  ['/community', 'no-store'],
  ['/assets/sample.js?v=fixture', 'public, max-age=604800, must-revalidate'],
])('preserves effective isolation policy on conditional 304 for %s', async (route, policy) => {
  const preview = previewHarness();
  const first = await request(preview).get(route).expect(200);
  expect(first.headers.etag).toBeDefined();
  await request(preview)
    .get(route)
    .set('If-None-Match', first.headers.etag)
    .expect(304)
    .expect('Cache-Control', policy)
    .expect('X-Robots-Tag', 'noindex, nofollow, noarchive')
    .expect('Referrer-Policy', 'no-referrer')
    .expect(response => {
      expect(response.headers).not.toHaveProperty('content-type');
      expect(response.text).toBe('');
    });
});
