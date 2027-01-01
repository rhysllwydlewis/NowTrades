import { test, expect } from '@playwright/test';

for (const width of [320, 1440]) {
  test(`admin selected snapshots respect confirmation and restricted files at ${width}px`, async ({
    page,
    baseURL,
    context,
  }) => {
    const origin = new URL(baseURL).origin;
    await page.setViewportSize({ width, height: 900 });
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    ]);
    const filename = 'backup-v2-00000000-0000-4000-a000-000000000001.json';
    let creations = 0;
    const restores = [];
    let listAvailable = true;
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname.endsWith('/auth/me'))
        return route.fulfill({ json: { user: { id: 'fixture', role: 'admin' } } });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'synthetic-token' } });
      if (url.pathname.endsWith('/backup/create')) {
        creations++;
        return route.fulfill({ json: { filename, success: true } });
      }
      if (url.pathname.endsWith('/backup/restore')) {
        restores.push(req.postDataJSON());
        return route.fulfill({ status: 422, json: { error: 'Snapshot is unreadable' } });
      }
      if (url.pathname.endsWith('/backup/list')) {
        if (!listAvailable) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
        const stamp = { createdAt: '2026-01-02T03:04:05.000Z', size: 2560 };
        return route.fulfill({
          json: {
            backups: [
              {
                ...stamp,
                filename: 'backup-2026-01-01T00-00-00.json',
                legacy: true,
                restorable: false,
              },
              ...(creations ? [{ ...stamp, filename, legacy: false, restorable: true }] : []),
            ],
          },
        });
      }
      return route.fulfill({ json: { ok: true, items: [], logs: [], features: {}, counts: {} } });
    });

    await page.goto('/admin-settings#settings-backups');
    const list = page.locator('#backupsList');
    await page.locator('#listBackupsBtn').click();
    await expect(list).toContainText('Legacy (cannot verify)');
    await expect(list.getByRole('button')).toHaveCount(0);
    await page.locator('#createBackupBtn').click();
    await page
      .getByRole('dialog', { name: /Create local snapshot|Replace selected test data/ })
      .getByRole('button', { name: 'Cancel' })
      .click();
    await expect(page.locator('#createBackupBtn')).toBeFocused();
    expect(creations).toBe(0);
    await page.locator('#createBackupBtn').click();
    await page
      .getByRole('dialog', { name: /Create local snapshot|Replace selected test data/ })
      .locator('.admin-modal-confirm')
      .click();
    await expect(list.getByRole('button')).toHaveCount(1);
    expect(creations).toBe(1);
    expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await list.getByRole('button').click();
    await page
      .getByRole('dialog', { name: /Create local snapshot|Replace selected test data/ })
      .getByRole('button', { name: 'Cancel' })
      .click();
    await expect(list.getByRole('button')).toBeFocused();
    expect(restores).toEqual([]);
    await list.getByRole('button').click();
    await page
      .getByRole('dialog', { name: /Create local snapshot|Replace selected test data/ })
      .locator('.admin-modal-confirm')
      .click();
    await expect.poll(() => restores.length).toBe(1);
    expect(restores).toEqual([{ filename, confirmedFilename: filename }]);
    await expect(list.getByRole('button')).toBeEnabled();
    listAvailable = false;
    await page.locator('#listBackupsBtn').click();
    await expect(list).toHaveText('Snapshots unavailable');
    await expect(list.getByRole('button')).toHaveCount(0);
  });
}
