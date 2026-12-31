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
      return route.fulfill({ json: { items: list, total: list.length } });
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
