#!/usr/bin/env node
// BASE_URL=https://nowtrades-demo.onrender.com node scripts/verify-nowtrades-demo.cjs
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseURL = process.env.BASE_URL || 'http://127.0.0.1:4173';
const kinds = ['services', 'postcode', 'journey'];
const demo = '[data-nt-journey-demo]';
const replay = '[data-nt-journey-replay]';
const animationClass = 'nt-scroll-linked';

const picture = page =>
  page.evaluate(() => {
    const css = (e, props) => props.map(k => (e ? getComputedStyle(e)[k] : ''));
    const bottomNav = document.querySelector('.ef-bottom-nav');
    const footerRect = bottomNav?.getBoundingClientRect();
    const bottom = footerRect?.height ? Math.min(innerHeight, footerRect.top) : innerHeight;
    return {
      y: scrollY,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      search: [
        document.querySelector('#nt-category').value,
        document.querySelector('#nt-location').value,
      ],
      parts: Object.fromEntries(
        ['services', 'postcode', 'journey'].map(k => {
          const el = document.querySelector(`[data-nt-reveal="${k}"]`);
          const rect = el.getBoundingClientRect();
          const sample = (selector, ...styles) =>
            [...el.querySelectorAll(selector)].map(node => css(node, styles));
          return [
            k,
            {
              p: Number(el.dataset.ntScrollProgress),
              t: el.style.getPropertyValue('--nt-scroll-time'),
              on: el.classList.contains('nt-scroll-linked'),
              vis: Math.max(0, Math.min(bottom, rect.bottom) - Math.max(65, rect.top)),
              look:
                k === 'services'
                  ? sample('.nt-category', 'translate', 'opacity')
                  : k === 'postcode'
                    ? [
                        ...sample('.nt-location-ring', 'strokeDashoffset'),
                        ...sample('.nt-location-pin', 'opacity', 'transform'),
                      ]
                    : [
                        ...sample('.nt-journey__value', 'opacity', 'clipPath'),
                        ...sample('.nt-journey__profile', 'opacity', 'transform'),
                      ],
            },
          ];
        })
      ),
    };
  });

async function settle(page) {
  await page.evaluate(
    () =>
      new Promise(r =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))
      )
  );
}

async function open(context, url = '/') {
  const page = await context.newPage();
  assert.equal((await page.goto(url, { waitUntil: 'domcontentloaded' })).status(), 200);
  await page.locator(demo).waitFor();
  return page;
}

async function dismissConsent(page) {
  const reject = page.locator('#cookie-consent-reject');
  await reject
    .waitFor({ state: 'visible', timeout: 3600 })
    .then(() => reject.click())
    .catch(() => {});
  await settle(page);
}

async function real(browser, width, height) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width, height },
    reducedMotion: 'no-preference',
    isMobile: width < 500,
    hasTouch: width < 500,
  });
  try {
    const page = await open(context);
    await dismissConsent(page);
    const original = (await picture(page)).search;
    assert.equal(
      await page.locator(demo).locator('a, button, select, input, [role=button]').count(),
      0
    );
    const walk = async direction => {
      const out = [];
      for (let i = 0; i < 110; i++) {
        await page.evaluate(
          step => window.scrollBy({ top: step, behavior: 'instant' }),
          direction * Math.round(height * 0.06)
        );
        await settle(page);
        const now = await picture(page);
        const prior = out.at(-1);
        assert.ok(
          !prior || direction * (now.y - prior.y) >= 0,
          'page must not move against requested scroll'
        );
        out.push(now);
        if ((direction === 1 && now.parts.journey.p >= 0.99) || (direction === -1 && now.y === 0))
          break;
      }
      return out;
    };

    const down = await walk(1);
    const up = await walk(-1);
    for (const part of kinds) {
      const forward = down.map(x => x.parts[part]).filter(x => x.on && x.vis >= 45);
      const reverse = up.map(x => x.parts[part]).filter(x => x.on && x.vis >= 45);
      assert.ok(forward.length && reverse.length, `${part}: scroll span never exposed`);
      assert.ok(forward.at(-1).p - forward[0].p >= 0.25, `${part}: forward progress`);
      assert.ok(
        reverse[0].p - reverse.at(-1).p >= 0.25,
        `${part}: upward scroll reverses progress`
      );
      const sharedPoint = down.find(
        frame =>
          frame.parts[part].on &&
          frame.parts[part].p > 0.12 &&
          frame.parts[part].p < 0.88 &&
          up.some(other => other.y === frame.y)
      );
      if (sharedPoint) {
        const atSameY = up.find(frame => frame.y === sharedPoint.y);
        assert.equal(atSameY.parts[part].p, sharedPoint.parts[part].p);
        assert.deepEqual(
          atSameY.parts[part].look,
          sharedPoint.parts[part].look,
          `${part}: same scroll position produces the same painted state`
        );
      }
      assert.ok(
        forward.some(x => x.p > 0.1 && x.p < 0.9),
        `${part}: no intermediate frame in view`
      );
      for (const direction of [forward, reverse]) {
        assert.ok(
          new Set(direction.map(x => JSON.stringify(x.look))).size >= 3,
          `${part}: painted frame must change, not just progress number`
        );
      }
    }

    assert.deepEqual((await picture(page)).search, original);
    assert.ok(down.every(x => x.overflow <= 1));
    const middle = down.find(x => x.parts.journey.p > 0.24 && x.parts.journey.p < 0.68);
    assert.ok(middle);
    await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), middle.y);
    await settle(page);
    const paused = await picture(page);
    await page.waitForTimeout(350);
    assert.deepEqual(await picture(page), paused, 'when the wheel stops the picture pauses');

    const button = page.locator(replay);
    const scrollBefore = (await picture(page)).y;
    await button.evaluate(el => el.focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    assert.equal(await button.evaluate(el => el === document.activeElement), true);
    assert.ok(
      Math.abs((await picture(page)).y - scrollBefore) <= 2,
      'replay must not scroll the page'
    );
    await page.waitForFunction(
      s => document.querySelector(s).classList.contains('nt-motion-in'),
      demo
    );
    await page.waitForFunction(
      s => !document.querySelector(s).classList.contains('nt-motion-in'),
      demo
    );
    assert.ok((await picture(page)).parts.journey.on);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await settle(page);
    assert.equal(
      await page.locator('.' + animationClass).count(),
      0,
      'runtime removes scrub state if reduced motion turns on'
    );

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('#nt-category').selectOption('Plumbing');
    await page.locator('#nt-location').fill('CF10 1EP');
    await Promise.all([
      page.waitForURL(
        url =>
          url.pathname === '/suppliers' &&
          url.searchParams.get('category') === 'Plumbing' &&
          (url.searchParams.get('postcode') || url.searchParams.get('location')) === 'CF10 1EP'
      ),
      page.locator('#nt-location').press('Enter'),
    ]);
    console.log(
      `PASS ${width}×${height}: three painted timelines reverse and pause; keyboard replay and real search work`
    );
  } finally {
    await context.close();
  }
}

async function fallback(browser, options) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    ...options,
  });
  try {
    for (const route of ['/', '/home-v2', '/home-v3']) {
      const page = await open(context, route);
      assert.equal(await page.locator('.' + animationClass).count(), 0);
      assert.equal(await page.locator(replay).isVisible(), false);
      for (const el of await page.locator('.nt-journey__value,.nt-journey__profile').all()) {
        assert.ok(await el.isVisible());
        assert.ok(
          await el.evaluate(
            n =>
              Number(getComputedStyle(n).opacity) >= 0.95 && getComputedStyle(n).clipPath === 'none'
          )
        );
      }
      await page.close();
    }
    console.log('PASS all static homepage variants', options);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
  );
  try {
    await real(browser, 1440, 900);
    await real(browser, 1440, 1120);
    await real(browser, 390, 844);
    await fallback(browser, { reducedMotion: 'reduce' });
    await fallback(browser, { javaScriptEnabled: false });
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
