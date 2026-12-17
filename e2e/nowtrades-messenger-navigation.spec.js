import { test, expect } from '@playwright/test';
import {
  createRunId,
  seedBackendFixtures,
  cleanupBackendFixtures,
  loginAs,
} from './helpers/backend-fixtures.js';

test('@backend mobile messenger opens the live NowTrades project entry page', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const runId = createRunId('messenger-nav');
  const { users } = await seedBackendFixtures(request, runId, { supplierTrade: true });
  try {
    await page.route(
      url => url.origin !== new URL(baseURL).origin,
      route => route.abort()
    );
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, users.customer);
    const response = await page.goto('/messenger/', { waitUntil: 'load' });
    expect(response.status()).toBe(200);
    await expect(page).toHaveURL(/\/messenger\/$/);
    await page.locator('#ef-mobile-toggle').click({ timeout: 4500 });
    await page.getByRole('link', { name: 'Plan Project', exact: true }).click({ timeout: 4500 });
    await expect(page).toHaveURL(/\/start$/);
    await expect(page.locator('main')).toBeVisible();
    await expect(page).toHaveTitle(/Plan.*Project.*NowTrades/i);
  } finally {
    await cleanupBackendFixtures(request, runId);
  }
});
