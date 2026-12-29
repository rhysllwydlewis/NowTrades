import { expect, test } from '@playwright/test';

test('a signed-in customer can read the forbidden notice instead of being bounced away', async ({
  page,
  context,
  baseURL,
}) => {
  const origin = new URL(baseURL).origin;
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (/\/auth\/me$/.test(url.pathname)) {
      return route.fulfill({
        json: { user: { id: 'fixture-customer', name: 'Test Customer', role: 'customer' } },
      });
    }
    if (url.pathname.startsWith('/api/')) {
      return route.fulfill({ json: { ok: true, items: [] } });
    }
    return route.continue();
  });
  await page.clock.install();
  await page.goto('/auth?reason=forbidden&required=admin');
  await expect(page.locator('#auth-intent-notice')).toContainText('Access denied');
  await expect(page.locator('#auth-intent-notice')).toContainText('admin account');
  await expect(page.locator('#login-status')).toContainText(
    'You are already signed in as Test Customer.'
  );
  await page.clock.fastForward(2000);
  await expect(page).toHaveURL(new URL('/auth?reason=forbidden&required=admin', baseURL).href);
  await expect(page.locator('#login-form')).toBeVisible();
  await page.goto('/auth?return=%2Fcommunity%2Fsaved');
  await expect(page.locator('#login-status')).toContainText('Redirecting');
  await page.clock.fastForward(1000);
  await expect(page).toHaveURL(/\/community\/saved$/);
});
