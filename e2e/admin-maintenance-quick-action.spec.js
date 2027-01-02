import { expect, test } from '@playwright/test';

async function fixture(page, baseURL, reviewed) {
  const origin = new URL(baseURL).origin;
  const calls = [];
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (request.method() !== 'GET') {
      calls.push({ path: url.pathname, body: request.postDataJSON() });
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
    if (url.pathname.endsWith('/settings/maintenance')) {
      return reviewed
        ? route.fulfill({ json: reviewed })
        : route.fulfill({ status: 503, json: { error: 'fixture unavailable' } });
    }
    return route.fulfill({
      json: { ok: true, items: [], counts: {}, features: {}, runHistory: [] },
    });
  });
  return calls;
}

for (const enabled of [false, true]) {
  test(`quick maintenance action follows confirmed ${enabled ? 'ON' : 'OFF'} state, not checkbox draft`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: enabled ? 390 : 1440, height: 844 });
    const reviewed = { enabled, duration: null, expiresAt: null, message: 'Fixture notice' };
    const calls = await fixture(page, baseURL, reviewed);
    await page.goto('/admin-settings#settings-maintenance');
    const button = page.locator('#quickToggleMaintenance');
    const label = enabled ? 'ON - Disable' : 'OFF - Enable';
    await expect(button).toHaveText(label);
    await expect(button).toBeEnabled();
    const toggle = page.locator('label:has(#maintenanceMode)');
    await toggle.click();
    await expect(button).toHaveText(label);
    await expect(button).toBeDisabled();
    await expect(page.locator('#maintenanceQuickHint')).toBeVisible();
    await toggle.click();
    await expect(button).toBeEnabled();
    await page.locator('#maintenanceMessage').fill('Unsaved synthetic draft');
    await expect(button).toBeDisabled();
    await page.locator('#maintenanceMessage').fill(reviewed.message);
    await expect(button).toBeEnabled();
    await page.locator('#maintenanceDuration').selectOption('60');
    await expect(button).toBeDisabled();
    await page.locator('#maintenanceDuration').selectOption('');
    await expect(button).toBeEnabled();
    await button.click();
    const confirmation = page.getByRole('dialog', {
      name: enabled ? 'Disable Maintenance Mode?' : 'Enable Maintenance Mode?',
    });
    await expect(confirmation).toBeVisible();
    await expect(page.locator('#saveMaintenanceMode')).toBeDisabled();
    await expect(button).toBeDisabled();
    await confirmation
      .getByRole('button', { name: enabled ? 'Disable' : 'Enable', exact: true })
      .click();
    await expect.poll(() => calls.length).toBe(1);
    expect(calls[0]).toEqual({
      path: '/api/admin/settings/maintenance',
      body: {
        enabled: !enabled,
        message: reviewed.message,
        duration: null,
        reviewedMaintenance: { ...reviewed, updatedAt: null },
      },
    });
    await expect(button).toHaveText(label);
    await expect(button).toBeEnabled();
  });
}

test('quick maintenance action remains disabled when a current read fails', async ({
  page,
  baseURL,
}) => {
  const calls = await fixture(page, baseURL, null);
  await page.goto('/admin-settings#settings-maintenance');
  const button = page.locator('#quickToggleMaintenance');
  await expect(button).toHaveText('Unavailable');
  await expect(button).toBeDisabled();
  expect(calls).toHaveLength(0);
});

test('malformed confirmed maintenance state keeps both actions unavailable without requests', async ({
  page,
  baseURL,
}) => {
  const calls = await fixture(page, baseURL, {
    enabled: true,
    duration: 60,
    expiresAt: 'not-a-date',
    message: 'Fixture notice',
  });
  await page.goto('/admin-settings#settings-maintenance');
  await expect(page.locator('#quickToggleMaintenance')).toHaveText('Unavailable');
  await expect(page.locator('#quickToggleMaintenance')).toBeDisabled();
  await expect(page.locator('#saveMaintenanceMode')).toBeDisabled();
  await expect(page.locator('#maintenanceCountdown')).toBeHidden();
  expect(calls).toHaveLength(0);
});

test('a draft changed during confirmation never generates a reviewed request', async ({
  page,
  baseURL,
}) => {
  const calls = await fixture(page, baseURL, {
    enabled: false,
    duration: null,
    expiresAt: null,
    message: 'Fixture notice',
  });
  await page.goto('/admin-settings#settings-maintenance');
  const quick = page.locator('#quickToggleMaintenance');
  await expect(quick).toBeEnabled();
  await quick.click();
  const confirmation = page.getByRole('dialog', { name: 'Enable Maintenance Mode?' });
  await expect(confirmation).toBeVisible();
  // Simulate a draft change while the modal is open, without invoking a real setting operation.
  await page.locator('#maintenanceMessage').evaluate(el => {
    el.value = 'Changed synthetic draft';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await confirmation.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect(quick).toBeDisabled();
  expect(calls).toHaveLength(0);
});
