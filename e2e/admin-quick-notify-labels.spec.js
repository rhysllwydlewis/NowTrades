import { test, expect } from '@playwright/test';

const origin = 'https://quick-notify-labels-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-content-receipts.js',
  '/assets/js/pages/admin-content-init.js',
];

for (const width of [320, 1440]) {
  test(`Quick Notify has named keyboard controls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const writes = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/admin-content')
        return route.fulfill({ path: 'public/admin-content.html', contentType: 'text/html' });
      if (scripts.includes(url.pathname) || url.pathname.startsWith('/assets/css/'))
        return route.fulfill({ path: `public${url.pathname}` });
      if (!url.pathname.startsWith('/api/')) return route.abort();
      if (route.request().method() !== 'GET') {
        writes.push(url.pathname);
        return route.fulfill({ status: 400, json: { error: 'Read-only fixture' } });
      }
      return route.fulfill({ json: { items: [], announcements: [], faqs: [] } });
    });
    await page.goto(`${origin}/admin-content`);
    await page.getByRole('button', { name: 'Quick Notify', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Quick Notify' });
    const message = dialog.getByRole('textbox', { name: 'Message', exact: true });
    const type = dialog.getByRole('combobox', { name: 'Type', exact: true });
    const target = dialog.getByRole('combobox', { name: 'Target Audience', exact: true });
    await expect(message).toBeVisible();
    await message.focus();
    await page.keyboard.press('Tab');
    await expect(type).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(target).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}
