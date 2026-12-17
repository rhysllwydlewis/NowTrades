#!/usr/bin/env node
// BASE_URL=https://nowtrades-demo.onrender.com NT_QA_FRAMES=/tmp/nt-frames node scripts/verify-nowtrades-demo.cjs
// Run from repo with Playwright Chromium installed, or point CHROMIUM_PATH at system Chromium.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const baseURL = process.env.BASE_URL || 'http://127.0.0.1:4173';
const frameDir = process.env.NT_QA_FRAMES;
const demo = '[data-nt-journey-demo]';
const phase = name => `[data-nt-journey-phase="${name}"]`;
const replay = '[data-nt-journey-replay]';
const variants = ['/', '/home-v2', '/home-v3'];
const phases = ['trade', 'postcode', 'profile'];

function monitor() {
  window.ntDemoFrames = [];
  const sample = el => {
    if (!el) return { alpha: 0, fraction: 0 };
    const r = el.getBoundingClientRect();
    let alpha = 1;
    for (let n = el; n; n = n.parentElement) {
      const css = getComputedStyle(n);
      if (css.display === 'none' || css.visibility !== 'visible') {
        alpha = 0;
        break;
      }
      alpha *= Number(css.opacity);
    }
    const clip = getComputedStyle(el).clipPath;
    const inset = /^inset\(0(?:px|%)\s+([\d.]+)%/.exec(clip);
    if (inset) alpha *= Math.max(0, 1 - Number(inset[1]) / 100);
    const nav = document.querySelector('.ef-bottom-nav');
    const navRect = nav?.getBoundingClientRect();
    const visibleBottom =
      navRect?.height && getComputedStyle(nav).display !== 'none'
        ? Math.min(innerHeight, navRect.top)
        : innerHeight;
    const y = Math.max(0, Math.min(visibleBottom, r.bottom) - Math.max(65, r.top));
    const x = Math.max(0, Math.min(innerWidth, r.right) - Math.max(0, r.left));
    return { alpha, fraction: r.width && r.height ? (x * y) / (r.width * r.height) : 0 };
  };
  const tick = () => {
    const app = document.querySelector('[data-nt-journey-demo]');
    const samplePhases = Object.fromEntries(
      ['trade', 'postcode', 'profile'].map(name => [
        name,
        sample(
          app?.querySelector(
            `[data-nt-journey-phase="${name}"] ${name === 'profile' ? '.nt-journey__profile' : '.nt-journey__value'}`
          )
        ),
      ])
    );
    const active = document
      .getAnimations()
      .filter(a => a.playState === 'running')
      .map(a => a.animationName || '')
      .filter(Boolean);
    window.ntDemoFrames.push({
      t: performance.now(),
      y: scrollY,
      app: sample(app),
      p: samplePhases,
      play: app?.classList.contains('nt-motion-in') || false,
      services: active.some(a => a.startsWith('nt-service')),
      map: active.some(a => a.startsWith('nt-postcode')),
    });
    if (window.ntDemoFrames.length > 2500) window.ntDemoFrames.shift();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
async function frame(page, width, suffix) {
  if (!frameDir) return;
  await page.screenshot({ path: `${frameDir}/${width}-${suffix}.png`, animations: 'allow' });
}
async function scroll(page, width, height) {
  for (let i = 0; i < 100; i++) {
    const state = await page.evaluate(() => window.ntDemoFrames.at(-1));
    if (state?.play && state?.app?.fraction >= 0.9) return;
    await page.evaluate(
      step => window.scrollBy({ top: step, behavior: 'instant' }),
      Math.round(height * 0.15)
    );
    // Use ordinary scroll increments and let real frames paint between steps.
    await page.waitForTimeout(115);
  }
  throw new Error('demo never reached during scroll');
}
function score(frames, tag) {
  const begin = frames.findIndex(s => s.play);
  assert.ok(begin >= 0, `${tag}: demo never played`);
  const end = frames.findIndex((s, i) => i > begin && !s.play);
  const playing = frames.slice(begin, end < 0 ? undefined : end);
  const consumed = playing[0].t;
  assert.ok(playing[0].app.fraction >= 0.42, `${tag}: started mostly off screen`);
  const seen = phases.map(name =>
    playing.find(s => s.p[name].alpha >= 0.82 && s.p[name].fraction >= 0.9)
  );
  assert.ok(
    seen.every(Boolean),
    `${tag}: one or more phases never became visually readable in viewport`
  );
  const [trade, postcode, profile] = seen;
  assert.ok(
    postcode.t - trade.t >= 170 && profile.t - postcode.t >= 170,
    `${tag}: phases not visibly staged`
  );
  assert.ok(
    playing.some(
      s => s.p.trade.alpha >= 0.82 && s.p.postcode.alpha <= 0.3 && s.p.profile.alpha <= 0.3
    ),
    `${tag}: missing visible first phase`
  );
  assert.ok(
    playing.some(s => s.p.postcode.alpha >= 0.82 && s.p.profile.alpha <= 0.3),
    `${tag}: missing visible second phase`
  );
  const overlapMs = frames
    .filter(s => s.services && s.map)
    .reduce((n, s) => {
      const next = frames[frames.indexOf(s) + 1];
      return n + (next ? next.t - s.t : 0);
    }, 0);
  console.log(
    `${tag}: visual phase offsets ${seen.map(s => Math.round(s.t - consumed)).join('/')} ms; start in viewport ${Math.round(playing[0].app.fraction * 100)}%; Services/map overlap ${Math.round(overlapMs)}ms`
  );
  if (overlapMs > 450)
    console.warn(`${tag}: QA review: appreciable Services and map motion at the same time`);
}
async function defaults(page) {
  let res = await page.goto('/', { waitUntil: 'domcontentloaded' });
  assert.equal(res.status(), 200);
  await page.locator(demo).waitFor();
  const noOverflow = () =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1;
  assert.equal(await page.evaluate(noOverflow), true, 'page has horizontal clipping');
  const form = page.locator('#nt-search');
  const originalValue = await form.locator('#nt-location').inputValue();
  const originalTrade = await form.locator('#nt-category').inputValue();
  assert.equal(await form.locator('button[type="submit"]').isEnabled(), true);
  assert.equal(
    await page
      .locator(demo)
      .locator('a, input, select, textarea, button, [tabindex="0"], [role="button"], [role="link"]')
      .count(),
    0,
    'noninteractive demo has fake interactive elements'
  );
  return { form, originalValue, originalTrade };
}
async function normal(browser, width, height, mobile) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width, height },
    deviceScaleFactor: 1,
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'no-preference',
  });
  try {
    const page = await context.newPage();
    const { form, originalValue, originalTrade } = await defaults(page);
    const consent = page.getByRole('button', { name: 'Reject non-essential cookies' });
    await consent
      .waitFor({ state: 'visible', timeout: 3500 })
      .then(() => consent.click())
      .catch(() => {});
    await page.evaluate(monitor);
    await scroll(page, width, height);
    await page.waitForFunction(() => window.ntDemoFrames.some(row => row.play), null, {
      timeout: 4500,
    });
    // Capture three unrelated outputs in one genuine real-time sequence.
    for (const name of phases) {
      await page.waitForFunction(
        name => {
          const f = window.ntDemoFrames.at(-1);
          const p = f?.play && f.p[name];
          return p?.alpha >= 0.82 && p?.fraction >= 0.9;
        },
        name,
        { timeout: 3500 }
      );
      await frame(page, width, name);
    }
    await page.waitForFunction(
      selector => !document.querySelector(selector).classList.contains('nt-motion-in'),
      demo,
      { timeout: 5000 }
    );
    const primary = await page.evaluate(() => window.ntDemoFrames.slice());
    score(primary, `${width}px auto`);
    assert.equal(await form.locator('#nt-location').inputValue(), originalValue);
    assert.equal(await form.locator('#nt-category').inputValue(), originalTrade);
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(250);
    await page.locator(demo).scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    assert.equal(
      await page.locator(demo).evaluate(el => el.classList.contains('nt-motion-in')),
      false,
      'scroll re-entry should not restart'
    );
    const button = page.locator(replay);
    if (await button.isVisible()) {
      await button.scrollIntoViewIfNeeded();
      await page
        .locator(demo)
        .evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await button.evaluate(el => el.focus({ preventScroll: true }));
      const scrollBefore = await page.evaluate(() => scrollY);
      await page.evaluate(() => {
        window.ntDemoFrames.length = 0;
      });
      await button.press('Enter');
      assert.equal(
        await button.evaluate(el => document.activeElement === el),
        true,
        'replay moved focus'
      );
      assert.ok(
        Math.abs((await page.evaluate(() => scrollY)) - scrollBefore) <= 12,
        'replay jumped scroll'
      );
      await page.waitForFunction(() => window.ntDemoFrames.some(row => row.play));
      await page.waitForFunction(
        selector => !document.querySelector(selector).classList.contains('nt-motion-in'),
        demo,
        { timeout: 5000 }
      );
      score(await page.evaluate(() => window.ntDemoFrames.slice()), `${width}px replay`);
    }
    await page.goto('/');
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
  } finally {
    await context.close();
  }
}
async function staticModes(browser) {
  for (const [name, options] of [
    ['reduced', { reducedMotion: 'reduce' }],
    ['nojs', { javaScriptEnabled: false }],
  ]) {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      ...options,
    });
    try {
      const page = await context.newPage();
      for (const route of variants) {
        const response = await page.goto(route, { waitUntil: 'domcontentloaded' });
        assert.equal(response.status(), 200);
        assert.equal(
          await page.locator(replay).isVisible(),
          false,
          `${name}: replay should be hidden`
        );
        for (const id of phases) {
          const item = page.locator(phase(id));
          assert.equal(await item.count(), 1);
          assert.equal(await item.isVisible(), true);
          assert.ok((await item.innerText()).trim().length > 0, `${name}: empty ${id}`);
          assert.ok(
            await item.evaluate(el => {
              for (; el; el = el.parentElement) {
                const css = getComputedStyle(el);
                if (
                  Number(css.opacity) < 0.8 ||
                  css.visibility !== 'visible' ||
                  css.display === 'none'
                )
                  return false;
              }
              return true;
            }),
            `${name}: ${id} should already be readable`
          );
        }
        await page.locator(demo).scrollIntoViewIfNeeded();
        if (name === 'reduced') {
          assert.equal(
            await page.locator(demo).evaluate(el => el.getAnimations({ subtree: true }).length),
            0
          );
        }
        console.log(
          `PASS ${name} ${route}: all three demo phases readable without a replay control`
        );
      }
    } finally {
      await context.close();
    }
  }
}

async function consentOverlay(browser) {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const reject = page.getByRole('button', { name: 'Reject non-essential cookies' });
    await reject.waitFor({ state: 'visible' });
    await page
      .locator(demo)
      .evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.evaluate(
      () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    assert.equal(
      await page.locator(demo).evaluate(el => el.classList.contains('nt-motion-in')),
      false,
      'demo should not start behind the consent banner'
    );
    await reject.click();
    await page.waitForFunction(
      selector => document.querySelector(selector).classList.contains('nt-motion-in'),
      demo
    );
    console.log('PASS mobile demo waits for cookie banner to close');
  } finally {
    await context.close();
  }
}

(async () => {
  if (frameDir) await fs.mkdir(frameDir, { recursive: true });
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
  );
  try {
    await normal(browser, 1440, 900, false);
    await normal(browser, 390, 844, true);
    await staticModes(browser);
    await consentOverlay(browser);
  } finally {
    await browser.close();
  }
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
