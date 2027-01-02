import { test, expect } from '@playwright/test';

const origin = 'https://admin-payments-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/utils/admin-stripe-reporting.js',
  '/assets/vendor/chart.umd.js',
  '/assets/js/pages/admin-payments-init.js',
  '/assets/js/pages/admin-analytics-init.js',
];

test('Payments view shows pending refund separately and labels a confirmed partial refund', async ({
  page,
}) => {
  const payments = [
    {
      id: 'partial',
      customerName: 'Partial fixture',
      planName: 'Pro',
      currency: 'gbp',
      amount: 100,
      refundedAmount: 25,
      status: 'partially_refunded',
      statusGroup: 'refunded',
      createdAt: '2026-12-01T00:00:00Z',
      refundOperationStatus: 'succeeded',
    },
    {
      id: 'pending',
      customerName: 'Pending fixture',
      planName: 'Pro',
      currency: 'gbp',
      amount: 100,
      refundedAmount: 0,
      status: 'succeeded',
      statusGroup: 'paid',
      createdAt: '2026-12-01T00:00:00Z',
      refundOperationStatus: 'pending',
    },
  ];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-analytics')
      return route.fulfill({ path: 'public/admin-analytics.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/payments')
      return route.fulfill({
        json: {
          items: payments,
          summary: {
            revenueBasis: {
              source: 'local_ledger',
              calendarMonthUtc: '2026-12',
              currency: 'gbp',
              status: 'confirmed',
            },
            totalRevenue: 175,
            refundedTotal: 25,
            undatedIncomeTotal: 0,
            undatedRefundTotal: 10,
            monthRevenue: -15,
            totalTransactions: 2,
            activeSubscriptions: 0,
            revenueByMonth: {},
            planDistribution: {},
          },
        },
      });
    if (url.pathname === '/api/admin/stripe-analytics')
      return route.fulfill({ json: { available: false } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`${origin}/admin-analytics?tab=payments`);
  const partial = page.getByRole('row').filter({ hasText: 'Partial fixture' });
  const pending = page.getByRole('row').filter({ hasText: 'Pending fixture' });
  await expect(partial).toContainText('Partially refunded');
  await expect(partial).toContainText('£25.00 refunded');
  await expect(pending).toContainText('Paid');
  await expect(pending).toContainText('Refund pending');
  await expect(pending).not.toContainText('£100.00 refunded');
  await expect(page.locator('#totalRevenue')).toHaveText('£175.00');
  await expect(page.locator('#monthChange')).toHaveText(
    '2026-12 UTC · Partial · dated net receipts; £10.00 refunds have no confirmed date'
  );
  await expect
    .poll(() => page.evaluate(() => window.Chart.getChart('revenueChart')?.data.datasets[0].label))
    .toBe('Dated local net receipts (£)');
});
