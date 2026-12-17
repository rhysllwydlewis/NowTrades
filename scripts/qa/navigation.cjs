// Development-only QA: permit only the tooling this check imports.
/* eslint node/no-unpublished-require: ["error", {"allowModules": ["@axe-core/playwright", "playwright"]}] */
// Read-only globals in Playwright browser callbacks.
/* global document:readonly, requestAnimationFrame:readonly */
/** Isolated local static fixture smoke; no account, no live requests. */
'use strict';
const fs = require('node:fs');
const { chromium } = require('playwright');
const { AxeBuilder } = require('@axe-core/playwright');
const origin = `http://127.0.0.1:${Number(process.env.PORT || 4173)}`;
const dest = process.env.QA_DIR || 'test-results/nt-navigation';
fs.mkdirSync(dest, { recursive: true });
const report = [];
async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    for (const width of [390, 768, 1024, 1440]) {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });
      await context.route('**/*', r =>
        new URL(r.request().url()).origin === origin ? r.continue() : r.abort()
      );
      await context.addCookies([
        { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
      ]);
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      const open = async () => {
        await page.goto(`${origin}/community`, { waitUntil: 'load', timeout: 20000 });
      };
      const toggle = page.locator('#ef-mobile-toggle');
      for (const target of [
        'auth',
        'start',
        'marketplace',
        'guides',
        'suppliers',
        'pricing',
        'public-calendar',
      ]) {
        const row = { width, source: '/community', expected: `/${target}` };
        report.push(row);
        try {
          await open();
          if (width < 1024) {
            await toggle.focus();
            await page.keyboard.press('Enter');
            await page.locator('#ef-mobile-toggle[aria-expanded="true"]').waitFor();
            if (target === 'auth') {
              await page.keyboard.press('Escape');
              await page.locator('#ef-mobile-toggle[aria-expanded="false"]').waitFor();
              // Check immediately AND after the menu's delayed initial-focus callback.
              const returned = await toggle.evaluate(el => document.activeElement === el);
              row.focusReturned =
                (await toggle.evaluate(async el => {
                  await new Promise(resolve =>
                    requestAnimationFrame(() => setTimeout(resolve, 150))
                  );
                  return document.activeElement === el;
                })) && returned;
              await toggle.click();
            }
          }
          const parent = width < 1024 ? '#ef-mobile-menu' : '.ef-header';
          const link = page.locator(`${parent} a[href="/${target}"]:visible`).first();
          row.label = await link.innerText();
          await link.click();
          await page.waitForURL(u => u.pathname === row.expected, {
            waitUntil: 'domcontentloaded',
          });
          row.actual = new URL(page.url()).pathname;
          row.title = await page.title();
        } catch (e) {
          row.error = e.message.slice(0, 250);
        }
        console.log(JSON.stringify(row));
      }
      await open();
      const audit = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const violations = audit.violations.map(v => ({
        rule: v.id,
        impact: v.impact,
        nodes: v.nodes.map(n => n.target),
      }));
      report.push({ source: '/community', width, violations });
      await context.close();
    }
  } finally {
    fs.writeFileSync(`${dest}/navigation.json`, JSON.stringify(report, null, 2));
    await browser.close();
  }
  if (report.some(x => x.error || x.focusReturned === false || x.violations?.length)) {
    process.exitCode = 1;
  }
}
run();
