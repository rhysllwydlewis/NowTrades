import { expect, test } from '@playwright/test';
import { readFileSync, existsSync } from 'node:fs';
const origin = 'https://growth-quality.test';
const scripts = [
  'admin-analytics-init.js',
  'admin-analytics-decision.js',
  'admin-behaviour-analytics.js',
  'admin-stripe-reporting.js',
  'admin-tabs.js',
];
const counts = Object.fromEntries(
  [
    'usersTotal',
    'signupsLast7Days',
    'signupsLast30Days',
    'suppliersTotal',
    'proSuppliers',
    'proPlusSuppliers',
    'packagesTotal',
    'featuredPackages',
    'plansTotal',
    'messagesTotal',
    'pendingSuppliers',
    'pendingPackages',
  ].map(k => [k, 2])
);
function growth(unknownSignupDates = 0, unknownPlanDates = 0) {
  return {
    series: Array.from({ length: 14 }, (_, i) => ({
      date: new Date(Date.parse('2026-12-15T00:00:00Z') - (13 - i) * 86400000)
        .toISOString()
        .slice(0, 10),
      signups: i === 0 ? 3 : i === 13 ? 2 : 0,
      plans: i === 0 ? 1 : i === 13 ? 4 : 0,
    })),
    coverage: { timeZone: 'UTC', unknownSignupDates, unknownPlanDates },
  };
}
function summary(days, offset) {
  const end = Date.parse('2026-12-15T19:32:10Z') - offset * 86400000;
  return {
    periodDays: days,
    window: {
      start: new Date(end - days * 86400000).toISOString(),
      end: new Date(end).toISOString(),
      offsetDays: offset,
    },
    totals: { sessions: days * 10, pageViews: days * 100 },
    decision: { conversions: { byType: [] } },
  };
}
async function fixture(page) {
  const state = { growth: growth(), writes: 0 };
  await page.addInitScript(() => {
    window.AdminPayments = { start: () => {}, reload: () => {} };
    window.AdminShared = {
      api: async path => {
        const response = await fetch(path);
        if (!response.ok) throw Error('Fixture unavailable');
        return response.json();
      },
      showToast: () => {},
    };
  });
  const html = readFileSync('public/admin-analytics.html', 'utf8').replace(
    '</body>',
    '<script defer src="/assets/js/pages/admin-behaviour-analytics.js"></script><script defer src="/assets/js/pages/admin-analytics-decision.js"></script></body>'
  );
  await page.route('**/*', route => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== 'GET') {
      state.writes++;
      return route.abort();
    }
    const p = url.pathname;
    if (p === '/admin-analytics') return route.fulfill({ body: html, contentType: 'text/html' });
    if (scripts.some(name => p.endsWith('/' + name)) && existsSync('public' + p))
      return route.fulfill({ path: 'public' + p, contentType: 'application/javascript' });
    if (p.endsWith('.css') && existsSync('public' + p))
      return route.fulfill({ path: 'public' + p, contentType: 'text/css' });
    if (p.endsWith('/timeseries'))
      return route.fulfill({ status: state.growth === null ? 503 : 200, json: state.growth || {} });
    if (p.endsWith('/metrics')) return route.fulfill({ json: { counts } });
    if (p.endsWith('/stripe-analytics'))
      return route.fulfill({
        json: { available: false, reportAvailable: false, status: 'not_configured' },
      });
    if (p.endsWith('/revenue'))
      return route.fulfill({
        json: {
          revenue: { mrr: 20, activeSubscriptions: 2 },
          // A fully confirmed subscription receipt keeps the growth fixture's
          // unrelated Overview freshness dependency available.
          churn: {
            source: 'stored_subscription_snapshot',
            activeAtStart: 2,
            canceled: 0,
            retained: 2,
            unknownRecords: 0,
            coverage: 'complete',
            churnRate: '0.00',
          },
        },
      });
    if (p.endsWith('/summary'))
      return route.fulfill({
        json: {
          summary: summary(
            Number(url.searchParams.get('days')),
            Number(url.searchParams.get('offsetDays'))
          ),
        },
      });
    if (p.endsWith('/status'))
      return route.fulfill({
        json: {
          status: {
            enabled: true,
            eventCount: 2,
            retentionDays: 180,
            earliestEventAt: '2025-01-01',
            latestEventAt: '2026-12-15T19:30:10Z',
            heartbeatSeconds: 15,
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
test('valid growth buckets stay visible with date-quality exclusions; malformed and unavailable reports never invent zero', async ({
  page,
}) => {
  const state = await fixture(page);
  const body = page.locator('#an-timeseriesBody');
  const note = page.locator('#an-growthCoverage');
  const refresh = page.locator('#analyticsRefreshBtn');
  const badge = page.locator('#analyticsLiveRefreshStatus');
  await expect(body.locator('tr')).toHaveCount(14);
  await expect(body.locator('tr').first()).toHaveText('2026-12-02 3 1');
  await expect(body.locator('tr').last()).toHaveText('2026-12-15 2 4');
  await expect(note).toBeHidden();
  await expect(badge).toContainText('Current');
  state.growth = growth(2, 3);
  await refresh.click();
  await expect(note).toContainText('2 signup records, 3 plan records');
  await expect(note).toContainText('any age');
  await expect(body.locator('tr')).toHaveCount(14);
  await expect(body.locator('tr').first()).toHaveText('2026-12-02 3 1');
  await expect(badge).toContainText('Some reports unavailable');
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await note.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  state.growth = growth();
  state.growth.series[0].signups = null;
  await refresh.click();
  await expect(body).toContainText('Failed to load timeseries data');
  await expect(note).toBeHidden();
  await expect(body.locator('tr')).toHaveCount(1);
  state.growth = null;
  await refresh.click();
  await expect(body).toContainText('Failed to load timeseries data');
  state.growth = growth();
  await refresh.click();
  await expect(body.locator('tr')).toHaveCount(14);
  await expect(note).toBeHidden();
  await expect(badge).toContainText('Current');
  expect(state.writes).toBe(0);
});
