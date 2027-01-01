import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const origin = 'https://debug-workspace-fixture.test';
const stamp = '2026-12-01T10:00:00Z';
const checks = [
  { name: 'Failed fixture check', type: 'api', ok: false, statusCode: 503 },
  { name: 'Passed fixture check', type: 'api', ok: true, statusCode: 200 },
];
const catalog = checks.map(check => ({
  name: check.name,
  type: check.type,
  group: 'api-public',
  path: '/fixture',
}));
const files = new Set([
  '/assets/js/admin-shared.js',
  '/assets/js/pages/admin-debug.js',
  '/assets/js/pages/admin-debug-background-jobs.js',
  '/assets/js/pages/admin-debug-mobile-improvements.js',
]);

async function fixture(page) {
  const state = {
    runs: [{ status: 'fail', startedAt: stamp, checks }],
    mode: 'ok',
    writes: [],
    jobReads: 0,
  };
  await page.addInitScript(() => {
    window.copiedFixtures = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async text => window.copiedFixtures.push(text) },
    });
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-debug') return route.fulfill({ path: 'public/admin-debug.html' });
    if (files.has(url.pathname) || /^\/assets\/css\/[\w.-]+\.css$/.test(url.pathname)) {
      const file = resolve('public', url.pathname.slice(1));
      return existsSync(file) ? route.fulfill({ path: file }) : route.abort();
    }
    if (!url.pathname.startsWith('/api/')) return route.abort();
    if (route.request().method() !== 'GET') {
      state.writes.push(url.pathname);
      return route.fulfill({ status: 400, json: { error: 'Fixture permits reads only' } });
    }
    if (url.pathname.endsWith('/system-checks/catalog'))
      return route.fulfill({ json: { catalog } });
    if (url.pathname.endsWith('/system-checks')) {
      if (state.mode === 'hold')
        await new Promise(resolve => {
          state.release = resolve;
        });
      if (state.mode === 'fail')
        return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
      if (state.mode === 'malformed') return route.fulfill({ json: { runs: [{ checks }] } });
      return route.fulfill({ json: { runs: state.runs } });
    }
    if (url.pathname.endsWith('/background-jobs')) {
      state.jobReads++;
      return route.fulfill({
        json: {
          generatedAt: stamp,
          summary: {
            total: 0,
            healthy: 0,
            attention: 0,
            failed: 0,
            overdue: 0,
            limitedTelemetry: 0,
          },
          jobs: [],
        },
      });
    }
    return route.fulfill({ json: { enabled: false, notifications: [], count: 0, counts: {} } });
  });
  return state;
}

test('failed-only results navigation is read-only and unavailable refresh cannot expose stale JSON', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto(origin + '/admin-debug');
  const copy = page.getByRole('button', { name: 'Copy latest run as JSON' });
  const failures = page.getByRole('button', { name: 'View failures' });
  const refresh = page.getByRole('button', { name: 'Refresh results' });
  const coverage = page.locator('#sc-coverage-list');
  const banner = page.locator('#sc-data-status');
  await expect(copy).toBeEnabled();
  await failures.click();
  await expect(page.getByRole('tab', { name: 'Coverage' })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(page.getByRole('button', { name: 'Failures only' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(coverage).toContainText('Failed fixture check');
  await expect(coverage).not.toContainText('Passed fixture check');
  expect(state.writes).toEqual([]);
  await copy.click();
  await expect.poll(() => page.evaluate(() => window.copiedFixtures.length)).toBe(1);
  expect(await page.evaluate(() => JSON.parse(window.copiedFixtures[0]).startedAt)).toBe(stamp);

  state.mode = 'hold';
  await refresh.click();
  await expect(copy).toBeDisabled();
  await expect(failures).toBeHidden();
  await expect(coverage).toContainText('Loading saved results');
  await expect(page.getByRole('button', { name: 'Run all system checks now' })).toBeDisabled();
  await expect.poll(() => Boolean(state.release)).toBe(true);
  state.mode = 'fail';
  state.release();
  await expect(banner).toContainText('Last confirmed run:');
  await expect(banner).toContainText('1 Dec 2026');
  await expect(copy).toBeDisabled();
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(coverage).toContainText('Results unavailable');
  await expect(coverage).not.toContainText('Passed fixture check');
  await page.getByRole('tab', { name: 'Overview' }).click();
  await expect(page.locator('#sc-stats-bar')).toBeEmpty();
  await expect(page.locator('#sc-summary')).toContainText('Results unavailable');
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.locator('#sc-history-body')).toContainText('Results unavailable');

  state.mode = 'malformed';
  await refresh.click();
  await expect(banner).toContainText('Results unavailable');
  await expect(copy).toBeDisabled();
  await expect(refresh).toBeEnabled();
  expect(await page.evaluate(() => window.copiedFixtures.length)).toBe(1);
  state.mode = 'ok';
  state.runs = [];
  await refresh.click();
  await expect(copy).toBeHidden();
  await expect(banner).toBeEmpty();
  await expect(page.locator('#sc-history-body')).toContainText('No run history yet');
  expect(state.writes).toEqual([]);
});

for (const width of [320, 1440]) {
  test(`deep-link, keyboard and mobile visibility share one debug tab at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const state = await fixture(page);
    await page.goto(origin + '/admin-debug?tab=background-jobs&fixture=kept#history');
    const tabs = page.getByRole('tablist', { name: 'Debug sections' });
    const job = tabs.getByRole('tab', { name: 'Background Jobs' });
    const history = tabs.getByRole('tab', { name: 'History' });
    const overview = tabs.getByRole('tab', { name: 'Overview' });
    const account = tabs.getByRole('tab', { name: 'Account Tools' });
    async function selected(tab, name) {
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(tab).toHaveAttribute('tabindex', '0');
      await expect(tabs.locator('[aria-selected=true]')).toHaveCount(1);
      await expect(tabs.locator('[tabindex="0"]')).toHaveCount(1);
      await expect(page.locator(`#tab-${name}`)).toBeVisible();
      await expect(page.locator('.sc-tab-panel:not([hidden])')).toHaveCount(1);
      const url = new URL(page.url());
      expect(url.searchParams.get('tab')).toBe(name);
      expect(url.searchParams.get('fixture')).toBe('kept');
      await expect
        .poll(() =>
          tab.evaluate(el => {
            const box = el.getBoundingClientRect();
            const nav = el.parentElement.getBoundingClientRect();
            return box.left >= nav.left - 1 && box.right <= nav.right + 1;
          })
        )
        .toBe(true);
    }
    await selected(job, 'background-jobs');
    await expect(page.locator('#bj-generated-at')).toContainText('Updated');
    expect(state.jobReads).toBe(1);
    await job.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(history).toBeFocused();
    await selected(history, 'history');
    await page.keyboard.press('Home');
    await expect(overview).toBeFocused();
    await selected(overview, 'overview');
    await page.keyboard.press('ArrowLeft');
    await expect(account).toBeFocused();
    await selected(account, 'acct-tools');
    await page.keyboard.press('ArrowRight');
    await expect(overview).toBeFocused();
    await selected(overview, 'overview');
    await page.keyboard.press('End');
    await selected(account, 'acct-tools');
    await page.reload();
    await selected(account, 'acct-tools');
    await job.click();
    await selected(job, 'background-jobs');
    await expect(page.locator('#bj-generated-at')).toContainText('Updated');
    expect(state.jobReads).toBe(2);
    expect(state.writes).toEqual([]);
  });
}

test('synthetic webhook receipts retain their displayed status and summary without a provider request', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto(origin + '/admin-debug?tab=webhooks');
  await expect(page.getByRole('button', { name: 'Refresh results' })).toBeEnabled();
  // This fixture returns prescribed local values directly; no test endpoint is called.
  await page.evaluate(() => {
    window.AdminShared.adminFetch = async () => {
      if (window.fixtureWebhookReceipt instanceof Error) throw window.fixtureWebhookReceipt;
      return window.fixtureWebhookReceipt;
    };
  });
  const button = page.locator('#sc-test-webhooks-btn');
  const result = page.locator('#sc-webhooks-result');
  async function show(receipt) {
    await page.evaluate(value => {
      window.fixtureWebhookReceipt = value;
    }, receipt);
    await button.click();
    await expect(button).toBeEnabled();
  }
  await show({
    ok: false,
    summary: { total: 4, configured: 3, passed: 1 },
    results: [
      { name: 'Fixture failed', configured: true, ok: false },
      { name: 'Fixture skipped', configured: true, ok: null },
      { name: 'Fixture passed', configured: true, ok: true },
      { name: 'Fixture unconfigured', configured: false, ok: null },
    ],
  });
  await expect(result).toContainText('1 / 3 configured webhooks passed — 1 not configured');
  for (const [name, status] of [
    ['Fixture failed', 'Failed'],
    ['Fixture skipped', 'Skipped'],
    ['Fixture passed', 'OK'],
    ['Fixture unconfigured', 'Not configured'],
  ]) {
    await expect(
      result
        .getByRole('row')
        .filter({ hasText: name })
        .getByRole('cell', { name: status, exact: true })
    ).toBeVisible();
  }
  await show({ ok: true, summary: { total: 2, configured: 0, passed: 0 }, results: [] });
  await expect(result).toContainText('No webhooks configured (2 integrations in catalog)');
  await show({ ok: true, summary: { total: 2, configured: 1, passed: 1 }, results: [] });
  await expect(result).toContainText('All 1 configured webhook passed (1 not configured)');
  await page.evaluate(() => {
    window.fixtureWebhookReceipt = new Error('Synthetic unavailable');
  });
  await button.click();
  await expect(result).toContainText('Synthetic unavailable');
  await expect(button).toBeEnabled();
  expect(state.writes).toEqual([]);
  expect(state.jobReads).toBe(0);
});
