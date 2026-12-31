import { test, expect } from '@playwright/test';

const origin = 'https://admin-reset-fixture.test';
const scripts = ['/assets/js/admin-shared.js', '/assets/js/pages/admin-user-detail-init.js'];

test('staff reset distinguishes unconfirmed, preview and accepted receipts; retries reuse original operation', async ({
  page,
}) => {
  const requests = [];
  const expiry = '2099-01-01T00:00:00.000Z';
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-user-detail')
      return route.fulfill({ path: 'public/admin-user-detail.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/users/fixture')
      return route.fulfill({
        json: {
          id: 'fixture',
          role: 'customer',
          name: 'Synthetic account',
          email: 'fixture@example.invalid',
          verified: true,
        },
      });
    if (url.pathname === '/api/admin/users/fixture/reset-password') {
      const { requestId } = route.request().postDataJSON();
      requests.push(requestId);
      if (requests.length === 1) return route.abort();
      if (requests.length === 2)
        return route.fulfill({
          json: {
            success: true,
            issuanceRecorded: true,
            issuanceCurrent: 'yes',
            receiptRecorded: true,
            emailStatus: 'accepted',
            requestId,
            expiresAt: 'invalid',
            message: 'Misleading fixture accepted',
          },
        });
      if (requests.length === 3)
        return route.fulfill({
          json: {
            success: false,
            issuanceRecorded: true,
            issuanceCurrent: null,
            receiptRecorded: false,
            emailStatus: 'unknown',
            requestId,
            expiresAt: expiry,
            message: 'Password reset email outcome is unconfirmed.',
          },
        });
      if (requests.length === 4)
        return route.fulfill({
          json: {
            success: false,
            issuanceRecorded: true,
            issuanceCurrent: false,
            receiptRecorded: true,
            emailStatus: 'suppressed',
            requestId,
            expiresAt: expiry,
            message: 'Preview suppression. No password reset email was sent.',
          },
        });
      return route.fulfill({
        json: {
          success: true,
          issuanceRecorded: true,
          issuanceCurrent: true,
          receiptRecorded: true,
          emailStatus: 'accepted',
          requestId,
          expiresAt: expiry,
          message: 'Password reset issued; email accepted by provider. Delivery is not confirmed.',
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(`${origin}/admin-user-detail?id=fixture`);
  const reset = page.locator('#resetPasswordBtn');
  async function clickReset() {
    await reset.click();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
  }
  await reset.click();
  await page.locator('.admin-modal-cancel').click();
  expect(requests).toHaveLength(0);
  await clickReset();
  await expect(page.locator('.admin-toast-error')).toBeVisible();
  await expect(reset).toBeEnabled();
  await page.reload();
  await clickReset();
  await expect(page.locator('.admin-toast-error').last()).toContainText(
    'outcome could not be confirmed'
  );
  await expect(page.locator('.admin-toast-success')).toHaveCount(0);
  expect(requests[0]).toBe(requests[1]);
  await clickReset();
  await expect(page.locator('.admin-toast-warning')).toContainText('unconfirmed');
  expect(requests[0]).toBe(requests[1]);
  await clickReset();
  await expect(page.locator('.admin-toast-warning').last()).toContainText(
    'No password reset email was sent'
  );
  expect(requests[1]).toBe(requests[2]);
  expect(requests[2]).toBe(requests[3]);
  await expect(page.locator('.admin-toast-success')).toHaveCount(0);
  await clickReset();
  await expect(page.locator('.admin-toast-success')).toContainText('Delivery is not confirmed');
  expect(requests[4]).not.toBe(requests[3]);
});
