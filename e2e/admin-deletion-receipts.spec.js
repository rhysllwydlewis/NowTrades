import { expect, test } from '@playwright/test';

test('admin lists report confirmed deletion counts and unconfirmed cleanup, never selected totals', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const origin = new URL(baseURL).origin;
  let trades = ['Alpha', 'Beta', 'Gamma'].map((name, i) => ({
    id: `trade-${i}`,
    name: `${name} Trade`,
    category: 'Plumbing',
    approved: true,
    verified: true,
    email: `trade-${i}@example.invalid`,
  }));
  let users = ['Alpha', 'Beta', 'Gamma'].map((name, i) => ({
    id: `user-${i}`,
    name: `${name} User`,
    role: 'customer',
    verified: true,
    email: `user-${i}@example.invalid`,
    verificationMethod: 'email',
    signupMethod: 'email',
    createdAt: '2026-12-31T10:00:00Z',
    accountIssues: [],
  }));
  const writes = [];
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: { user: { id: 'fixture-staff', role: 'admin', verified: true, name: 'Staff' } },
      });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname === '/api/admin/suppliers' && route.request().method() === 'GET')
      return route.fulfill({ json: { items: trades } });
    if (url.pathname === '/api/admin/users/list')
      return route.fulfill({
        json: { items: users, total: users.length, page: 1, pages: 1, limit: 50 },
      });
    if (url.pathname === '/api/admin/suppliers/bulk-delete') {
      writes.push(route.request().postDataJSON());
      trades = trades.slice(1);
      return route.fulfill({
        json: {
          success: false,
          deletedCount: 1,
          skippedCount: 1,
          failedCount: 1,
          cleanupPending: 1,
          results: [
            { id: 'trade-0', outcome: 'deleted', media: { unconfirmed: 1 } },
            { id: 'trade-1', outcome: 'failed', error: 'Synthetic storage unavailable' },
            { id: 'trade-2', outcome: 'skipped', reason: 'not_found' },
          ],
        },
      });
    }
    if (url.pathname === '/api/admin/users/bulk-delete') {
      writes.push(route.request().postDataJSON());
      users = users.slice(1);
      return route.fulfill({
        json: {
          success: false,
          deletedCount: 1,
          skippedCount: 1,
          failedCount: 1,
          cleanupPending: 0,
          auditRecorded: true,
          results: [
            { id: 'user-0', outcome: 'deleted', cleanupPending: false },
            { id: 'user-1', outcome: 'failed', error: 'Synthetic storage unavailable' },
            { id: 'user-2', outcome: 'skipped', reason: 'protected_account' },
          ],
        },
      });
    }
    if (route.request().method() !== 'GET' && url.pathname !== '/api/v1/metrics/track')
      return route.fulfill({ status: 400, json: { error: 'Fixture does not permit writes' } });
    return route.fulfill({ json: { items: [], counts: {}, notifications: [], features: {} } });
  });
  await page.goto('/admin-users');
  await expect(page.getByRole('link', { name: 'Alpha User' })).toBeVisible();
  await page.locator('#ucSelectAll').check();
  await page.locator('#ucBulkDelete').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.locator('#deletionBatchSummary')).toHaveText(
    'Deleted 1 account. 1 skipped, 1 failed.'
  );
  await expect(page.getByRole('link', { name: 'Alpha User' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Beta User' })).toBeVisible();
  await page.getByText('Individual deletion results').click();
  await expect(page.locator('#deletionBatchResults')).toContainText('Alpha User: Deleted.');
  await expect(page.locator('#deletionBatchResults')).toContainText(
    'Beta User: Failed: Synthetic storage unavailable.'
  );
  await expect(page.locator('#deletionBatchResults')).toContainText(
    'Gamma User: Skipped: protected account.'
  );
  await expect(page.getByRole('checkbox', { name: 'Select Beta User' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Select Gamma User' })).not.toBeChecked();
  await page.goto('/admin-suppliers');
  await expect(page.getByRole('link', { name: 'Alpha Trade' })).toBeVisible();
  await page.locator('#selectAll').check();
  await page.locator('#bulkDeleteBtn').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('#deletionBatchSummary')).toHaveText(
    'Deleted 1 trade business. 1 skipped, 1 failed. 1 media cleanup unconfirmed.'
  );
  await expect(page.getByRole('link', { name: 'Alpha Trade' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Beta Trade' })).toBeVisible();
  await page.getByText('Individual deletion results').click();
  await expect(page.locator('#deletionBatchResults')).toContainText(
    'Alpha Trade: Deleted; media cleanup not confirmed.'
  );
  await expect(page.locator('#deletionBatchResults')).toContainText(
    'Beta Trade: Failed: Synthetic storage unavailable.'
  );
  await expect(page.locator('#deletionBatchResults')).toContainText(
    'Gamma Trade: Skipped: not found.'
  );
  await expect(page.getByRole('checkbox', { name: 'Select Beta Trade' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Select Gamma Trade' })).not.toBeChecked();
  expect(writes).toEqual([
    { userIds: ['user-0', 'user-1', 'user-2'] },
    { supplierIds: ['trade-0', 'trade-1', 'trade-2'] },
  ]);
});
