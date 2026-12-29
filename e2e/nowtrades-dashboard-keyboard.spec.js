import { test, expect } from '@playwright/test';
import {
  createRunId,
  seedBackendFixtures,
  cleanupBackendFixtures,
  loginAs,
} from './helpers/backend-fixtures.js';

test('@backend signed-in pages retain keyboard navigation without skip links', async ({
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
        await expect(page.locator('main#main-content'), route).toHaveCount(1);
        await expect(page.getByRole('link', { name: /^skip to (main )?content$/i })).toHaveCount(0);
        await page.keyboard.press('Tab');
        await expect(page.locator('a:focus, button:focus, input:focus').first()).toBeVisible();
      }
    }
  } finally {
    await cleanupBackendFixtures(request, runId);
  }
});

test('@backend first-visit cookie dialog can be rejected before resuming keyboard navigation', async ({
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
    await expect(banner).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(banner.getByRole('link', { name: 'Privacy Policy' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(banner.getByRole('link', { name: 'Cookie Policy' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(banner.getByRole('button', { name: 'Accept all cookies' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(
      banner.getByRole('button', { name: 'Reject all non-essential cookies' })
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(banner).toBeHidden();
    await expect(page.getByRole('link', { name: /^skip to (main )?content$/i })).toHaveCount(0);
    await expect(page.locator('main#main-content')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('a:focus, button:focus, input:focus').first()).toBeVisible();
  } finally {
    await cleanupBackendFixtures(request, runId);
  }
});
