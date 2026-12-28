'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const worker = fs.readFileSync(path.join(__dirname, '../../public/sw.js'), 'utf8');
const origin = 'https://nowtrades.example';
const makeResponse = (body, control = 'public, max-age=300', overrides = {}) =>
  new Response(body, {
    headers: { 'Cache-Control': control, 'Content-Type': 'application/json', ...overrides },
  });

function runtime() {
  const handlers = {};
  const buckets = new Map();
  const caches = {
    open: jest.fn(async name => {
      if (!buckets.has(name)) {
        const entries = new Map();
        buckets.set(name, {
          match: async request => entries.get(request.url)?.clone(),
          put: async (request, response) => entries.set(request.url, response),
          delete: async request => entries.delete(request.url),
          keys: async () => [...entries.keys()].map(key => new Request(key)),
        });
      }
      return buckets.get(name);
    }),
    keys: async () => [...buckets.keys()],
    delete: jest.fn(async name => buckets.delete(name)),
  };
  const fetch = jest.fn();
  const location = new URL(origin);
  const self = {
    location,
    addEventListener: (event, fn) => (handlers[event] = fn),
    clients: { claim: jest.fn() },
  };
  vm.runInNewContext(worker, { URL, Response, console, self, caches, fetch, location });
  function get(pathname, { destination = '', headers = {} } = {}) {
    const request = new Request(origin + pathname, { headers });
    Object.defineProperty(request, 'destination', { value: destination });
    let response;
    handlers.fetch({
      request,
      respondWith: result => {
        response = result;
      },
    });
    return response;
  }
  async function activate() {
    let work;
    handlers.activate({
      waitUntil: result => {
        work = result;
      },
    });
    return work;
  }
  return { fetch, caches, get, activate };
}

describe('installed worker offline boundaries', () => {
  it.each([
    '/api/photos/abc',
    '/api/v1/photos/abc',
    '/API/photos/abc',
    '/api/public/wedding-websites/test/theme-media',
    '/api/public/wedding-websites/test',
    '/api/config?account=demo',
    '/api/auth/me',
  ])(
    '%s reads neither the browser HTTP cache nor Cache Storage, including when offline',
    async pathname => {
      const { fetch, get, caches } = runtime();
      fetch.mockResolvedValueOnce(makeResponse('fixture', 'private, no-store'));
      expect(await (await get(pathname, { destination: 'image' })).text()).toBe('fixture');
      expect(fetch.mock.calls[0][1]).toEqual({ cache: 'no-store' });
      fetch.mockRejectedValueOnce(new Error('Offline'));
      const fallback = await get(pathname, { destination: 'image' });
      expect(fallback.status).toBe(503);
      expect(await fallback.json()).toMatchObject({ error: 'Offline' });
      expect(caches.open).not.toHaveBeenCalled();
    }
  );

  it.each(['/api/config', '/api/meta'])(
    'caches explicitly public, anonymous metadata at %s',
    async pathname => {
      const { fetch, get } = runtime();
      fetch.mockResolvedValueOnce(makeResponse('public configuration'));
      expect(await (await get(pathname)).text()).toBe('public configuration');
      expect(fetch.mock.calls[0][1]).toEqual({ credentials: 'omit', cache: 'no-store' });
      fetch.mockRejectedValueOnce(new Error('Offline'));
      expect(await (await get(pathname)).text()).toBe('public configuration');
    }
  );

  it.each([
    [makeResponse('private', 'PUBLIC, No-Store')],
    [makeResponse('private', 'PRIVATE')],
    [makeResponse('private', 'no-cache')],
    [makeResponse('private', '')],
    [makeResponse('private', 'public', { Vary: 'cookie' })],
    [makeResponse('private', 'public', { Vary: 'Origin, Authorization' })],
    [makeResponse('private', 'public', { Vary: '*' })],
    [makeResponse('HTML', 'public', { 'Content-Type': 'text/html' })],
    [new Response('Not found', { status: 404 })],
  ])('discards old metadata if a subsequent response is not shareable', async response => {
    const { fetch, get } = runtime();
    fetch.mockResolvedValueOnce(makeResponse('former public')).mockResolvedValueOnce(response);
    await get('/api/meta');
    await get('/api/meta');
    fetch.mockRejectedValueOnce(new Error('Offline'));
    expect((await get('/api/meta')).status).toBe(503);
  });

  it('never serves shared metadata to a request carrying Authorization', async () => {
    const { get, fetch, caches } = runtime();
    fetch.mockRejectedValueOnce(new Error('Offline'));
    expect((await get('/api/config', { headers: { Authorization: 'fixture' } })).status).toBe(503);
    expect(caches.open).not.toHaveBeenCalled();
  });

  it('does not place user uploads in static caches even if they have an image or CSS extension', async () => {
    const { get, fetch, caches } = runtime();
    for (const [pathname, destination] of [
      ['/uploads/messenger/fixture.jpg', 'image'],
      ['/uploads/fixture.css', 'style'],
    ]) {
      fetch.mockResolvedValueOnce(makeResponse('fixture'));
      await get(pathname, { destination });
    }
    expect(caches.open).not.toHaveBeenCalled();
  });

  it('retires both prior image and API caches while preserving unrelated caches', async () => {
    const { activate, caches } = runtime();
    for (const name of [
      'nowtrades-v18.9.2-images',
      'nowtrades-v18.9.2-dynamic',
      'eventflow-v18-static',
      'third-party-cache',
    ]) {
      await caches.open(name);
    }
    await activate();
    expect(await caches.keys()).toEqual(['third-party-cache']);
  });
});
