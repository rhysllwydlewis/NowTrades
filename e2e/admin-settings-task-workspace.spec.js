import { expect, test } from '@playwright/test';

const tasks = [
  ['Website', 'settings-website', '#siteTagline'],
  ['Features', 'settings-features', 'label:has(#featureRegistration)'],
  ['Email automation', 'settings-automation', '#emailAutoSendNow'],
  ['Email preview & history', 'settings-email-tools', '#emailPreviewBtn'],
  ['Maintenance', 'settings-maintenance', '#saveMaintenanceMode'],
  ['Backups & snapshots', 'settings-backups', '#createBackupBtn'],
  ['System & audit', 'settings-system', '#systemVersion'],
  ['Content & operations', 'settings-operations', '#generateOpsAssistantSecret'],
];

async function fixture(page, baseURL, { emailAvailable = true } = {}) {
  const origin = new URL(baseURL).origin;
  const writes = [];
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (request.method() !== 'GET') {
      writes.push(url.pathname);
      return route.fulfill({ status: 400, json: { error: 'Fixture is read-only' } });
    }
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: {
          user: { id: 'fixture-admin', role: 'admin', name: 'Fixture Admin', verified: true },
        },
      });
    if (url.pathname.endsWith('/settings/site'))
      return route.fulfill({
        json: { name: 'NowTrades', tagline: '', contactEmail: 'fixture@example.invalid', supportEmail:'support@example.invalid' },
      });
    if (emailAvailable && url.pathname.endsWith('/settings/email-automation'))
      return route.fulfill({
        json: {
          enabled: false,
          cron: '0 9 * * *',
          cronInvalid: false,
          promptTypes: {
            missingPackages: true,
            incompleteProfile: true,
            missingPhotos: true,
            uncategorized: true,
            packagesMissingPhotos: true,
          },
          lastRun: null,
          lastForceRunAt: null,
          runHistory: [],
        },
      });
    return route.fulfill({
      json: { ok: true, items: [], counts: {}, features: {}, runHistory: [] },
    });
  });
  return writes;
}

async function expectVisibleFocus(page, control) {
  await expect(control).toBeFocused();
  const geometry = await control.evaluate(element => {
    const { top, bottom } = element.getBoundingClientRect();
    const headerBottom =
      document.querySelector('.admin-top-navbar')?.getBoundingClientRect().bottom || 0;
    return { top, bottom, headerBottom, viewport: window.innerHeight };
  });
  expect(geometry.top).toBeGreaterThanOrEqual(geometry.headerBottom - 1);
  expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport + 1);
}

for (const width of [320, 390, 768, 1440]) {
  test(`Settings task sections at ${width}px preserve controls, navigation and focus`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const writes = await fixture(page, baseURL);
    await page.goto('/admin-settings');
    const nav = page.getByRole('navigation', { name: 'Settings groups' });
    await expect(nav.getByRole('link', { name: 'Website', exact: true })).toHaveAttribute(
      'aria-current',
      'location'
    );
    await expect(page.locator('#siteTagline')).toHaveAttribute(
      'placeholder',
      'Find Local Trades, Now.'
    );
    await page.locator('#siteTagline').fill('Draft without saving');
    for (const [name, id, control] of tasks) {
      await nav.getByRole('link', { name, exact: true }).click();
      const panel = page.locator('#' + id);
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
      await expect(page.locator('.settings-task-panel:visible')).toHaveCount(1);
      await expect(nav.getByRole('link', { name, exact: true })).toHaveAttribute(
        'aria-current',
        'location'
      );
      await expectVisibleFocus(page, panel.locator('.settings-task-heading'));
      await expect(panel.locator(control)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width + 1
      );
      if (id === 'settings-maintenance')
        await expect(panel).toContainText('inaccessible to all users except admins');
      if (id === 'settings-backups')
        await expect(panel).toContainText('overwrite current configuration');
      if (id === 'settings-operations')
        await expect(panel).toContainText('does not disable the old one automatically');
    }
    await page.goBack();
    await expect(nav.getByRole('link', { name: 'System & audit' })).toHaveAttribute(
      'aria-current',
      'location'
    );
    await nav.getByRole('link', { name: 'Website' }).click();
    await expect(page.locator('#siteTagline')).toHaveValue('Draft without saving');
    expect(writes).toEqual([]);
  });
}

test('Direct links show the right task at enlarged text without any settings writes', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await fixture(page, baseURL);
  await page.goto('/admin-settings#settings-backups');
  await page.addStyleTag({ content: 'html{font-size:200% !important;}' });
  const nav = page.getByRole('navigation', { name: 'Settings groups' });
  await expect(nav.getByRole('link', { name: 'Backups & snapshots' })).toHaveAttribute(
    'aria-current',
    'location'
  );
  for (const [name, id, control] of tasks) {
    const link = nav.getByRole('link', { name, exact: true });
    await link.focus();
    await link.press('Enter');
    await expectVisibleFocus(page, page.locator('#' + id).locator('.settings-task-heading'));
    await expect(page.locator('#' + id).locator(control)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      391
    );
  }
  expect(writes).toEqual([]);
});

test('legacy control fragments and history focus the visible target without activating it', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await fixture(page, baseURL);
  await page.goto('/admin-settings#emailAutoSendNow');
  const sendNow = page.locator('#emailAutoSendNow');
  await expectVisibleFocus(page, sendNow);
  await page.addStyleTag({ content: 'html{font-size:200% !important;}' });
  await page
    .getByRole('navigation', { name: 'Settings groups' })
    .getByRole('link', { name: 'Website', exact: true })
    .click();
  await expectVisibleFocus(page, page.locator('#settings-heading-website'));
  await page.goBack();
  await expectVisibleFocus(page, sendNow);
  await page.goForward();
  await expectVisibleFocus(page, page.locator('#settings-heading-website'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toEqual([]);
});


test('legacy control fragment falls back to the section heading if current settings are unavailable', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await fixture(page, baseURL, { emailAvailable: false });
  await page.goto('/admin-settings#emailAutoSendNow');
  await expect(page.locator('#emailAutomationStatusText')).toContainText(/unavailable/i);
  await expect(page.locator('#emailAutoSendNow')).toBeDisabled();
  await expectVisibleFocus(page, page.locator('#settings-heading-automation'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toEqual([]);
});
