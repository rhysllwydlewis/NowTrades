import { test, expect } from '@playwright/test';

const origin = 'https://cashout-case-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-partners-init.js',
  '/assets/js/pages/admin-cashout-requests-init.js',
];

test('cashout queue fetches private details only for the selected case and clears them on close', async ({
  page,
}) => {
  const list = [
    {
      id: 'case-one',
      partnerId: 'partner-one',
      status: 'delivered',
      method: 'amazon_voucher',
      denominationGbp: 15,
      pointsHeld: 1500,
      partnerUser: { name: 'First partner' },
      createdAt: '2026-12-01T00:00:00Z',
      deliveryEvidenceProvided: true,
      internalNotesRecorded: true,
    },
    {
      id: 'case-two',
      partnerId: 'partner-two',
      status: 'submitted',
      method: 'amazon_voucher',
      denominationGbp: 20,
      pointsHeld: 2000,
      partnerUser: { name: 'Second partner' },
      createdAt: '2026-12-02T00:00:00Z',
    },
  ];
  const requested = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-partners') {
      return route.fulfill({ path: 'public/admin-partners.html', contentType: 'text/html' });
    }
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    ) {
      return route.fulfill({ path: `public${url.pathname}` });
    }
    if (url.pathname === '/api/v1/admin/cashout-requests/ops/controls') {
      return route.fulfill({ json: { controls: {}, config: {} } });
    }
    if (url.pathname === '/api/v1/admin/cashout-requests') {
      return route.fulfill({
        json: {
          items: list,
          total: list.length,
          page: 1,
          totalPages: 1,
          statusCounts: { submitted: 1, approved: 0, processing: 0, rejected: 0, delivered: 1 },
        },
      });
    }
    if (url.pathname === '/api/v1/admin/cashout-requests/case-one') {
      requested.push('case-one');
      return route.fulfill({
        json: {
          request: {
            ...list[0],
            adminInternalNotes: 'synthetic private case note',
            adminResponseMessage: 'synthetic partner response',
            cashoutIdentityReviewNote: 'synthetic identity review',
            reconciliationReviewNote: 'synthetic ledger review',
            deliveryDetails: { reference: 'synthetic private voucher' },
          },
        },
      });
    }
    if (url.pathname === '/api/v1/admin/cashout-requests/case-two') {
      requested.push('case-two');
      return route.fulfill({ status: 503, json: { error: 'Case unavailable' } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`${origin}/admin-partners?tab=cashouts`);
  await expect(page.getByRole('button', { name: 'View request case-one' })).toBeVisible();
  expect(requested).toEqual([]);
  await expect(page.locator('body')).not.toContainText('synthetic private voucher');
  await page.getByRole('button', { name: 'View request case-one' }).click();
  const modal = page.locator('#acr-modal-overlay');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('synthetic private voucher');
  await expect(modal).toContainText('synthetic identity review');
  await expect(modal).toContainText('synthetic ledger review');
  await expect(page.locator('#acr-modal-internal-notes')).toHaveValue(
    'synthetic private case note'
  );
  expect(requested).toEqual(['case-one']);
  await page.locator('#acr-modal-close').click();
  await expect(modal).toBeHidden();
  await expect(page.locator('#acr-modal-content')).toBeEmpty();
  await expect(page.locator('#acr-modal-internal-notes')).toHaveValue('');
  await expect(page.locator('#acr-modal-response-msg')).toHaveValue('');
  await page.getByRole('button', { name: 'View request case-two' }).click();
  await expect(page.locator('#acr-toast')).toContainText('Could not open that cashout request');
  await expect(modal).toBeHidden();
  await expect(page.locator('#acr-modal-content')).toBeEmpty();
  expect(requested).toEqual(['case-one', 'case-two']);
});

test('cashout paging reaches older requests and retains real totals when filtering', async ({
  page,
}) => {
  const list = Array.from({ length: 105 }, (_, index) => ({
    id: `fixture-${String(index).padStart(3, '0')}`,
    partnerId: 'fixture-partner',
    partnerUser: { name: 'Fixture partner' },
    status: index < 103 ? 'submitted' : 'approved',
    method: 'amazon_voucher',
    denominationGbp: 15,
    pointsHeld: 1500,
    createdAt: '2027-01-01T00:00:00Z',
  }));
  const statusCounts = { submitted: 103, approved: 2, processing: 0, delivered: 0, rejected: 0 };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-partners')
      return route.fulfill({ path: 'public/admin-partners.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/v1/admin/cashout-requests/ops/controls')
      return route.fulfill({ json: { controls: {}, config: {} } });
    if (url.pathname === '/api/v1/admin/cashout-requests') {
      const status = url.searchParams.get('status');
      const current = Number(url.searchParams.get('page'));
      const limit = Number(url.searchParams.get('limit'));
      const filtered = status ? list.filter(item => item.status === status) : list;
      return route.fulfill({
        json: {
          items: filtered.slice((current - 1) * limit, current * limit),
          page: current,
          total: filtered.length,
          totalPages: Math.ceil(filtered.length / limit),
          statusCounts,
        },
      });
    }
    if (url.pathname.endsWith('/fixture-104'))
      return route.fulfill({ json: { request: list.at(-1) } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`${origin}/admin-partners?tab=cashouts`);
  const status = page.locator('#acr-page-status');
  const next = page.locator('#acr-next-page');
  await expect(status).toHaveText('Page 1 of 5 · 105 total');
  await expect(page.locator('#acr-stat-submitted')).toHaveText('103');
  for (let i = 2; i <= 5; i++) {
    await next.click();
    await expect(status).toHaveText(`Page ${i} of 5 · 105 total`);
  }
  await expect(next).toBeDisabled();
  await page.getByRole('button', { name: 'View request fixture-104' }).click();
  await expect(page.locator('#acr-modal-overlay')).toBeVisible();
  await page.locator('#acr-modal-close').click();
  await expect(status).toHaveText('Page 5 of 5 · 105 total');
  await page.locator('#acr-filter-status').selectOption('approved');
  await expect(status).toHaveText('Page 1 of 1 · 2 total');
  await expect(page.locator('#acr-stat-submitted')).toHaveText('103');
  await expect(page.locator('#acr-stat-approved')).toHaveText('2');
  await expect(page.locator('#acr-prev-page')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'View request fixture-104' })).toBeVisible();
});
