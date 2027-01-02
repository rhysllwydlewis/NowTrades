import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('selected export scope and recorded audit request history are explicit on mobile', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const origin = new URL(baseURL).origin;
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  let phase = 'recorded';
  let historyReads = 0;
  const unexpected = [];
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (request.method() !== 'GET' || url.pathname.includes('/export/')) {
      unexpected.push(url.pathname);
      return route.abort();
    }
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: {
          user: { id: 'fixture-admin', role: 'admin', name: 'Fixture Admin', verified: true },
        },
      });
    if (url.pathname.endsWith('/audit-logs') && url.searchParams.get('targetType') === 'export') {
      historyReads++;
      expect(url.searchParams.get('action')).toBe('data_export');
      if (phase === 'failed')
        return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
      if (phase === 'incomplete') return route.fulfill({ json: { logs: [], total: 2 } });
      const logs =
        phase === 'recorded'
          ? [
              { targetId: 'export-all', timestamp: '2026-12-31T10:00:00Z' },
              {
                targetId: 'users-export',
                timestamp: '2026-12-30T10:00:00Z',
              },
              { targetId: 'export-all', timestamp: null, createdAt: null },
              { targetId: 'marketing-export', timestamp: 'invalid' },
            ]
          : [];
      return route.fulfill({ json: { logs, total: logs.length } });
    }
    return route.fulfill({ json: { ok: true, items: [], counts: {} } });
  });
  await page.goto('/admin-exports');
  await expect(page.getByRole('heading', { name: 'Selected data JSON' })).toBeVisible();
  await expect(page.locator('#cardFullExport')).toContainText('not a restorable platform backup');
  const history = page.locator('#exportHistoryContainer');
  await expect(history).toContainText('Latest 4 of 4 recorded exports');
  await expect(history).toContainText('Selected data JSON');
  await expect(history).toContainText('Users CSV');
  await expect(history.locator('li').filter({ hasText: 'Date unavailable' })).toHaveCount(2);
  phase = 'failed';
  await page.locator('#refreshExportHistory').click();
  await expect(history).toContainText('Export history unavailable');
  await expect(history).not.toContainText('Users CSV');
  phase = 'incomplete';
  await page.locator('#refreshExportHistory').click();
  await expect(history).toContainText('Export history unavailable');
  phase = 'empty';
  await page.locator('#refreshExportHistory').click();
  await expect(history).toHaveText('No recorded exports found.');
  expect(historyReads).toBe(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await page.goto('/admin-settings#settings-backups');
  await expect(page.getByRole('heading', { name: 'Settings file', exact: true })).toBeVisible();
  await expect(page.locator('#settings-backups')).toContainText(
    'site configuration, feature flags and maintenance settings only'
  );
  await expect(page.locator('#settings-backups')).toContainText('21 selected collections');
  expect(unexpected).toEqual([]);
});

for (const screen of ['overview', 'exports']) {
  test(`${screen} export requests give confirmed synthetic download-started or unavailable evidence`, async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL).origin;
    const requests = [];
    const downloads = [];
    const writes = [];
    const marketingCsv = 'name,email,role\nFixture,fixture@example.invalid,customer\n';
    const userCsv =
      'id,name,email,role,verified,marketingOptIn,createdAt,lastLoginAt\nfixture-user,Fixture,fixture@example.invalid,customer,yes,yes,2027-01-01T10:00:00Z,\n';
    const json = JSON.stringify({
      exportedAt: '2027-01-01T10:00:00Z',
      users: [],
      suppliers: [],
      packages: [],
      plans: [],
      notes: [],
      events: [],
      threads: [],
      messages: [],
    });
    let usersRead = 0;
    await page.setViewportSize({ width: screen === 'overview' ? 390 : 1440, height: 844 });
    await page
      .context()
      .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
    page.on('download', download => downloads.push(download.suggestedFilename()));
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (req.method() !== 'GET') {
        writes.push(url.pathname);
        return route.abort();
      }
      if (url.pathname.endsWith('/auth/me'))
        return route.fulfill({
          json: { user: { id: 'fixture-admin', role: 'admin', verified: true } },
        });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'fixture' } });
      const exportPath = [
        '/api/v1/admin/users-export',
        '/api/v1/admin/marketing-export',
        '/api/v1/admin/export/all',
      ].find(p => url.pathname === p);
      if (exportPath) {
        requests.push(exportPath);
        expect(url.search).toBe('');
        if (exportPath.endsWith('/users-export')) {
          usersRead++;
          if (usersRead === 1)
            return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
          if (usersRead === 2)
            return route.fulfill({ status: 200, contentType: 'text/csv', body: userCsv });
          if (usersRead === 3)
            return route.fulfill({
              status: 200,
              headers: {
                'Content-Type': 'text/csv',
                'Content-Disposition': 'attachment; filename="ef-users.csv"',
              },
              body: '',
            });
          return route.fulfill({
            headers: {
              'Content-Type': 'text/csv',
              'Content-Disposition': 'attachment; filename="ef-users.csv"',
            },
            body: userCsv,
          });
        }
        if (exportPath.endsWith('/marketing-export'))
          return route.fulfill({
            headers: {
              'Content-Type': 'text/csv',
              'Content-Disposition': 'attachment; filename="ef-marketing.csv"',
            },
            body: marketingCsv,
          });
        return route.fulfill({
          headers: {
            'Content-Type': 'application/json',
            'Content-Disposition': 'attachment; filename="ef-export.json"',
          },
          body: json,
        });
      }
      if (url.pathname.endsWith('/audit-logs'))
        return route.fulfill({ json: { logs: [], total: 0 } });
      return route.fulfill({
        json: {
          ok: true,
          items: [],
          counts: {},
          users: [],
          suppliers: [],
          packages: [],
          plans: [],
        },
      });
    });
    await page.goto(screen === 'overview' ? '/admin' : '/admin-exports');
    if (screen === 'overview') await page.getByText('Direct downloads', { exact: true }).click();
    const status = page.locator(
      screen === 'overview' ? '#directExportStatus' : '#exportDownloadStatus'
    );
    const users = page.locator(screen === 'overview' ? '#downloadUsersCsv' : '#exportUsersBtn');
    const marketing = page.locator(
      screen === 'overview' ? '#downloadMarketingCsv' : '#exportMarketingBtn'
    );
    const selected = page.locator(screen === 'overview' ? '#downloadAllJson' : '#exportAllBtn');
    for (let i = 0; i < 3; i++) {
      await users.click();
      await expect(status).toHaveText('Users CSV unavailable. No download started.');
      await expect(users).toBeEnabled();
      expect(downloads).toEqual([]);
    }
    let pending = page.waitForEvent('download');
    await users.click();
    const usersDownload = await pending;
    expect(await usersDownload.failure()).toBeNull();
    expect(usersDownload.suggestedFilename()).toBe('ef-users.csv');
    expect(await readFile(await usersDownload.path(), 'utf8')).toBe(userCsv);
    await expect(status).toHaveText('Users CSV download started.');
    pending = page.waitForEvent('download');
    await marketing.click();
    const marketingDownload = await pending;
    expect(marketingDownload.suggestedFilename()).toBe('ef-marketing.csv');
    expect(await readFile(await marketingDownload.path(), 'utf8')).toBe(marketingCsv);
    await expect(status).toHaveText('Marketing contacts CSV download started.');
    const before = requests.length;
    await selected.click();
    const modal = page.getByRole('dialog', { name: 'Confirm' });
    await expect(modal).toContainText('not a complete backup');
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await expect(status).toHaveText('Export cancelled.');
    expect(requests).toHaveLength(before);
    await selected.click();
    await expect(modal).toBeVisible();
    pending = page.waitForEvent('download');
    await modal.getByRole('button', { name: 'OK', exact: true }).click();
    const jsonDownload = await pending;
    expect(jsonDownload.suggestedFilename()).toBe('ef-export.json');
    expect(await readFile(await jsonDownload.path(), 'utf8')).toBe(json);
    await expect(status).toHaveText('Selected data JSON download started.');
    expect(downloads).toEqual(['ef-users.csv', 'ef-marketing.csv', 'ef-export.json']);
    expect(writes).toEqual([]);
    expect(new URL(page.url()).pathname).toBe(screen === 'overview' ? '/admin' : '/admin-exports');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      (screen === 'overview' ? 390 : 1440) + 1
    );
  });
}
