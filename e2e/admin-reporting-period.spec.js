import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const origin = 'https://period-report.test';
function summary(days, offset = 0) {
  const end = Date.parse('2026-12-15T19:32:10Z') - offset * 86400000;
  return {
    periodDays: days,
    window: {
      start: new Date(end - days * 86400000).toISOString(),
      end: new Date(end).toISOString(),
      offsetDays: offset,
    },
    totals: { sessions: days * 10, pageViews: days * 100 },
    decision: { conversions: { byType: [{ label: 'Synthetic ' + days, count: days }] } },
  };
}

async function fixture(page, overview = false) {
  const state = { hold: false, wrong: false };
  const counts = Object.fromEntries(
    [
      'usersTotal',
      'signupsLast7Days',
      'signupsLast30Days',
      'suppliersTotal',
      'proSuppliers',
      'packagesTotal',
      'featuredPackages',
      'plansTotal',
      'messagesTotal',
      'pendingSuppliers',
      'pendingPackages',
    ].map(k => [k, 2])
  );
  if (overview)
    await page.addInitScript(() => {
      window.AdminShared = {
        api: async path => {
          const response = await fetch(path);
          if (!response.ok) throw new Error('Fixture offline');
          return response.json();
        },
        showToast: () => {},
      };
    });
  let release;
  state.delayed = new Promise(resolve => {
    release = resolve;
  });
  state.release = release;
  const scripts = ['admin-analytics-decision.js', 'admin-behaviour-analytics.js'];
  if (overview) scripts.push('admin-analytics-init.js');
  const html = readFileSync('public/admin-analytics.html', 'utf8').replace(
    '</body>',
    '<script defer src="/assets/js/pages/admin-behaviour-analytics.js"></script><script defer src="/assets/js/pages/admin-analytics-decision.js"></script></body>'
  );
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (p === '/admin-analytics') return route.fulfill({ body: html, contentType: 'text/html' });
    if (scripts.some(name => p.endsWith('/' + name)))
      return route.fulfill({ path: 'public' + p, contentType: 'application/javascript' });
    if (state.outage && p.startsWith('/api/')) return route.fulfill({ status: 503, json: {} });
    if (p.endsWith('/stripe-analytics')) {
      if (state.provider === 'outage') return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json:
          state.provider === 'connected'
            ? {
                available: true,
                totalRevenue: 0,
                monthRevenue: 12.5,
                activeSubscriptions: 7,
                availableBalance: 1,
              }
            : state.provider === 'unknown'
              ? {}
              : { available: false, status: 'not_configured' },
      });
    }
    if (p.endsWith('/metrics')) return route.fulfill({ json: { counts } });
    if (p.endsWith('/timeseries')) return route.fulfill({ json: { series: [] } });
    if (p.endsWith('/revenue'))
      return route.fulfill({
        json: state.invalidReport
          ? { revenue: { mrr: 20 }, churn: { churnRate: '' } }
          : { revenue: { mrr: 20, activeSubscriptions: 2 }, churn: { churnRate: '0.00' } },
      });
    if (p.endsWith('/summary')) {
      const days = Number(url.searchParams.get('days'));
      const offset = Number(url.searchParams.get('offsetDays'));
      if (days === 90 && state.hold) await state.delayed;
      return route.fulfill({
        json: { summary: summary(days === 7 && state.wrong ? 30 : days, offset) },
      });
    }
    if (p.endsWith('/status'))
      return route.fulfill({
        json: {
          status: {
            enabled: true,
            eventCount: 2,
            retentionDays: 180,
            earliestEventAt: '2025-01-01',
          },
        },
      });
    if (p.endsWith('/manager')) return route.fulfill({ json: { activeVersion: 'fixture' } });
    return route.fulfill({
      body: '',
      contentType: p.endsWith('.js') ? 'application/javascript' : 'text/plain',
    });
  });
  await page.goto(origin + '/admin-analytics');
  return state;
}

test('selection, metrics and CSV share the latest confirmed report; slower previous requests cannot overwrite it', async ({
  page,
}) => {
  const state = await fixture(page);
  const csv = page.locator('#analyticsExportCsv');
  const range = page.locator('#behaviourAnalyticsRange');
  await expect(csv).toBeEnabled();
  await expect(page.locator('#baSessions')).toHaveText('300');
  state.hold = true;
  const pending = page.waitForRequest(req => req.url().includes('days=90&offsetDays=90'));
  await range.selectOption('90');
  await pending;
  await expect(csv).toBeDisabled();
  await expect(page.locator('#baSessions')).toHaveText('—');
  await expect(page.locator('#analyticsConversionBreakdown')).not.toContainText('Synthetic 30');
  await range.selectOption('7');
  await expect(csv).toBeEnabled();
  await expect(page.locator('#baSessions')).toHaveText('70');
  await expect(page.locator('#analyticsReportWindow')).toHaveText(
    '7 days: 8 Dec 2026, 19:32 to 15 Dec 2026, 19:32 UTC'
  );
  const delayed = page.waitForResponse(res => res.url().includes('days=90&offsetDays=90'));
  state.release();
  await delayed;
  await expect(page.locator('#analyticsConversionBreakdown')).toContainText('Synthetic 7');
  const downloadPromise = page.waitForEvent('download');
  await csv.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('nowtrades-analytics-7-days-2026-12-15.csv');
  const file = readFileSync(await download.path(), 'utf8');
  expect(file).toContain('"period","start_utc_inclusive","2026-12-08T19:32:10.000Z"');
  expect(file).toContain('"period","end_utc_exclusive","2026-12-15T19:32:10.000Z"');
  expect(file).toContain('"totals","sessions","70"');
  expect(file).not.toContain('Synthetic 90');
});

test('a response for another window clears prior figures and blocks download', async ({ page }) => {
  const state = await fixture(page);
  const csv = page.locator('#analyticsExportCsv');
  await expect(csv).toBeEnabled();
  state.wrong = true;
  await page.locator('#behaviourAnalyticsRange').selectOption('7');
  await expect(page.locator('#analyticsComparisonGrid')).toContainText(
    'window could not be verified'
  );
  await expect(csv).toBeDisabled();
  await expect(page.locator('#baSessions')).toHaveText('—');
  await expect(page.locator('#analyticsConversionBreakdown')).not.toContainText('Synthetic 30');
});

test('overview separates disabled, unavailable, unknown and recovered sources without inventing zero or a successful refresh', async ({
  page,
}) => {
  const state = await fixture(page, true);
  const badge = page.locator('#analyticsLiveRefreshStatus');
  const provider = page.locator('#stripeStatusBadge');
  const refresh = page.locator('#analyticsRefreshBtn');
  await expect(badge).toContainText('Current');
  await expect(provider).toHaveText('Not configured');
  await expect(page.locator('#an-activeSubs')).toHaveText('2');
  state.provider = 'outage';
  await refresh.click();
  await expect(provider).toHaveText('Unavailable');
  await expect(badge).toContainText('Some reports unavailable');
  await expect(badge).toContainText('Last complete refresh:');
  state.provider = 'unknown';
  await refresh.click();
  await expect(provider).toHaveText('Unknown');
  state.outage = true;
  await refresh.click();
  await expect(badge).toContainText('Reports unavailable');
  await expect(page.locator('#an-usersTotal')).toHaveText('—');
  await expect(page.locator('#an-activeSubs')).toHaveText('—');
  await expect(page.locator('#analyticsExportCsv')).toBeDisabled();
  state.outage = false;
  state.provider = 'disabled';
  await refresh.click();
  await expect(badge).toContainText('Current');
  await expect(provider).toHaveText('Not configured');
  await expect(page.locator('#an-activeSubs')).toHaveText('2');
});

test('confirmed Stripe amounts and independent subscription report retain their precedence', async ({
  page,
}) => {
  const state = await fixture(page, true);
  const refresh = page.locator('#analyticsRefreshBtn');
  await expect(page.locator('#stripeStatusBadge')).toHaveText('Not configured');
  state.provider = 'connected';
  await refresh.click();
  await expect(page.locator('#stripeStatusBadge')).toHaveText('Connected');
  await expect(page.locator('#an-totalRevenue')).toHaveText('£0.00');
  await expect(page.locator('#an-monthRevenue')).toHaveText('£12.50');
  await expect(page.locator('#an-activeSubs')).toHaveText('7');
  await expect(page.locator('#an-mrr')).toHaveText('£20.00');
  await expect(page.locator('#an-churnRate')).toHaveText('0.0%');
  state.invalidReport = true;
  await refresh.click();
  await expect(page.locator('#an-mrr')).toHaveText('N/A');
  await expect(page.locator('#an-churnRate')).toHaveText('N/A');
  await expect(page.locator('#an-activeSubs')).toHaveText('7');
  await expect(page.locator('#an-totalRevenue')).toHaveText('£0.00');
});
