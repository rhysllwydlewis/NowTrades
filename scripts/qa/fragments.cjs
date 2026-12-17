/** Validate actual fragment targets from rendered anonymous controls at a local fixture only. */
'use strict';
// Development-only browser automation.
/* eslint node/no-unpublished-require: ["error", {"allowModules": ["playwright"]}] */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const origin = `http://127.0.0.1:${Number(process.env.PORT || 4173)}`;
const dir = process.env.QA_DIR || 'test-results/nt-render';
const records = fs
  .readFileSync(path.join(dir, 'results.ndjson'), 'utf8')
  .trim()
  .split('\n')
  .map(line => JSON.parse(line));
async function run() {
  const targets = new Set();
  for (const record of records) {
    if (record.fixtureFallback) {
      continue;
    }
    for (const control of record.controls || []) {
      if (/^\/(?!\/)[^?#]*#[a-zA-Z0-9_-]+$/.test(control.href)) {
        targets.add(control.href);
      }
    }
  }
  if (!targets.size) {
    throw Error('No internal fragment targets in the supplied observations');
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    ]);
    await context.route('**/*', r =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort()
    );
    const page = await context.newPage();
    for (const target of [...targets].sort()) {
      const [relative, fragment] = target.split('#');
      const response = await page.goto(origin + relative, { waitUntil: 'load' });
      if (!response.ok() || response.headers()['x-nowtrades-fixture-fallback']) {
        throw Error(`Unresolved route ${relative}`);
      }
      const selector = page.locator(`[id="${fragment}"]`);
      if ((await selector.count()) !== 1) {
        throw Error(`Missing or duplicate ID at ${target}`);
      }
      console.log('Unique target', target);
    }
    await page.goto(`${origin}/legal`);
    await page.locator('a[href="/terms#marketplace-terms"]').click({ timeout: 5000 });
    await page.waitForURL(`${origin}/terms#marketplace-terms`, { timeout: 5000 });
    const visible = await page.locator('#marketplace-terms').evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.bottom > 0 && box.top < el.ownerDocument.documentElement.clientHeight;
    });
    if (!visible) {
      throw Error('Marketplace heading outside viewport after link click');
    }
    console.log('PASS marketplace terms cross-page navigation');
  } finally {
    await browser.close();
  }
}
run();
