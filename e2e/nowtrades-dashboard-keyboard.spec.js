import { test, expect } from '@playwright/test';
import {
  createRunId,
  seedBackendFixtures,
  cleanupBackendFixtures,
  loginAs,
} from './helpers/backend-fixtures.js';

test('@backend signed-in pages skip past navigation using the keyboard', async ({
  page,
  request,
  baseURL,
}) => {
  const runId = createRunId('keyboard');
  const { users } = await seedBackendFixtures(request, runId, { supplierTrade: true });
  try {
    await page.route(
      url => url.origin !== new URL(baseURL).origin,
      route => route.abort()
    );
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [user, routes] of [
      [users.customer, ['/dashboard/customer', '/plan', '/timeline', '/budget']],
      [users.supplier, ['/dashboard/supplier']],
    ]) {
      await loginAs(page, user);
      for (const route of routes) {
        const response = await page.goto(route, { waitUntil: 'load' });
        expect(response.status()).toBe(200);
        await expect(page).toHaveURL(new RegExp(`${route}$`));
        await page.keyboard.press('Tab');
        const skip = page.getByRole('link', { name: 'Skip to main content' });
        await expect(skip, route).toBeFocused();
        await expect(skip).toBeInViewport();
        await page.keyboard.press('Enter');
        await expect(page.locator('main#main-content'), route).toBeFocused();
      }
    }
  } finally {
    await cleanupBackendFixtures(request, runId);
  }
});
