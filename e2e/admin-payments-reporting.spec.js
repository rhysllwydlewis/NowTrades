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

async function fixture(page) {
  const counts = { overview: 0, payments: 0 };
  const state = {
    data: { items: [], summary },
    stripe: { available: false, status: 'not_configured' },
  };
  await page.addInitScript(() => {
    window.receipts = [];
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
      return route.fulfill({ path: 'public/admin-analytics.html', contentType: 'text/html' });
    if (localScripts.includes(name))
      return route.fulfill({ path: 'public' + name, contentType: 'application/javascript' });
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
