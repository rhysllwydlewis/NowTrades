/**
 * Real service-worker requests do not pass through page.route, and an obsolete cache
 * name always looks empty. Use a loopback-only, disposable origin instead. The
 * account cookie and all media/data below are synthetic.
 */
import { test as base, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const sw = readFileSync(path.resolve(__dirname, '../public/sw.js'));
const image =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9"/></svg>';
const photoPaths = [
  '/api/photos/fixture',
  '/api/v1/photos/fixture',
  '/api/v1/community/attachments/fixture',
];
const mediaPaths = [...photoPaths, '/uploads/community/fixture'];
const sitePaths = [
  '/api/public/wedding-websites/fixture',
  '/api/public/wedding-websites/fixture/theme-media',
];

const test = base.extend({
  origin: async ({}, use) => {
    const server = createServer((req, res) => {
      const route = new URL(req.url, 'http://localhost').pathname;
      const owner = req.headers.cookie === 'account=fixture';
      const send = (status, type, body, control = 'private, no-store') => {
        res.writeHead(status, { 'Content-Type': type, 'Cache-Control': control });
        res.end(body);
      };
      if (route === '/')
        return send(200, 'text/html', '<!doctype html><title>Worker fixture</title>');
      if (route === '/sw.js') return send(200, 'text/javascript', sw);
      if (mediaPaths.includes(route))
        return owner ? send(200, 'image/svg+xml', image) : send(404, 'application/json', '{}');
      if (sitePaths.includes(route))
        return owner
          ? send(200, 'application/json', '{"fixture":true}')
          : send(401, 'application/json', '{}');
      if (route === '/api/config')
        return send(
          200,
          'application/json',
          JSON.stringify({ anonymous: !req.headers.cookie }),
          'public, max-age=300'
        );
      if (route === '/api/meta') return send(200, 'application/json', '{"transient":true}');
      if (route === '/offline.html')
        return send(200, 'text/html', '<title>Offline fixture</title>', 'public');
      // Installation precaches the real worker's bundled list; icon contents are
      // immaterial for this test. No request ever leaves this origin.
      return send(200, 'text/plain', 'bundled fixture', 'public, max-age=300');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      await use('http://127.0.0.1:' + server.address().port);
    } finally {
      await new Promise((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    }
  },
});

async function install(page, origin) {
  await page.goto(origin);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise(resolve =>
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true })
      );
    }
  });
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

async function response(page, url) {
  return page.evaluate(async pathname => {
    const res = await fetch(pathname);
    return { status: res.status, body: await res.json() };
  }, url);
}

async function loadImage(page, url) {
  return page.evaluate(async pathname => {
    const img = new Image();
    img.src = pathname;
    try {
      await img.decode();
      return img.naturalWidth;
    } catch {
      return 0;
    }
  }, url);
}

test('account media and protected public links are online-only across an account change', async ({
  page,
  context,
  origin,
}) => {
  await install(page, origin);
  await context.addCookies([{ name: 'account', value: 'fixture', url: origin }]);
  for (const pathname of mediaPaths) expect(await loadImage(page, pathname)).toBe(16);
  for (const pathname of sitePaths)
    expect(await response(page, pathname)).toEqual({ status: 200, body: { fixture: true } });

  for (const pathname of [...mediaPaths, ...sitePaths]) {
    expect(await page.evaluate(async p => !!(await caches.match(p)), pathname)).toBe(false);
  }
  await context.clearCookies();
  for (const pathname of mediaPaths) expect((await response(page, pathname)).status).toBe(404);
  for (const pathname of sitePaths) expect((await response(page, pathname)).status).toBe(401);
  await context.setOffline(true);
  expect(await loadImage(page, '/uploads/community/fixture')).toBe(0);
  for (const pathname of [...photoPaths, ...sitePaths]) {
    expect(await response(page, pathname)).toMatchObject({
      status: 503,
      body: { error: 'Offline' },
    });
  }
});

test('anonymous shared config alone remains usable offline', async ({ page, context, origin }) => {
  await install(page, origin);
  await context.addCookies([{ name: 'account', value: 'fixture', url: origin }]);
  expect(await response(page, '/api/config')).toEqual({ status: 200, body: { anonymous: true } });
  expect((await response(page, '/api/meta')).status).toBe(200);
  await context.setOffline(true);
  expect(await response(page, '/api/config')).toEqual({ status: 200, body: { anonymous: true } });
  expect((await response(page, '/api/meta')).status).toBe(503);
});

test('upgrade retires obsolete image and API caches before taking control', async ({
  page,
  origin,
}) => {
  await page.goto(origin);
  await page.evaluate(async () => {
    for (const name of ['nowtrades-v18.9.2-images', 'nowtrades-v18.9.2-dynamic', 'other-app']) {
      const bucket = await caches.open(name);
      await bucket.put('/fixture', new Response('synthetic'));
    }
  });
  await install(page, origin);
  const names = await page.evaluate(() => caches.keys());
  expect(names).not.toContain('nowtrades-v18.9.2-images');
  expect(names).not.toContain('nowtrades-v18.9.2-dynamic');
  expect(names).toContain('other-app');
});
