import { expect, test } from '@playwright/test';

test('notice edit retains the reviewed absolute deadline; changing duration is explicit', async ({
  page,
  baseURL,
}) => {
  const origin = new URL(baseURL).origin;
  const expiry = new Date(Date.now() + 20 * 60 * 1000).toISOString();
  const reviewed = { enabled: true, duration: 60, expiresAt: expiry, message: 'Fixture notice' };
  const attempts = [];
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (request.method() !== 'GET') {
      attempts.push({ path: url.pathname, body: request.postDataJSON() });
      return route.fulfill({ status: 409, json: { error: 'Synthetic no-write conflict' } });
    }
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: {
          user: { id: 'fixture-admin', role: 'admin', name: 'Fixture Admin', verified: true },
        },
      });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-token' } });
    if (url.pathname.endsWith('/settings/maintenance')) return route.fulfill({ json: reviewed });
    return route.fulfill({
      json: { ok: true, items: [], counts: {}, features: {}, runHistory: [] },
    });
  });
  await page.goto('/admin-settings#settings-maintenance');
  await expect(page.locator('#maintenanceMessage')).toHaveValue('Fixture notice');
  await page.locator('#maintenanceMessage').fill('Edited synthetic notice');
  await page.locator('#saveMaintenanceMode').click();
  const retain = page.getByRole('dialog', { name: 'Save Maintenance Settings?' });
  await expect(retain).toContainText('Existing end:');
  await expect(retain).toContainText('same deadline');
  await retain.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => attempts.length).toBe(1);
  expect(attempts[0]).toEqual({
    path: '/api/admin/settings/maintenance',
    body: {
      enabled: true,
      duration: 60,
      message: 'Edited synthetic notice',
      retainExpiresAt: expiry,
      reviewedMaintenance: { ...reviewed, updatedAt: null },
    },
  });
  // The mocked conflict preserved the draft and prevents retry against stale state.
  await expect(page.locator('#saveMaintenanceMode')).toBeDisabled();
  await expect(page.locator('#maintenanceMessage')).toHaveValue('Edited synthetic notice');
  await page.reload();
  await expect(page.locator('#maintenanceMessage')).toHaveValue('Fixture notice');
  await page.locator('#maintenanceDuration').selectOption('120');
  await page.locator('#saveMaintenanceMode').click();
  const change = page.getByRole('dialog', { name: 'Change Maintenance Timer?' });
  await expect(change).toContainText('Current end:');
  await expect(page.locator('#quickToggleMaintenance')).toBeDisabled();
  await expect(page.locator('#saveMaintenanceMode')).toBeDisabled();
  await expect(change).toContainText('Proposed end:');
  await expect(change).toContainText('approximately, from save time');
  await change.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(attempts).toHaveLength(1);
});
