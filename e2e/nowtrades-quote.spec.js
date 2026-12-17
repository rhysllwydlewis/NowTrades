import { test, expect } from '@playwright/test';

test('request a quote from a featured trade and retain the form after a save failure', async ({
  page,
  baseURL,
}) => {
  const trade = {
    id: 'trade_1',
    ownerUserId: 'synthetic-owner',
    name: 'Synthetic Plumbing',
    category: 'Plumbing',
    approved: true,
    publicProfilePath: '/supplier/synthetic-plumbing--1234567890abcdef',
  };
  const requests = [];
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route('**/api/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/search/suppliers')) {
      return route.fulfill({ json: { data: { results: [trade] } } });
    }
    if (url.pathname.endsWith('/csrf-token')) {
      return route.fulfill({ json: { csrfToken: 'test' } });
    }
    if (url.pathname.endsWith('/quote-requests')) {
      requests.push(request.postDataJSON());
      if (requests.length === 1) {
        return route.fulfill({ status: 503, json: { success: false, error: 'Not saved' } });
      }
      return route.fulfill({ json: { success: true, data: { suppliersCount: 1 } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 375, height: 720 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#nt-featured').getByRole('button', { name: 'Request a quote' }).click();
  await page.locator('#quote-submit-btn').click();
  expect(requests).toHaveLength(0);
  await page.locator('#quote-name').fill('Synthetic Buyer');
  await page.locator('#quote-email').fill('buyer@example.invalid');
  await page.locator('#quote-event-type').selectOption('Repair');
  await page.locator('#quote-location').fill('Cardiff');
  await page.locator('#quote-budget').selectOption('Flexible');
  await page.locator('#quote-notes').fill('Replace the kitchen tap.');
  await page.locator('#quote-submit-btn').click();
  await expect(page.locator('.quote-error')).toContainText('Not saved');
  await expect(page.locator('#quote-notes')).toHaveValue('Replace the kitchen tap.');
  await page.locator('#quote-submit-btn').click();
  await expect(page.locator('.quote-success')).toContainText('1 tradesperson');
  expect(requests).toHaveLength(2);
  expect(requests.every(request => !('idempotencyKey' in request))).toBe(true);
  expect(requests[1].suppliers).toEqual([
    { supplierId: trade.id, supplierName: trade.name, category: trade.category },
  ]);
  await page.locator('#quote-success-close').click();
  // This dialog stays mounted to preserve its transition; inert and transparent means closed.
  await expect(page.locator('#quote-request-modal')).toHaveAttribute('inert', '');
  await expect(page.locator('.quote-modal-content')).toHaveCSS('opacity', '0');
  const request = page.locator('#nt-featured').getByRole('button', { name: 'Request a quote' });
  await expect(request).toBeFocused();
  await request.click();
  await expect(page.locator('#quote-notes')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(request).toBeFocused();
});
