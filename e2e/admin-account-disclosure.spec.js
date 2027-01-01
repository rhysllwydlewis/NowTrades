import { expect, test } from '@playwright/test';

const origin = 'https://account-disclosure.test';
async function fixture(page, path = 'admin-search') {
  const sent = [];
  await page.route('**/*', async route => {
    const u = new URL(route.request().url()),
      name = u.pathname;
    if (u.origin !== origin) return route.abort();
    if (name === '/' + path)
      return route.fulfill({ path: 'public/' + path + '.html', contentType: 'text/html' });
    if (name === '/')
      return route.fulfill({ body: '<title>Signed out fixture</title>', contentType: 'text/html' });
    if (
      name.startsWith('/assets/') &&
      (name.endsWith('.css') ||
        ['/assets/js/admin-navbar.js', '/assets/js/admin-shared.js'].includes(name))
    )
      return route.fulfill({ path: 'public' + name });
    if (name.endsWith('/auth/me'))
      return route.fulfill({
        json: { user: { id: 'fixture', name: 'Demo Admin', role: 'admin' } },
      });
    if (name.endsWith('/csrf-token')) return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (name.endsWith('/auth/logout')) {
      sent.push(route.request().method());
      return route.fulfill({ json: { success: true } });
    }
    if (name.startsWith('/api/')) return route.fulfill({ json: {} });
    return route.fulfill({
      body: '',
      contentType: name.endsWith('.js') ? 'application/javascript' : 'text/plain',
    });
  });
  await page.goto(origin + '/' + path);
  return sent;
}

for (const [width, path] of [
  [320, 'admin-search'],
  [390, 'admin-settings'],
  [768, 'admin-users'],
  [1440, 'admin-analytics'],
]) {
  test(
    'account disclosure is named, keyboard-operable and returns focus at ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await fixture(page, path);
      const account = page.getByRole('button', { name: 'Account menu for Demo' });
      await expect(account).toBeVisible();
      await expect(account).toHaveAttribute('aria-expanded', 'false');
      await account.focus();
      await page.keyboard.press('Enter');
      await expect(account).toHaveAttribute('aria-expanded', 'true');
      const settings = page.locator('#adminDropdownMenu').getByRole('link', { name: 'Settings' });
      const logout = page.getByRole('button', { name: 'Sign Out', exact: true });
      await page.keyboard.press('Tab');
      await expect(settings).toBeFocused();
      await expect(settings).toHaveAttribute('href', '/admin-settings');
      await page.keyboard.press('Tab');
      await expect(logout).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(account).toBeFocused();
      await expect(settings).toBeHidden();
      await page.keyboard.press('Space');
      await page.keyboard.press('Shift+Tab');
      await expect(account).toHaveAttribute('aria-expanded', 'false');
    }
  );
}
test('cancelled sign-out restores the visible account trigger and confirmed sign-out uses one synthetic POST', async ({
  page,
}) => {
  const sent = await fixture(page);
  const account = page.getByRole('button', { name: 'Account menu for Demo' });
  await account.click();
  await page.locator('#adminLogoutBtn').click();
  const dialog = page.getByRole('dialog', { name: 'Sign out' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(account).toBeFocused();
  expect(sent).toEqual([]);
  await account.click();
  await page.locator('#adminLogoutBtn').click();
  await dialog.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveTitle('Signed out fixture');
  expect(sent).toEqual(['POST']);
});
