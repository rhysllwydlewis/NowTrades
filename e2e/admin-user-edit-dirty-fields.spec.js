import { test, expect } from '@playwright/test';

const origin = 'https://admin-user-detail-fixture.test';
const scripts = ['/assets/js/admin-shared.js', '/assets/js/pages/admin-user-detail-init.js'];

test('name-only edit sends no consent fields and a conflicting draft survives the receipt', async ({
  page,
}) => {
  let account = {
    id: 'fixture',
    name: 'Amber',
    email: 'fixture@example.test',
    role: 'customer',
    verified: true,
    marketingOptIn: true,
  };
  const requests = [];
  let forceConflict = false;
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
    if (url.pathname === '/api/admin/users/fixture') {
      if (route.request().method() === 'PUT') {
        const submitted = route.request().postDataJSON();
        requests.push(submitted);
        if (forceConflict)
          return route.fulfill({
            status: 409,
            json: { error: 'These fields changed since you opened the form: Name.' },
          });
        const { expectedFields, ...changes } = submitted;
        account = { ...account, ...changes };
        return route.fulfill({ json: { success: true, message: 'User updated successfully' } });
      }
      return route.fulfill({ json: account });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(`${origin}/admin-user-detail?id=fixture`);
  await expect(page.getByLabel('Marketing opt-in', { exact: true })).toBeChecked();
  // A newer opt-out arrives after this staff member opened the form.
  account.marketingOptIn = false;
  await page.getByLabel('Name', { exact: true }).fill('Amber renamed');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByLabel('Marketing opt-in', { exact: true })).not.toBeChecked();
  expect(requests).toEqual([{ name: 'Amber renamed', expectedFields: { name: 'Amber' } }]);
  forceConflict = true;
  await page.getByLabel('Name', { exact: true }).fill('Amber draft');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.locator('#userEditFeedback')).toContainText('Name.');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Amber draft');
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  expect(requests[1]).toEqual({ name: 'Amber draft', expectedFields: { name: 'Amber renamed' } });
});
