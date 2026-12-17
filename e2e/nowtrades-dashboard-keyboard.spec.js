import { test, expect } from '@playwright/test';
import {
  createRunId,
  seedBackendFixtures,
  cleanupBackendFixtures,
  loginAs,
} from './helpers/backend-fixtures.js';

test('@backend signed-in pages skip past navigation using the keyboard', async ({
  page,
  context,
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
    // This journey tests a returning account with a prior consent choice.
    // The first-visit cookie dialog deliberately takes focus and has its own acceptance.
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
    ]);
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

test('@backend first-visit cookie dialog can be rejected by keyboard before skipping dashboard navigation', async ({
  page,
  request,
  baseURL,
}) => {
  const runId = createRunId('keyboard-first-visit');
  const { users } = await seedBackendFixtures(request, runId, { supplierTrade: true });
  try {
    await page.route(
      url => url.origin !== new URL(baseURL).origin,
      route => route.abort()
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, users.customer);
    // Make the reveal outlast the old fixed focus delay. The keyboard journey should
    // wait for the genuinely rendered dialog, not happen to pass on a fast frame.
    await page.addInitScript(() => {
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          const style = document.createElement('style');
          style.textContent = '.cookie-consent-banner { transition-delay: 320ms !important; }';
          document.head.append(style);
        },
        { once: true }
      );
    });
    await page.goto('/dashboard/customer');
    const banner = page.getByRole('dialog', { name: 'Cookie consent' });
    await expect(banner.getByRole('button', { name: 'Accept all cookies' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(
      banner.getByRole('button', { name: 'Reject non-essential cookies' })
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(banner).toBeHidden();
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main-content')).toBeFocused();
  } finally {
    await cleanupBackendFixtures(request, runId);
  }
});
