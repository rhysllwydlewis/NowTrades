import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { providerReport } from './helpers/stripe-report-fixture';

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

function growthSeries() {
  return Array.from({ length: 14 }, (_, index) => ({
    date: new Date(Date.UTC(2026, 11, 2 + index)).toISOString().slice(0, 10),
    signups: index === 13 ? 2 : 0,
    plans: index === 13 ? 1 : 0,
  }));
}

async function fixture(page, overview = false, suffix = '', styles = false) {
  const state = { hold: false, wrong: false, requests: [] };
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
  if (overview)
    await page.addInitScript(() => {
      window.__fixtureHidden = false;
      Object.defineProperty(document, 'visibilityState', {
        get: () => (window.__fixtureHidden ? 'hidden' : 'visible'),
      });
      window.AdminPayments = { start: () => {}, reload: () => {} };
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
  if (overview) scripts.push('admin-stripe-reporting.js', 'admin-analytics-init.js', 'admin-tabs.js');
  const html = readFileSync('public/admin-analytics.html', 'utf8').replace(
    '</body>',
    '<script defer src="/assets/js/pages/admin-behaviour-analytics.js"></script><script defer src="/assets/js/pages/admin-analytics-decision.js"></script></body>'
  );
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (p.startsWith('/api/')) state.requests.push(p + url.search);
    if (p === '/admin-analytics') return route.fulfill({ body: html, contentType: 'text/html' });
    if (styles && p.startsWith('/assets/css/') && p.endsWith('.css')) {
      return route.fulfill({ path: 'public' + p });
    }
    if (scripts.some(name => p.endsWith('/' + name)))
      return route.fulfill({ path: 'public' + p, contentType: 'application/javascript' });
    if (state.outage && p.startsWith('/api/')) return route.fulfill({ status: 503, json: {} });
    if (p.endsWith('/stripe-analytics')) {
      if (state.provider === 'outage') return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json:
          state.provider === 'connected'
            ? providerReport()
            : state.provider === 'mixed'
              ? providerReport(true)
              : state.provider === 'incomplete'
                ? { available: false, reportAvailable: false, status: 'incomplete' }
                : state.provider === 'unknown'
                  ? {}
                  : { available: false, status: 'not_configured' },
      });
    }
    if (p.endsWith('/metrics'))
      return route.fulfill({
        json: {
          ...(state.metricsNoSeries
            ? {}
            : {
                series: Object.hasOwn(state, 'metricsSeries')
                  ? state.metricsSeries
                  : growthSeries(),
              }),
          counts: {
            ...counts,
            messagesTotal: state.messagingUnknown ? null : counts.messagesTotal,
            proSuppliers: state.planUnknown ? null : 3,
            proPlusSuppliers: state.planUnknown ? null : 1,
          },
        },
      });
    if (p.endsWith('/timeseries'))
      return route.fulfill({
        json: {
          series: growthSeries().map((row, index) =>
            index === 13 ? { ...row, signups: 99 } : row
          ),
        },
      });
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
            retentionDays: state.retentionDays ?? 180,
            latestEventAt: '2026-12-15T19:30:10Z',
            heartbeatSeconds: 15,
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
  await page.goto(origin + '/admin-analytics' + suffix);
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
  await expect(page.locator('#an-totalRevenue')).toHaveText('£12.50');
  await expect(page.locator('#an-monthRevenue')).toHaveText('£0.00');
  await expect(page.locator('#an-activeSubs')).toHaveText('7');
  await expect(page.locator('#an-mrr')).toHaveText('£20.00');
  await expect(page.locator('#an-churnRate')).toHaveText('0.0%');
  state.invalidReport = true;
  await refresh.click();
  await expect(page.locator('#an-mrr')).toHaveText('N/A');
  await expect(page.locator('#an-churnRate')).toHaveText('N/A');
  await expect(page.locator('#an-activeSubs')).toHaveText('7');
  await expect(page.locator('#an-totalRevenue')).toHaveText('£12.50');
});

test('messenger count outage leaves confirmed platform counts available without reporting zero', async ({
  page,
}) => {
  const state = await fixture(page, true);
  const badge = page.locator('#analyticsLiveRefreshStatus');
  await expect(badge).toContainText('Current');
  await expect(page.locator('#an-messagesTotal')).toHaveText('2');
  state.messagingUnknown = true;
  await page.locator('#analyticsRefreshBtn').click();
  await expect(page.locator('#an-messagesTotal')).toHaveText('—');
  await expect(page.locator('#an-usersTotal')).toHaveText('2');
  await expect(badge).toContainText('Some reports unavailable');
  state.messagingUnknown = false;
  await page.locator('#analyticsRefreshBtn').click();
  await expect(page.locator('#an-messagesTotal')).toHaveText('2');
  await expect(badge).toContainText('Current');
});

test('trade plan metrics distinguish Pro and Pro+ and keep other counts usable during plan-source failure', async ({
  page,
}) => {
  const state = await fixture(page, true);
  const badge = page.locator('#analyticsLiveRefreshStatus');
  await expect(badge).toContainText('Current');
  await expect(page.locator('#an-suppliersProTotal')).toHaveText('3');
  await expect(page.locator('#an-suppliersProPlus')).toHaveText('Pro+ access: 1');
  state.planUnknown = true;
  await page.locator('#analyticsRefreshBtn').click();
  await expect(page.locator('#an-suppliersProTotal')).toHaveText('—');
  await expect(page.locator('#an-suppliersProPlus')).toHaveText('Pro+ access: —');
  await expect(page.locator('#an-usersTotal')).toHaveText('2');
  await expect(badge).toContainText('Some reports unavailable');
  state.planUnknown = false;
  await page.locator('#analyticsRefreshBtn').click();
  await expect(badge).toContainText('Current');
});

for (const width of [320, 1440]) {
  test(`trade overview distinguishes published reviews, missing ratings and unavailable source at ${width}px`, async ({
    page,
  }) => {
    const id = 'trade-reporting-fixture';
    let reviewMetrics = { approvedCount: 12, averageRating: 3.5 };
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/admin-supplier-detail')
        return route.fulfill({
          path: 'public/admin-supplier-detail.html',
          contentType: 'text/html',
        });
      if (
        ['/assets/js/admin-shared.js', '/assets/js/pages/admin-supplier-detail-init.js'].includes(
          url.pathname
        ) ||
        (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
      )
        return route.fulfill({ path: `public${url.pathname}` });
      if (url.pathname.endsWith('.js'))
        return route.fulfill({ body: '', contentType: 'application/javascript' });
      if (url.pathname === '/api/admin/suppliers/' + id)
        return route.fulfill({
          json: { supplier: { id, name: 'Fixture trade', reviewMetrics, healthScore: 0 } },
        });
      return route.fulfill({ json: { items: [], packages: [], photos: [], reviews: [] } });
    });
    const openAnalytics = async () => {
      await page.goto(origin + '/admin-supplier-detail?id=' + id);
      await page.locator('[data-tab="analytics"]').click();
    };
    await openAnalytics();
    await expect(page.locator('#publishedReviews')).toHaveText('12');
    await expect(page.locator('#avgRating')).toHaveText('3.50');
    await expect(page.locator('#ratingSource')).toHaveText('Published rating · All time');
    await expect(page.locator('#healthScore')).toHaveText('0/100');
    await expect(page.locator('#totalViews, #totalBookings')).toHaveCount(0);
    reviewMetrics = { approvedCount: 0, averageRating: null };
    await openAnalytics();
    await expect(page.locator('#publishedReviews')).toHaveText('0');
    await expect(page.locator('#avgRating')).toHaveText('—');
    await expect(page.locator('#ratingSource')).toHaveText('No published ratings');
    reviewMetrics = null;
    await openAnalytics();
    await expect(page.locator('#ratingSource')).toHaveText('Review data unavailable');
    await expect(page.locator('#publishedReviews')).toHaveText('—');
    await expect(page.locator('#avgRating')).toHaveText('—');
  });
}
test('compact behaviour analytics prioritizes reporting controls and keeps definitions available', async ({
  page,
}) => {
  const state = await fixture(page, false, '', true);
  state.retentionDays = 7;
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [768, 100],
    [1440, 100],
    [320, 200],
    [390, 200],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(origin + '/admin-analytics');
    await page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
    const section = page.locator('#behaviourAnalyticsSection');
    const range = section.locator('#behaviourAnalyticsRange');
    await expect(range).toHaveValue('30');
    await expect(section.locator('#baPageViews')).toHaveText('3,000');
    await expect(section.locator('#behaviourAnalyticsStatus')).toBeVisible();
    const coverage = section.getByRole('group', { name: 'Analytics data coverage' });
    await expect(coverage.locator('#baRetention')).toBeVisible();
    await expect(coverage.locator('#baRetention')).toHaveText('7 days');
    await expect(coverage.locator('#baLatestEvent')).toBeVisible();
    await expect(coverage.locator('#baLastRefreshed')).toBeVisible();
    await expect(coverage).toContainText('Report through');
    await expect(page.locator('#analyticsComparisonGrid')).toContainText('comparison unavailable');
    expect(await coverage.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    const help = section.locator('.behaviour-coverage-help');
    await expect(help).not.toHaveAttribute('open', '');
    expect(
      await range.evaluate(
        el =>
          el.compareDocumentPosition(document.querySelector('.behaviour-kpi-grid')) &
          Node.DOCUMENT_POSITION_FOLLOWING
      )
    ).toBeTruthy();
    expect(
      await section
        .locator('.behaviour-kpi-grid')
        .evaluate(
          el =>
            el.compareDocumentPosition(document.querySelector('.behaviour-coverage-help')) &
            Node.DOCUMENT_POSITION_FOLLOWING
        )
    ).toBeTruthy();
    const rect = await range.boundingBox();
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    await expect(section.locator('.behaviour-overview__trust')).toHaveCount(0);
    await help.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(help).toHaveAttribute('open', '');
    await expect(help).toContainText('admin traffic is excluded');
    await expect(help.locator('#baHeartbeat')).toBeVisible();
  }
});

test('deep-linked Payments and hidden Overview issue no background reports; activation reads once', async ({
  page,
}) => {
  await page.clock.install();
  const state = await fixture(page, true, '?tab=payments');
  const badge = page.locator('#analyticsLiveRefreshStatus');
  const currentReads = () =>
    state.requests.filter(path =>
      /stripe-analytics|analytics\/behaviour\/admin|homepage\/manager|\/metrics|\/revenue/.test(
        path
      )
    );
  await expect(page.locator('#panel-payments')).toBeVisible();
  await expect(badge).toBeHidden();
  await page.clock.fastForward(31000);
  expect(currentReads()).toEqual([]);
  await page.locator('#tab-overview').click();
  await expect(badge).toContainText('Current');
  const first = currentReads();
  expect(first.length).toBe(7);
  expect(new Set(first).size).toBe(first.length);
  await page.locator('#tab-payments').click();
  await page.clock.fastForward(31000);
  expect(currentReads()).toEqual(first);
  await page.locator('#tab-overview').click();
  await expect(badge).toContainText('Current');
  expect(currentReads().length).toBe(14);
  await page.evaluate(() => {
    window.__fixtureHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(badge).toContainText('Paused');
  await page.clock.fastForward(31000);
  expect(currentReads().length).toBe(14);
  await page.evaluate(() => {
    window.__fixtureHidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(badge).toContainText('Current');
  expect(currentReads().length).toBe(21);
});

test('reselecting an in-flight period shares exact current and previous reads', async ({
  page,
}) => {
  const state = await fixture(page, true);
  await expect(page.locator('#analyticsExportCsv')).toBeEnabled();
  const range = page.locator('#behaviourAnalyticsRange');
  state.hold = true;
  await range.selectOption('90');
  await expect.poll(() => state.requests.filter(path => path.includes('days=90')).length).toBe(2);
  await range.selectOption('7');
  await expect(page.locator('#baSessions')).toHaveText('70');
  await range.selectOption('90');
  await expect(page.locator('#analyticsExportCsv')).toBeDisabled();
  expect(state.requests.filter(path => path.includes('days=90'))).toHaveLength(2);
  state.release();
  await expect(page.locator('#baSessions')).toHaveText('900');
  await expect(page.locator('#analyticsExportCsv')).toBeEnabled();
});

test('combined platform report reuses its growth series and falls back only when absent', async ({
  page,
}) => {
  const state = await fixture(page, true);
  await expect(page.locator('#analyticsLiveRefreshStatus')).toContainText('Current');
  await expect(page.locator('#an-timeseriesBody')).toContainText('2026-12-15');
  expect(state.requests.filter(path => path.endsWith('/metrics/timeseries'))).toHaveLength(0);
  state.metricsNoSeries = true;
  await page.locator('#analyticsRefreshBtn').click();
  await expect(page.locator('#an-timeseriesBody tr').last()).toContainText('99');
  await expect(page.locator('#analyticsLiveRefreshStatus')).toContainText('Current');
  await expect(page.locator('#an-timeseriesBody tr')).toHaveCount(14);
  expect(state.requests.filter(path => path.endsWith('/metrics/timeseries'))).toHaveLength(1);
});

test('an incomplete or malformed growth range cannot make Overview report Current', async ({
  page,
}) => {
  const state = await fixture(page, true);
  const badge = page.locator('#analyticsLiveRefreshStatus');
  const body = page.locator('#an-timeseriesBody');
  const refresh = page.locator('#analyticsRefreshBtn');
  await expect(badge).toContainText('Current');
  await expect(body.locator('tr')).toHaveCount(14);
  for (const series of [
    [],
    null,
    growthSeries().slice(1),
    growthSeries().map((row, index) => (index === 4 ? { ...row, date: '2026-12-05' } : row)),
    growthSeries().map((row, index) => (index === 4 ? { ...row, date: '2026-02-31' } : row)),
    growthSeries().map((row, index) => (index === 4 ? { ...row, signups: null } : row)),
  ]) {
    state.metricsSeries = series;
    await refresh.click();
    await expect(badge).toContainText('Some reports unavailable');
    await expect(body).toContainText('Failed to load timeseries data');
    await expect(page.locator('#an-usersTotal')).toHaveText('2');
  }
  expect(state.requests.filter(path => path.endsWith('/metrics/timeseries'))).toHaveLength(0);
  state.metricsSeries = growthSeries();
  await refresh.click();
  await expect(body.locator('tr')).toHaveCount(14);
  await expect(badge).toContainText('Current');
});

test('mixed provider receipts retain currency units and incomplete lists withdraw totals', async ({
  page,
}) => {
  const state = await fixture(page, true);
  await expect(page.locator('#stripeStatusBadge')).toHaveText('Not configured');
  state.provider = 'mixed';
  await page.locator('#analyticsRefreshBtn').click();
  await expect(page.locator('#stripeStatusBadge')).toHaveText('Connected');
  await expect(page.locator('#an-totalRevenue')).toHaveText('£123.45 JPY 900 USD 25.00');
  await expect(page.locator('#an-monthRevenue')).toHaveText('£120.00 JPY 800 USD 18.00');
  await expect(page.locator('#an-availableBalance')).toHaveText('£1.00 JPY 900 -USD 0.75');
  await expect(page.locator('#an-activeSubsLabel')).toHaveText('Active subscriptions (Stripe)');
  await expect(page.locator('#an-activeSubs')).toHaveText('7');
  state.provider = 'incomplete';
  await page.locator('#analyticsRefreshBtn').click();
  await expect(page.locator('#stripeStatusBadge')).toHaveText('Incomplete');
  await expect(page.locator('#an-totalRevenue')).toHaveText('N/A');
  await expect(page.locator('#an-monthRevenue')).toHaveText('N/A');
  await expect(page.locator('#an-availableBalance')).toHaveText('N/A');
  await expect(page.locator('#an-activeSubsLabel')).toHaveText('Active / trialling (local)');
  await expect(page.locator('#an-activeSubs')).toHaveText('2');
});
