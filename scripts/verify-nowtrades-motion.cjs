#!/usr/bin/env node
// npm ci && npx playwright install chromium
// BASE_URL=https://nowtrades-demo.onrender.com node scripts/verify-nowtrades-motion.cjs
// Optional: CHROMIUM_PATH=/usr/bin/chromium. No deploy or mutation of server data.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseURL = process.env.BASE_URL || 'http://127.0.0.1:4173';
const target = '[data-nt-reveal]:not([data-nt-reveal=featured])';
const markers = ['#trade-categories', '#trade-locations', '#launch-section'];
const heading = /^Find Local Trades, Now\.$/;
const reveal = 'nt-motion-in';

async function open(browser, options) {
  const context = await browser.newContext({ baseURL, ...options });
  const page = await context.newPage();
  try {
    const response = await page.goto('/', { waitUntil: 'domcontentloaded' });
    assert.equal(response.status(), 200);
    await page.getByRole('heading', { name: heading, level: 1 }).waitFor();
    assert.equal(await page.locator('#nt-search').isVisible(), true);
    const count = await page.locator(target).count();
    assert.ok(count >= 3, 'expected multiple independent motion hooks');
    return { context, page };
  } catch (err) {
    await context.close();
    throw err;
  }
}

async function noOverflow(page) {
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1
    ),
    true,
    'layout overflows horizontally'
  );
}

async function restingVisible(page, selector) {
  const result = await page.locator(selector).evaluateAll(els =>
    els.every(el => {
      for (
        let current = el;
        current && current !== document.body;
        current = current.parentElement
      ) {
        const style = getComputedStyle(current);
        if (+style.opacity === 0 || style.visibility !== 'visible' || style.display === 'none')
          return false;
      }
      return true;
    })
  );
  assert.equal(result, true, `${selector} must not be hidden in the resting state`);
}

async function keyboardSearch(page) {
  const trade = page.getByLabel('What trade do you need?');
  await trade.selectOption('Plumbing');
  await trade.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'nt-location');
  await page.keyboard.type('CF10 1EP');
  await Promise.all([
    page.waitForURL(
      url =>
        url.pathname === '/suppliers' &&
        url.searchParams.get('category') === 'Plumbing' &&
        (url.searchParams.get('postcode') || url.searchParams.get('location')) === 'CF10 1EP'
    ),
    page.keyboard.press('Enter'),
  ]);
}

async function fallbacks(browser) {
  for (const [name, options] of [
    ['reduced motion', { reducedMotion: 'reduce' }],
    ['JavaScript disabled', { javaScriptEnabled: false }],
  ]) {
    const { context, page } = await open(browser, {
      viewport: { width: 390, height: 844 },
      ...options,
    });
    try {
      if (name === 'reduced motion') assert.equal(await underline(page), 'none');
      for (const id of markers) {
        await page.locator(id).scrollIntoViewIfNeeded();
        await restingVisible(page, `${id} ${target}, ${id}${target}`);
        assert.equal(await page.locator('.' + reveal).count(), 0);
        await noOverflow(page);
      }
      await keyboardSearch(page);
      console.log(`PASS ${name} with real search still working`);
    } finally {
      await context.close();
    }
  }
}

async function underline(page) {
  return page
    .locator('.nt-hero h1 > em')
    .evaluate(word => getComputedStyle(word, '::after').animationName);
}

async function featuredCards(browser, reducedMotion) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    reducedMotion,
  });
  const page = await context.newPage();
  const approved = {
    id: 'b1',
    name: 'Plumbing fixture',
    approved: true,
    category: 'Plumbing',
    publicProfilePath: '/supplier/test--0000000000000001',
  };
  let requests = 0;
  try {
    await page.addInitScript(() => {
      window.ntFeaturedStarts = [];
      document.addEventListener('animationstart', event => {
        if (event.animationName === 'nt-featured-dissolve')
          window.ntFeaturedStarts.push(event.target);
      });
    });
    await page.route('**/api/v2/search/suppliers?limit=20&sortBy=rating', route => {
      if (++requests === 1) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json: { data: { results: [approved, { ...approved, id: 'b2', isTest: true }] } },
      });
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const retry = page.locator('#nt-featured').getByRole('button', { name: 'Try again' });
    await retry.waitFor({ state: 'attached' });
    assert.equal(await page.locator('#nt-featured [data-nt-reveal]').count(), 0);
    // Programmatic activation leaves the grid offscreen before the response.
    await retry.evaluate(button => button.click());
    const card = page.locator('#nt-featured > .nt-profile');
    await card.waitFor({ state: 'attached' });
    assert.equal(await card.count(), 1, 'test profiles do not enter the featured grid');
    assert.match(
      await card.getByRole('link', { name: 'View profile' }).getAttribute('href'),
      /supplier/
    );
    assert.equal(
      await page.evaluate(() => window.ntFeaturedStarts.length),
      0,
      'waits for scrolling'
    );
    await card.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    if (reducedMotion === 'reduce') {
      assert.equal(await card.getAttribute('data-nt-reveal'), null);
    } else {
      await page.waitForFunction(() => window.ntFeaturedStarts.length === 1);
      await page.waitForFunction(
        el => !el.classList.contains('nt-motion-in'),
        await card.elementHandle()
      );
    }
    const count = reducedMotion === 'reduce' ? 0 : 1;
    assert.equal(await page.evaluate(() => window.ntFeaturedStarts.length), count);
    await card.getByRole('link', { name: 'View profile' }).focus();
    assert.equal(
      await card
        .getByRole('link', { name: 'View profile' })
        .evaluate(el => document.activeElement === el),
      true
    );
    await restingVisible(page, '#nt-featured .nt-profile');
    console.log(
      `PASS featured cards with ${reducedMotion}: retry, real-profile filter, focus and motion`
    );
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
  );
  try {
    await fallbacks(browser);
    await featuredCards(browser, 'no-preference');
    await featuredCards(browser, 'reduce');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
