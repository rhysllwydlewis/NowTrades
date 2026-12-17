// Development-only QA: permit only the tooling this check imports.
/* eslint node/no-unpublished-require: ["error", {"allowModules": ["playwright"]}] */
/** Anonymous local Chromium acceptance register. Start scripts/serve-static.js on PORT first. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const origin = new URL(`http://127.0.0.1:${process.env.PORT || 4173}`).origin;
const dest = process.env.QA_DIR || 'test-results/nt-render';
fs.mkdirSync(dest, { recursive: true });
const widths = [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920];
const paths = process.argv.slice(2);
if (!paths.length) {
  for (const fn of fs.readdirSync('public', { recursive: true }).sort()) {
    if (!fn.endsWith('.html') || /^(partials|components)\//.test(fn)) {
      continue;
    }
    paths.push(`/${fn.replace(/\.html$/, '').replace(/(^|\/)index$/, '$1')}`);
  }
  paths.unshift(
    '/home-v2-preview',
    '/home-v3-preview',
    '/community/discussions',
    '/community/new',
    '/community/search',
    '/community/saved',
    '/community/following',
    '/community/guidelines',
    '/community/help',
    '/community/category/renovations',
    '/community/discussion/demo-1',
    '/community/member/fixture',
    '/package/fitted-wardrobe',
    '/events/spring-trade-show-static'
  );
}
const primary = new Set([
  '/',
  '/start',
  '/marketplace',
  '/auth',
  '/public-calendar',
  '/guides',
  '/suppliers',
  '/faq',
  '/pricing',
  '/contact',
  '/community',
  '/for-suppliers',
]);
async function scan(browser, route) {
  const key = route.replace(/\W/g, '_');
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await context.route('**/*', r =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort()
  );
  const page = await context.newPage();
  const record = { route, errors: [], network: [], layouts: [] };
  page.on('pageerror', e => record.errors.push(e.message));
  page.on('response', r => {
    if (r.status() >= 400) {
      record.network.push([new URL(r.url()).pathname, r.status()]);
    }
  });
  try {
    await page.setViewportSize({ width: 320, height: 700 });
    const response = await page.goto(origin + route, { waitUntil: 'load', timeout: 20000 });
    record.status = response.status();
    record.fixtureFallback = response.headers()['x-nowtrades-fixture-fallback'] === 'index';
    if (record.fixtureFallback) {
      // Exercise the actual file when available. Do not count it as route success.
      const file = `${route}.html`;
      if (!/^\/[a-z0-9/-]+\.html$/i.test(file) || !fs.existsSync(`public${file}`)) {
        return;
      }
      const raw = await page.goto(origin + file, { waitUntil: 'load', timeout: 20000 });
      if (!raw.ok() || raw.headers()['x-nowtrades-fixture-fallback']) {
        return;
      }
      record.templateOnly = file;
    }
    if (!response.ok()) {
      return;
    }
    if (route === '/conversation') {
      // The historic file is a meta refresh, not an interactive destination.
      await page.waitForURL(url => ['/messenger/', '/messenger', '/auth'].includes(url.pathname), {
        timeout: 5000,
      });
    }
    if (route === '/checkout' && new URL(page.url()).pathname === route) {
      await page.waitForURL(url => url.pathname !== route, { timeout: 5000 });
    }
    await page.evaluate(() => globalThis.document.fonts.ready);
    record.landed = new URL(page.url()).pathname;
    record.title = await page.title();
    if (!record.title || record.landed !== (record.templateOnly || route)) {
      return;
    }
    const controls = new Map();
    for (const width of widths) {
      const height = width === 1024 ? 768 : width < 500 ? 700 : 960;
      await page.setViewportSize({ width, height });
      await page.evaluate(
        () =>
          new Promise(done =>
            globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(() => done()))
          )
      );
      const data = await page.evaluate(() => {
        const shown = e =>
          e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
          e.getClientRects().length > 0;
        const visibleControls = Array.from(
          globalThis.document.querySelectorAll(
            'a,button,input:not([type=hidden]),select,textarea,summary,[onclick],[role=button],[role=tab],[role=link],[tabindex="0"]'
          ),
          (e, i) => {
            if (!shown(e)) {
              return null;
            }
            const label = (
              e.getAttribute('aria-label') ||
              e.labels?.[0]?.innerText ||
              e.innerText ||
              e.title ||
              e.querySelector('img')?.alt ||
              e.placeholder ||
              ''
            )
              .trim()
              .replace(/\s+/g, ' ')
              .slice(0, 90);
            const rect = e.getBoundingClientRect();
            return {
              i,
              tag: e.localName,
              id: e.id,
              label,
              href: e.getAttribute('href'),
              disabled: Boolean(e.disabled),
              offscreen: rect.right > globalThis.innerWidth + 1 || rect.left < -1,
            };
          }
        ).filter(Boolean);
        return {
          overflow: globalThis.document.documentElement.scrollWidth - globalThis.innerWidth,
          controls: visibleControls,
          legacy:
            globalThis.document.body.innerText.match(
              /.{0,24}(?:event[ -]?flow|weddings?|brides?|grooms?).{0,30}/gi
            ) || [],
        };
      });
      record.layouts.push({
        width,
        height,
        overflow: data.overflow,
        visible: data.controls.length,
        legacy: data.legacy,
      });
      for (const c of data.controls) {
        const id = JSON.stringify(c);
        if (!controls.has(id)) {
          controls.set(id, { ...c, widths: [], verification: 'observed only' });
        }
        controls.get(id).widths.push(width);
      }
      if (
        primary.has(route) ||
        process.env.QA_SCREENSHOTS === 'all' ||
        data.overflow > 0 ||
        data.controls.some(c => c.id === 'ef-auth-link' && c.offscreen)
      ) {
        await page.screenshot({
          path: path.join(dest, `${key}-${width}.jpg`),
          quality: 82,
          timeout: 5000,
        });
      }
    }
    record.controls = [...controls.values()];
  } catch (e) {
    record.errors.push(String(e));
  } finally {
    await context.close();
    fs.appendFileSync(path.join(dest, 'results.ndjson'), `${JSON.stringify(record)}\n`);
    console.log(
      route,
      record.status,
      record.landed,
      record.layouts.length,
      record.errors.length,
      record.layouts.filter(x => x.overflow).map(x => x.width)
    );
  }
}
(async () => {
  fs.writeFileSync(path.join(dest, 'results.ndjson'), '');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const queue = [...new Set([...paths.filter(x => primary.has(x)), ...paths])];
    await Promise.all(
      Array.from({ length: 1 }, async () => {
        while (queue.length) {
          await scan(browser, queue.shift());
        }
      })
    );
  } finally {
    await browser.close();
  }
  const records = fs
    .readFileSync(path.join(dest, 'results.ndjson'), 'utf8')
    .trim()
    .split('\n')
    .map(x => JSON.parse(x));
  if (
    records.some(
      x =>
        x.errors.length ||
        x.fixtureFallback ||
        x.controls?.some(c => c.id === 'ef-auth-link' && c.offscreen) ||
        x.layouts.some(l => l.overflow || l.legacy.length) ||
        (primary.has(x.route) && x.layouts.length !== widths.length)
    )
  ) {
    process.exitCode = 1;
  }
})();
