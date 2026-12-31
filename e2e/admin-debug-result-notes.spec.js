import { expect, test } from '@playwright/test';

test('Latest Run, Coverage and History agree on failed requests and ordinary authentication gates', async ({
  page,
  context,
  baseURL,
}) => {
  const origin = new URL(baseURL).origin;
  const checks = [
    // Historic failed HTTP records did not include a separate error string.
    { name: 'search-suppliers-api', type: 'api', ok: false, statusCode: 503, error: null },
    {
      name: 'suppliers-api',
      type: 'api',
      ok: false,
      statusCode: 200,
      error: 'Expected a JSON response.',
    },
    { name: 'ready-api', type: 'api', ok: false, statusCode: null, error: 'Connection refused' },
    {
      name: 'shortlist-api',
      type: 'api',
      ok: true,
      statusCode: 401,
      details: { authGate: true },
      warning: 'Expected authentication gate; signed-in response not tested.',
    },
    { name: 'search-categories-api', type: 'api', ok: true, statusCode: 200 },
  ];
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: { user: { id: 'fixture-admin', role: 'admin', name: 'Admin' } },
      });
    if (url.pathname.endsWith('/system-checks/catalog'))
      return route.fulfill({
        json: {
          catalog: checks.map(c => ({
            name: c.name,
            group: 'api-public',
            type: 'api',
            path: '/fixture',
          })),
        },
      });
    if (url.pathname.endsWith('/system-checks'))
      return route.fulfill({
        json: { runs: [{ status: 'fail', startedAt: '2026-12-01T10:00:00Z', checks }] },
      });
    return route.fulfill({ json: { enabled: false, notifications: [], count: 0, counts: {} } });
  });
  await page.goto('/admin-debug');
  const latest = page.locator('#sc-checks-list');
  await expect(latest.getByText('Failed: HTTP 503', { exact: true })).toBeVisible();
  await expect(latest.getByRole('img', { name: 'Failed: HTTP 503', exact: true })).toBeVisible();
  await expect(latest.getByText('Failed: HTTP 200: Expected a JSON response.')).toBeVisible();
  await expect(latest.getByText('Failed: Connection refused')).toBeVisible();
  await latest.getByRole('button', { name: 'Protected', exact: true }).click();
  await expect(latest.locator('.sc-check-info')).toHaveText('PROTECTED');
  await page.getByRole('tab', { name: 'Coverage' }).click();
  await expect(
    page.locator('#sc-coverage-list').getByText('Failed: HTTP 503', { exact: true })
  ).toBeVisible();
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByRole('button', { name: /Details/ }).click();
  const httpRow = page.locator('#sc-detail-0 tr').filter({ hasText: 'search-suppliers-api' });
  await expect(httpRow.getByText('Failed: HTTP 503', { exact: true })).toBeVisible();
  await expect(httpRow.getByRole('img', { name: 'Failed: HTTP 503', exact: true })).toBeVisible();
  await expect(httpRow).not.toContainText('OK');
  const passed = page.locator('#sc-detail-0 tr').filter({ hasText: 'search-categories-api' });
  await expect(passed.getByText('OK', { exact: true })).toBeVisible();
});
