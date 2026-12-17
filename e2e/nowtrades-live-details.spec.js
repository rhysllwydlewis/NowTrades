/* global document:readonly, window:readonly */
import { test, expect } from '@playwright/test';
import {
  seedBackendFixtures,
  cleanupBackendFixtures,
  createRunId,
  loginAs,
} from './helpers/backend-fixtures.js';

test('@backend real detail pages use canonical routes and preserve synthetic customer navigation', async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  const runId = createRunId('details');
  const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
  const exceptions = [];
  page.on('pageerror', error => exceptions.push(error.message));
  await page.route(
    url => url.origin !== new URL(baseURL).origin,
    route => route.abort()
  );
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await loginAs(page, fixture.users.customer);
    for (const item of [fixture.supplier, fixture.package]) {
      const response = await page.goto(item.path, { waitUntil: 'load' });
      expect(response.status(), item.path).toBe(200);
      await expect(page.locator('main')).toBeVisible();
      await expect(page.locator('main')).toContainText(item.name || item.title);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        new RegExp(`${item.path}$`)
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      ).toBeLessThanOrEqual(1);
      await testInfo.attach(item.name ? 'synthetic-trade-profile' : 'synthetic-package-detail', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    }
    await page.goto('/supplier/profile-customization');
    await expect(page).toHaveURL(/\/dashboard\/customer/);
    expect(exceptions).toEqual([]);
  } finally {
    await cleanupBackendFixtures(request, runId);
  }
});
