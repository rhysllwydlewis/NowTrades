#!/usr/bin/env node
// BASE_URL=https://nowtrades-demo.onrender.com NT_LOGO_FRAMES=/tmp/nt-logo-frames node scripts/verify-nowtrades-logo.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { PNG } = require('pngjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseURL = process.env.BASE_URL || 'http://127.0.0.1:4173';
const logo = '.ef-header .ef-brand img.nt-brand-image';
const frames = process.env.NT_LOGO_FRAMES;

function diff(a, b, left = 0, right = 1) {
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  let count = 0;
  for (let y = 0; y < a.height; y++)
    for (let x = Math.floor(a.width * left); x < Math.floor(a.width * right); x++) {
      const i = (y * a.width + x) * 4;
      if (
        Math.abs(a.data[i] - b.data[i]) +
          Math.abs(a.data[i + 1] - b.data[i + 1]) +
          Math.abs(a.data[i + 2] - b.data[i + 2]) >
        25
      )
        count++;
    }
  return count;
}

async function dimensions(page) {
  return page.locator(logo).evaluate(e => {
    const r = e.getBoundingClientRect(),
      h = e.closest('header').getBoundingClientRect();
    return [r.x, r.y, r.width, r.height, h.width, h.height];
  });
}

async function ready(page, src) {
  await page.waitForFunction(
    ({ selector, src }) => {
      const img = document.querySelector(selector);
      return img?.complete && img.naturalWidth > 0 && img.currentSrc.includes(src);
    },
    { selector: logo, src }
  );
}

async function photo(page, name) {
  const data = await page.locator(logo).screenshot({
    animations: 'allow',
    scale: 'css',
    ...(frames ? { path: `${frames}/${name}.png` } : {}),
  });
  return PNG.sync.read(data);
}

async function verify(browser, width, height) {
  const normal = await browser.newContext({
    baseURL,
    viewport: { width, height },
    reducedMotion: 'no-preference',
  });
  const reduced = await browser.newContext({
    baseURL,
    viewport: { width, height },
    reducedMotion: 'reduce',
  });
  try {
    const page = await normal.newPage();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await ready(page, '/logo.svg?');
    const original = await photo(page, `${width}-original`);
    const before = await dimensions(page);

    await page.goto('/?logo=materials', { waitUntil: 'domcontentloaded' });
    await ready(page, '/logo-navbar-materials.svg?');
    const early = await photo(page, `${width}-start`);
    await page.waitForTimeout(780);
    const mid = await photo(page, `${width}-materials`);
    await page.waitForTimeout(780);
    const end = await photo(page, `${width}-amber`);
    assert.deepEqual(
      await dimensions(page),
      before,
      'the logo and header should keep their original dimensions'
    );
    assert.equal(await page.locator(logo).getAttribute('alt'), 'NowTrades');
    assert.equal(await page.locator('.ef-header .ef-brand').getAttribute('href'), '/');
    for (const image of [early, mid, end]) {
      assert.ok(diff(original, image, 0, 0.515) <= 3, 'the original mark or Now changed');
    }
    assert.ok(diff(early, mid, 0.545, 1) > 10, 'letters did not visibly build');
    assert.ok(diff(mid, end, 0.545, 1) > 15, 'materials did not visibly resolve to amber');
    assert.ok(diff(original, end) <= 4, 'finished preview must match the original orange lockup');

    const stillPage = await reduced.newPage();
    await stillPage.goto('/?logo=materials', { waitUntil: 'domcontentloaded' });
    await ready(stillPage, '/logo.svg?');
    await stillPage.waitForTimeout(150);
    assert.ok((await stillPage.locator(logo).getAttribute('src')).includes('/logo.svg?'));
    const still = await photo(stillPage, `${width}-reduced-motion`);
    assert.ok(
      diff(end, still) <= 4,
      'reduced motion should paint the same final amber wordmark immediately'
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await ready(page, '/logo.svg?');

    await page.goto('/locations?logo=materials', { waitUntil: 'domcontentloaded' });
    assert.equal(
      await page.locator('img[src*="logo-navbar-materials"],img[src*="logo-navbar-navy"]').count(),
      0,
      'non-home pages are unaffected'
    );
    await page.goto('/?logo=materials', { waitUntil: 'domcontentloaded' });
    const brand = page.locator('.ef-header .ef-brand');
    await brand.evaluate(el => el.focus({ preventScroll: true }));
    await Promise.all([
      page.waitForURL(u => u.pathname === '/' && !u.search),
      page.keyboard.press('Enter'),
    ]);
    await ready(page, '/logo.svg?');
    console.log(
      `PASS ${width}px: materials build, mark stays fixed, final/reduced amber matches, header and link unchanged`
    );
  } finally {
    await normal.close();
    await reduced.close();
  }
}

(async () => {
  if (frames) await fs.mkdir(frames, { recursive: true });
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
  );
  try {
    await verify(browser, 1440, 900);
    await verify(browser, 390, 844);
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
