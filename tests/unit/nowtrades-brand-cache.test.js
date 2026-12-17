'use strict';

const { staticCachingMiddleware } = require('../../middleware/cache');

describe('NowTrades emblem cache policy', () => {
  const headersFor = path => {
    const middleware = staticCachingMiddleware();
    const response = { setHeader: jest.fn() };
    const next = jest.fn();
    middleware({ path, method: 'GET' }, response, next);
    expect(next).toHaveBeenCalledTimes(1);
    return response.setHeader.mock.calls.find(([name]) => name === 'Cache-Control')?.[1];
  };

  it.each([
    '/favicon.svg',
    '/favicon.ico',
    '/favicon-32x32.png',
    '/safari-pinned-tab.svg',
    '/apple-touch-icon.png',
    '/icon-maskable-512.png',
    '/site.webmanifest',
    '/assets/nowtrades/logo.svg',
    '/assets/nowtrades/logo-dark.svg',
    '/assets/nowtrades/mark.svg',
    '/assets/images/nowtrades-icon.svg',
    '/assets/brand/eventflow-wordmark.svg',
  ])('revalidates the shared identity at %s', path => {
    expect(headersFor(path)).toBe('public, max-age=0, must-revalidate');
  });

  it('keeps unrelated asset and page cache rules', () => {
    expect(headersFor('/assets/nowtrades/icon-plumbing.svg')).toBe(
      'public, max-age=604800, must-revalidate'
    );
    expect(headersFor('/assets/css/site.12345678.css')).toBe('public, max-age=31536000, immutable');
    expect(headersFor('/legal.html')).toBe('no-store, no-cache, must-revalidate, private');
  });
});
