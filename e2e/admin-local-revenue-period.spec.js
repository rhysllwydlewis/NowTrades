import { expect, test } from '@playwright/test';
import { buildPaymentsView } from '../services/adminPaymentsView';

const origin = 'https://local-receipts-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/utils/admin-stripe-reporting.js',
  '/assets/vendor/chart.umd.js',
  '/assets/js/pages/admin-payments-init.js',
  '/assets/js/pages/admin-analytics-init.js',
];

const fixtureInvoices = currency => [
  { status: 'paid', amount: 100, paidAt: '2026-12-20T00:00:00Z', currency: 'gbp' },
  { status: 'paid', amount: 25, paidAt: '2027-01-03T00:00:00Z', currency },
  { status: 'paid', amount: 10, paidAt: '2026-11-30T00:00:00Z', currency: 'gbp' },
];
const payment = {
  id: 'fixture-payment',
  userId: 'fixture-user',
  status: 'partially_refunded',
  amount: 10,
  currency: 'gbp',
  createdAt: '2026-12-31T23:59:59Z',
  metadata: {
    refundAmount: 5,
    refundHistory: [{ fromMinor: 0, toMinor: 500, date: '2027-01-01T00:00:00Z' }],
  },
};
const fixtureLedger = (currency, missingDate, malformedAmount) =>
  buildPaymentsView({
    invoices: fixtureInvoices(currency).map((invoice, index) =>
      index === 1
        ? {
            ...invoice,
            paidAt: missingDate ? null : invoice.paidAt,
            createdAt: invoice.paidAt,
            amount: malformedAmount ? 'unknown' : invoice.amount,
          }
        : invoice
    ),
    payments: [payment],
    users: [{ id: 'fixture-user', name: 'Synthetic account' }],
    subscriptions: [{ status: 'active', plan: 'pro', billingInterval: 'month' }],
    now: new Date('2027-01-15T12:00:00Z'),
  });

for (const width of [390, 1440]) {
  test(`Local ledger periods and subscription estimate are independent at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    let currency = 'gbp';
    let missingDate = false;
    let malformedAmount = false;
    const writes = [];
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') {
        writes.push(url.pathname);
        return route.abort();
      }
      if (url.pathname === '/admin-analytics')
        return route.fulfill({ path: 'public/admin-analytics.html', contentType: 'text/html' });
      if (scripts.includes(url.pathname)) return route.fulfill({ path: `public${url.pathname}` });
      if (url.pathname.startsWith('/assets/css/'))
        return route.fulfill({ path: `public${url.pathname}` });
      if (url.pathname === '/api/admin/payments')
        return route.fulfill({ json: fixtureLedger(currency, missingDate, malformedAmount) });
      if (url.pathname === '/api/admin/stripe-analytics')
        return route.fulfill({ json: { available: false, status: 'not_configured' } });
      if (url.pathname === '/api/v2/admin/revenue')
        return route.fulfill({
          json: {
            success: true,
            revenue: { mrr: 35, activeSubscriptions: 2 },
            churn: { churnRate: 0 },
          },
        });
      if (url.pathname.endsWith('.js'))
        return route.fulfill({ body: '', contentType: 'application/javascript' });
      return route.fulfill({ json: {} });
    });
    await page.goto(`${origin}/admin-analytics?tab=payments`);
    await expect(page.locator('#totalRevenue')).toHaveText('£140.00');
    await expect(page.locator('#monthRevenue')).toHaveText('£20.00');
    await expect(
      page.getByRole('heading', { name: 'Local net receipts (all recorded)' })
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Local net receipts (calendar month)' })
    ).toBeVisible();
    await expect(page.locator('#monthChange')).toContainText('2027-01 UTC');
    await expect(page.locator('#providerRollingReceipts')).toHaveText(
      'Stripe net receipts (rolling 30 days): N/A'
    );
    await expect(page.locator('#paymentsTableBody')).toContainText('Synthetic account');
    await expect(page.locator('#paymentsTableBody')).toContainText('£5.00 refunded');

    currency = 'usd';
    await page.locator('#refreshBtn').click();
    await expect(page.locator('#totalRevenue')).toHaveText('N/A');
    await expect(page.locator('#monthRevenue')).toHaveText('N/A');
    await expect(page.locator('#revenueChange')).toContainText('currency unconfirmed');
    await expect(page.locator('#revenueChart')).toBeHidden();
    await expect(page.locator('#revenueChartEvidence')).toHaveText(
      'Local revenue series unavailable.'
    );
    await expect(page.locator('#totalTransactions')).toHaveText('1');
    await expect(page.locator('#activeSubscriptions')).toHaveText('1');
    await expect(page.locator('#paymentsTableBody')).toContainText('Synthetic account');
    await expect(page.locator('#paymentsTableBody')).toContainText('£5.00 refunded');

    currency = 'gbp';
    missingDate = true;
    await page.locator('#refreshBtn').click();
    await expect(page.locator('#totalRevenue')).toHaveText('£140.00');
    await expect(page.locator('#monthRevenue')).toHaveText('-£5.00');
    await expect(page.locator('#monthChange')).toContainText(
      'Partial · dated net receipts; £25.00 receipts have no confirmed date'
    );
    await expect(page.locator('#revenueChartEvidence')).toContainText('Partial dated series');
    missingDate = false;
    malformedAmount = true;
    await page.locator('#refreshBtn').click();
    await expect(page.locator('#totalRevenue')).toHaveText('N/A');
    await expect(page.locator('#revenueChange')).toContainText('amount unconfirmed');
    await expect(page.locator('#totalTransactions')).toHaveText('1');
    malformedAmount = false;
    await page.locator('#refreshBtn').click();
    await expect(page.locator('#totalRevenue')).toHaveText('£140.00');
    await expect(page.locator('#monthRevenue')).toHaveText('£20.00');
    await expect(page.locator('#revenueChartEvidence')).toHaveText('');
    await page.locator('#tab-overview').click();
    await expect(page.locator('#an-mrr')).toHaveText('£35.00');
    await expect(
      page.getByText('Estimated monthly recurring revenue', { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText('Local active/trialling plan prices · monthly equivalent, not receipts', {
        exact: true,
      })
    ).toBeVisible();
    expect(writes).toEqual([]);
  });
}
