import { expect, test } from '@playwright/test';
import { providerReport } from './helpers/stripe-report-fixture';

const origin = 'https://payment-report.test';
const localScripts = [
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/utils/admin-stripe-reporting.js',
  '/assets/js/pages/admin-payments-init.js',
  '/assets/js/pages/admin-analytics-init.js',
];
const summary = {
  revenueBasis: {
    source: 'local_ledger',
    calendarMonthUtc: '2027-01',
    currency: 'gbp',
    status: 'confirmed',
  },
  undatedIncomeTotal: 0,
  undatedRefundTotal: 0,
  totalRevenue: 0,
  monthRevenue: 0,
  totalTransactions: 0,
  activeSubscriptions: 0,
  refundedTotal: 0,
  revenueByMonth: {},
  planDistribution: {},
};

async function fixture(page, charts = false, styles = false) {
  const counts = { overview: 0, payments: 0 };
  const state = {
    data: { items: [], summary },
    stripe: { available: false, status: 'not_configured' },
  };
  await page.addInitScript(() => {
    window.receipts = [];
    window.copiedReference = null;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: value => {
          window.copiedReference = value;
          return Promise.resolve();
        },
      },
    });
    window.AdminShared = {
      api: async path => {
        const response = await fetch(path);
        if (!response.ok) throw Error('Fixture unavailable');
        return response.json();
      },
      escapeHtml: value => String(value),
      showToast: (message, level) => window.receipts.push({ message, level }),
    };
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const name = url.pathname;
    if (name === '/admin-analytics')
      return route.fulfill({
        path: 'public/admin-analytics.html',
        contentType: 'text/html',
      });
    if (localScripts.includes(name) || (charts && name === '/assets/vendor/chart.umd.js'))
      return route.fulfill({
        path: 'public' + name,
        contentType: 'application/javascript',
      });
    if (styles && name.startsWith('/assets/css/') && name.endsWith('.css'))
      return route.fulfill({ path: 'public' + name, contentType: 'text/css' });
    if (name.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (name === '/api/admin/payments') {
      counts.payments++;
      return route.fulfill({
        status: state.data ? 200 : 503,
        json: state.data || { error: 'unavailable' },
      });
    }
    if (name === '/api/admin/stripe-analytics')
      return route.fulfill({ status: state.stripe ? 200 : 503, json: state.stripe || {} });
    if (name === '/api/admin/metrics') counts.overview++;
    return route.fulfill({ json: {} });
  });
  return { counts, state };
}

test('payment source failure never becomes zero or success, and recovers on retry', async ({
  page,
}) => {
  const { state } = await fixture(page);
  await page.goto(origin + '/admin-analytics?tab=payments');
  await expect(page.locator('#totalRevenue')).toHaveText('£0.00');
  await expect(page.locator('#paymentsTableBody')).toContainText('No payments recorded');
  state.data = null;
  await page.locator('#refreshBtn').click();
  await expect(page.locator('#totalRevenue')).toHaveText('—');
  await expect(page.locator('#paymentsCount')).toContainText('Last successful refresh:');
  await expect(page.locator('#paymentsTableBody')).toContainText('unavailable');
  await expect.poll(() => page.evaluate(() => window.receipts.at(-1)?.level)).toBe('error');
  state.data = {
    summary: { ...summary, totalTransactions: 1 },
    items: [{ id: 'fixture', status: 'paid', statusGroup: 'paid' }],
  };
  state.stripe = null;
  await page.locator('#refreshBtn').click();
  await expect(page.locator('#stripeStatus')).toHaveText('Unavailable');
  await expect(page.locator('#totalTransactions')).toHaveText('1');
  await page.locator('#statusFilter').selectOption('failed');
  await expect(page.locator('#paymentsTableBody')).toContainText('No payments match these filters');
  await expect.poll(() => page.evaluate(() => window.receipts.at(-1)?.level)).toBe('warning');
});

for (const first of ['overview', 'payments']) {
  test('navbar refresh follows active tab after initial ' + first, async ({ page }) => {
    const { counts } = await fixture(page);
    await page.goto(origin + '/admin-analytics?tab=' + first);
    await expect(page.locator('#tab-' + first)).toHaveAttribute('aria-selected', 'true');
    for (const tab of ['overview', 'payments', 'overview']) {
      await page.locator('#tab-' + tab).click();
      await expect(page.locator('#tab-' + tab)).toHaveAttribute('aria-selected', 'true');
      if (tab === 'payments')
        await expect(page.locator('#paymentsCount')).toHaveText('Showing 0 of 0 payments');
      await expect(page.locator('#analyticsRefreshBtn')).toBeEnabled();
      const header = page.locator('#analyticsRefreshBtn');
      const freshness = page.locator('#analyticsLiveRefreshStatus');
      if (tab === 'payments') {
        await expect(header).toHaveAccessibleName('Refresh payment records');
        await expect(header).toHaveAttribute('title', 'Refresh payment records');
        await expect(freshness).toBeHidden();
      } else {
        await expect(header).toHaveAccessibleName(/Refresh overview/);
        await expect(freshness).toBeVisible();
      }
      const before = { ...counts };
      await page.evaluate(() => window.refreshDashboardData());
      await expect.poll(() => counts[tab]).toBe(before[tab] + 1);
      const other = tab === 'overview' ? 'payments' : 'overview';
      expect(counts[other]).toBe(before[other]);
    }
  });
}

test('provider net receipts stay separate from local accounting amounts', async ({ page }) => {
  const { state } = await fixture(page);
  state.stripe = providerReport(true);
  await page.goto(origin + '/admin-analytics?tab=payments');
  await expect(page.locator('#stripeStatus')).toHaveText('Connected');
  await expect(page.locator('#monthRevenue')).toHaveText('£0.00');
  await expect(page.locator('#monthChange')).toContainText('2027-01 UTC');
  await expect(page.locator('#monthChange')).not.toContainText('Stripe');
  await expect(page.locator('#providerRollingReceipts')).toHaveText(
    'Stripe net receipts (rolling 30 days): £120.00; JPY 800; USD 18.00'
  );
  state.stripe = { available: false, reportAvailable: false, status: 'incomplete' };
  await page.locator('#refreshBtn').click();
  await expect(page.locator('#stripeStatus')).toHaveText('Incomplete');
  await expect(page.locator('#monthRevenue')).toHaveText('£0.00');
  await expect(page.locator('#monthChange')).not.toContainText('USD');
  await expect(page.locator('#providerRollingReceipts')).toHaveText(
    'Stripe net receipts (rolling 30 days): N/A'
  );
});

test('contradictory provider currency and empty charge evidence never display as connected', async ({
  page,
}) => {
  const { state } = await fixture(page);
  state.stripe = providerReport(true);
  await page.goto(origin + '/admin-analytics?tab=payments');
  await expect(page.locator('#stripeStatus')).toHaveText('Connected');
  for (const corrupt of [
    report => {
      report.chargeTotals = [];
    },
    report => {
      report.chargeTotals.find(row => row.currency === 'usd').minorUnitExponent = 0;
    },
  ]) {
    state.stripe = providerReport(true);
    corrupt(state.stripe);
    await page.locator('#refreshBtn').click();
    await expect(page.locator('#stripeStatus')).toHaveText('Unknown');
    await expect(page.locator('#monthRevenue')).toHaveText('£0.00');
    await expect(page.locator('#monthChange')).not.toContainText('Stripe');
    await expect(page.locator('#providerRollingReceipts')).toHaveText(
      'Stripe net receipts (rolling 30 days): N/A'
    );
    state.stripe = providerReport(true);
    await page.locator('#refreshBtn').click();
    await expect(page.locator('#stripeStatus')).toHaveText('Connected');
    await expect(page.locator('#monthChange')).not.toContainText('Stripe');
    await expect(page.locator('#providerRollingReceipts')).toContainText('JPY 800; USD 18.00');
  }
});

for (const width of [320, 1440]) {
  test(`payment chart tables match confirmed data and preserve full copyable references at ${width}px`, async ({
    page,
  }) => {
    const charts = width === 1440;
    const { state } = await fixture(page, charts, true);
    await page.setViewportSize({ width, height: 900 });
    // Use the server's reported UTC month, deliberately unlike the browser clock.
    const month = '2026-08';
    const previous = '2026-07';
    const fullRef = 'fixture-payment-local-reference-20270101-A-123456789';
    state.data = {
      items: [
        {
          id: fullRef,
          customerName: 'Fixture payment',
          statusGroup: 'paid',
          status: 'paid',
          amount: null,
          createdAt: '2026-12-01T00:00:00Z',
        },
        {
          id: 'fixture-zero',
          customerName: 'Fixture known zero',
          statusGroup: 'paid',
          status: 'paid',
          amount: 0,
          amountCurrency: 'gbp',
          createdAt: '2026-12-01T00:00:00Z',
        },
      ],
      summary: {
        ...summary,
        revenueBasis: { ...summary.revenueBasis, calendarMonthUtc: month },
        totalRevenue: 123.45,
        monthRevenue: -5.25,
        totalTransactions: 2,
        activeSubscriptions: 3,
        refundedTotal: 5.25,
        undatedRefundTotal: 1.2,
        revenueByMonth: { [month]: -5.25, [previous]: 128.7 },
        planDistribution: { pro_monthly: 2, pro_plus_monthly: 1 },
      },
    };
    await page.goto(origin + '/admin-analytics?tab=payments');
    const revenue = page.locator('#revenueChartData');
    const plans = page.locator('#plansChartData');
    await expect(page.locator('#totalTransactions')).toHaveText('2');
    if (charts) {
      await expect
        .poll(() => page.evaluate(() => Boolean(window.Chart?.getChart('revenueChart'))))
        .toBe(true);
      await revenue.locator('summary').click();
      await plans.locator('summary').click();
      const rendered = await page.evaluate(() => {
        const chart = window.Chart.getChart('revenueChart');
        return {
          labels: chart.data.labels,
          amounts: chart.data.datasets[0].data,
        };
      });
      const rowText = await revenue
        .locator('tbody tr')
        .evaluateAll(rows => rows.map(row => Array.from(row.cells).map(cell => cell.textContent)));
      const currency = new Intl.NumberFormat('en-GB', {
        style: 'currency',
        currency: 'GBP',
      });
      expect(rowText).toEqual(
        rendered.labels.map((label, index) => [label, currency.format(rendered.amounts[index])])
      );
      const distribution = await page.evaluate(() => {
        const chart = window.Chart.getChart('plansChart');
        return chart.data.labels.map((label, i) => [label, String(chart.data.datasets[0].data[i])]);
      });
      expect(
        await plans
          .locator('tbody tr')
          .evaluateAll(rows => rows.map(row => Array.from(row.cells).map(cell => cell.textContent)))
      ).toEqual(distribution);
    } else {
      await expect(revenue).toHaveAttribute('open', '');
      await expect(plans).toHaveAttribute('open', '');
      await expect(page.locator('#revenueChart')).toBeHidden();
    }
    await expect(revenue.locator('tbody tr')).toHaveCount(12);
    await expect(revenue.locator('tbody tr').last()).toContainText('Aug 2026');
    await expect(revenue.locator('tbody tr').last()).toContainText('-£5.25');
    await expect(revenue.locator('tbody tr').nth(10)).toContainText('£128.70');
    await expect(page.locator('#revenueChartDataHeading')).toHaveText(
      'Dated local net receipts (£)'
    );
    await expect(plans.getByRole('row').filter({ hasText: 'Pro Monthly' })).toContainText('2');
    await expect(plans.getByRole('row').filter({ hasText: 'Pro+ Monthly' })).toContainText('1');
    const row = page.getByRole('row').filter({ hasText: 'Fixture payment' });
    await expect(row.locator('[data-payment-reference]')).toHaveText(fullRef);
    await expect(row).toContainText('Amount unavailable');
    await expect(row).toContainText('Invoice view unavailable');
    await expect(row.getByRole('link')).toHaveCount(0);
    await expect(page.getByRole('row').filter({ hasText: 'Fixture known zero' })).toContainText(
      '£0.00'
    );
    await row.getByRole('button', { name: 'Copy reference' }).click();
    expect(await page.evaluate(() => window.copiedReference)).toBe(fullRef);
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error('Fixture denied'));
    });
    await row.getByRole('button', { name: 'Copy reference' }).click();
    await expect
      .poll(() => page.evaluate(() => window.receipts.at(-1)?.message))
      .toBe('Select the full reference to copy it.');
    await expect(row.locator('[data-payment-reference]')).toHaveText(fullRef);
    await expect(page.locator('#revenueChart')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('#plansChart')).toHaveAttribute('aria-hidden', 'true');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width + 1
    );
    await page.locator('#statusFilter').selectOption('failed');
    await expect(page.locator('#paymentsTableBody')).toContainText(
      'No payments match these filters'
    );
    await expect(revenue.locator('tbody tr').last()).toContainText('-£5.25');
    state.data.summary = {
      ...state.data.summary,
      revenueBasis: {
        ...state.data.summary.revenueBasis,
        status: 'amount_unconfirmed',
      },
    };
    await page.locator('#refreshBtn').click();
    await expect(revenue).toContainText('Revenue data unavailable');
    await expect(page.locator('#revenueChart')).toBeHidden();
    await expect(page.locator('#totalTransactions')).toHaveText('2');
    await expect(plans.getByRole('row').filter({ hasText: 'Pro Monthly' })).toContainText('2');
    state.data.summary = {
      ...state.data.summary,
      revenueBasis: { ...state.data.summary.revenueBasis, status: 'confirmed' },
      revenueByMonth: { [month]: null },
      planDistribution: { pro_monthly: 2 },
    };
    await page.locator('#refreshBtn').click();
    await expect(revenue).toContainText('Revenue data unavailable');
    await expect(plans).toContainText('Plan distribution unavailable');
    await expect(page.locator('#totalTransactions')).toHaveText('2');
    state.data = null;
    await page.locator('#refreshBtn').click();
    await expect(page.locator('#paymentsTableBody')).toContainText('unavailable');
    await expect(revenue).not.toContainText('£128.70');
    await expect(plans).not.toContainText('Pro Monthly');
  });
}
