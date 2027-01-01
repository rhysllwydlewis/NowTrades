import { expect, test } from '@playwright/test';

test('admin system information never claims a database or environment before verification', async ({
  page,
  context,
  baseURL,
}) => {
  const origin = new URL(baseURL).origin;
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  let available = false;
  let connected = true;
  const errors = { status: 503, json: { error: 'Synthetic outage' } };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (/\/auth\/me$/.test(url.pathname)) {
      return route.fulfill({
        json: { user: { id: 'fixture-admin', role: 'admin', name: 'Admin' } },
      });
    }
    if (/\/csrf-token$/.test(url.pathname)) {
      return route.fulfill({ json: { csrfToken: 'fixture-token' } });
    }
    if (url.pathname.endsWith('/settings/system-info')) {
      return route.fulfill(
        available
          ? {
              json: {
                version: 'v18.1.0',
                environment: 'test',
                database: 'PostgreSQL',
                uptime: '1m',
              },
            }
          : errors
      );
    }
    if (url.pathname.endsWith('/db-status')) {
      return route.fulfill(
        available
          ? {
              json: {
                dbType: 'mongodb',
                engine: 'postgresql',
                state: 'completed',
                initialized: true,
                connected,
                queryMetrics: { totalQueries: 5, avgQueryTimeMs: 2 },
              },
            }
          : errors
      );
    }
    return route.fulfill({ json: { ok: true, items: [], logs: [], features: {}, counts: {} } });
  });
  await page.clock.install();
  await page.goto('/admin-settings#settings-system');
  await expect(page.locator('#systemVersion')).toHaveText('Unavailable');
  await expect(page.locator('#systemEnv')).toHaveText('Unavailable');
  await expect(page.locator('#systemDB')).toHaveText('Unavailable');
  await expect(page.locator('#dbConnectionStatus')).toHaveText('Error checking status');
  await expect(page.locator('#dbBackendType')).toHaveText('Unavailable');
  await expect(page.locator('#dbLastOperation')).toHaveText('Unavailable');

  available = true;
  await page.reload();
  await expect(page.locator('#systemVersion')).toHaveText('v18.1.0');
  await expect(page.locator('#systemEnv')).toHaveText('test');
  await expect(page.locator('#systemDB')).toHaveText('PostgreSQL');
  await expect(page.locator('#dbConnectionStatus')).toHaveText('Connected');
  await expect(page.locator('#dbBackendType')).toHaveText('PostgreSQL (compatibility adapter)');
  await expect(page.locator('#dbLastOperation')).toContainText('5 queries');
  connected = false;
  await page.clock.fastForward(31000);
  await expect(page.locator('#dbConnectionStatus')).toHaveText('Disconnected');
  available = false;
  await page.clock.fastForward(31000);
  await expect(page.locator('#dbConnectionStatus')).toHaveText('Error checking status');
  await expect(page.locator('#dbBackendType')).toHaveText('Unavailable');
  await expect(page.locator('#dbLastOperation')).toHaveText('Unavailable');
});
