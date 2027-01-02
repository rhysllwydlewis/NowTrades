import { expect, test } from '@playwright/test';

test('audit CSV uses the confirmed matching scope across pages, rejects stale reads and confirms the download', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const origin = new URL(baseURL).origin;
  let count = 102;
  let malformed = false;
  let holdOld;
  let releaseExport;
  let exportMode = 'html';
  const queries = [];
  const exports = [];
  let downloads = 0;
  page.on('download', () => {
    downloads += 1;
  });
  const row = (index, action = 'REVIEW_REJECTED') => ({
    id: `audit-${String(index).padStart(3, '0')}`,
    adminId: 'fixture-staff',
    adminEmail: 'fixture@example.invalid',
    actorRole: 'admin',
    action,
    targetType: 'review',
    targetId: `target-${String(index).padStart(3, '0')}`,
    timestamp: '2027-01-01T12:00:00.000Z',
    hasReason: false,
    details: {},
  });
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: { user: { id: 'fixture-staff', role: 'admin', name: 'Staff', verified: true } },
      });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname === '/api/admin/audit-logs/filters')
      return route.fulfill({
        json: { actions: ['review_rejected', 'user_banned'], targetTypes: ['review'], actors: [] },
      });
    if (url.pathname === '/api/admin/audit-logs') {
      const query = Object.fromEntries(url.searchParams);
      queries.push(query);
      const currentPage = Number(query.page);
      let rows = Array.from({ length: count }, (_, index) => row(index));
      if (query.action === 'user_banned') {
        if (!holdOld)
          await new Promise(resolve => {
            holdOld = resolve;
          });
        rows = [row(999, 'USER_BANNED')];
      }
      if (query.targetId) rows = rows.filter(log => log.targetId === query.targetId);
      if (malformed) rows = [row(99)]; // Wrong scope, despite otherwise plausible page receipt.
      const logs = rows.slice((currentPage - 1) * 100, currentPage * 100);
      return route.fulfill({
        json: { logs, count: logs.length, total: rows.length, page: currentPage, limit: 100 },
      });
    }
    if (url.pathname === '/api/admin/audit/export') {
      exports.push(Object.fromEntries(url.searchParams));
      if (exportMode === 'html')
        return route.fulfill({ contentType: 'text/html', body: '<p>Not CSV</p>' });
      if (exportMode === 'held')
        await new Promise(resolve => {
          releaseExport = resolve;
        });
      return route.fulfill({
        headers: {
          'Content-Type': 'text/csv',
          'Content-Disposition': 'attachment; filename=fixture.csv',
        },
        body: exportMode === 'empty' ? '' : 'Action,Target\r\nReview rejected,target-000',
      });
    }
    return route.fulfill({ json: { items: [], counts: {}, notifications: [], features: {} } });
  });
  await page.goto('/admin-audit');
  const summary = page.locator('#auditCount');
  const button = page.locator('#exportAuditBtn');
  const action = page.locator('#actionFilter');
  const status = page.locator('#auditExportStatus');
  await expect(summary).toHaveText('Showing 1–100 of 102 entries, newest first');
  await expect(page.locator('#auditExportScope')).toContainText('all current matching entries');
  await expect(button).toBeEnabled();
  await action.selectOption('user_banned');
  await expect.poll(() => Boolean(holdOld)).toBe(true);
  await expect(button).toBeDisabled();
  await expect(page.getByText('target-000', { exact: true })).toHaveCount(0);
  await action.selectOption('review_rejected');
  await expect(summary).toHaveText('Showing 1–100 of 102 entries, newest first');
  holdOld();
  await expect(page.getByText('target-000', { exact: true })).toBeVisible();
  await expect(page.getByText('target-999', { exact: true })).toHaveCount(0);
  await page.locator('#auditNext').click();
  await expect(summary).toHaveText('Showing 101–102 of 102 entries, newest first');
  await page.locator('#auditPrev').click();
  await expect(summary).toHaveText('Showing 1–100 of 102 entries, newest first');
  count = 1;
  await page.locator('#auditNext').click();
  await expect(summary).toHaveText('Showing 1–1 of 1 entries, newest first');
  expect(queries.at(-1)).toMatchObject({ page: '1', action: 'review_rejected' });

  malformed = true;
  await page.locator('#targetIdFilter').fill('target-000');
  await expect(button).toBeDisabled();
  await page.locator('#targetIdFilter').press('Tab');
  await expect(summary).toHaveText('Audit entries unavailable.');
  await expect(button).toBeDisabled();
  expect(exports).toEqual([]);
  malformed = false;
  await page.locator('#auditRetryList').click();
  await expect(summary).toHaveText('Showing 1–1 of 1 entries, newest first');

  await button.click();
  await expect(status).toHaveText('Could not start the audit CSV download.');
  expect(downloads).toBe(0);
  exportMode = 'empty';
  await button.click();
  await expect(status).toHaveText('Could not start the audit CSV download.');
  expect(downloads).toBe(0);

  exportMode = 'held';
  await button.click();
  await expect.poll(() => Boolean(releaseExport)).toBe(true);
  await page.locator('#targetIdFilter').fill('');
  await page.locator('#targetIdFilter').press('Tab');
  await expect(summary).toHaveText('Showing 1–1 of 1 entries, newest first');
  releaseExport();
  await expect(status).toHaveText('Filters changed before download. No file opened.');
  expect(downloads).toBe(0);

  exportMode = 'csv';
  const downloaded = page.waitForEvent('download');
  await button.click();
  await downloaded;
  await expect(status).toHaveText('Matching entries CSV download started.');
  expect(downloads).toBe(1);
  expect(exports).toEqual([
    { action: 'review_rejected', targetId: 'target-000', format: 'csv' },
    { action: 'review_rejected', targetId: 'target-000', format: 'csv' },
    { action: 'review_rejected', targetId: 'target-000', format: 'csv' },
    { action: 'review_rejected', format: 'csv' },
  ]);
});
