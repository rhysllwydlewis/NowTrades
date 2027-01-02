import { expect, test } from '@playwright/test';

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
      if (phase === 'incomplete')
        return route.fulfill({ json: { logs: [], total: 2 } });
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
