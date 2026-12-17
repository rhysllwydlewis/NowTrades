import { expect, test } from '@playwright/test';
import { cleanupBackendFixtures, createRunId, getCsrfToken, loginAs, seedBackendFixtures } from './helpers/backend-fixtures.js';

test.describe('Signed-in NowTrades brand surfaces @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated signed-in fixtures');

  for (const width of [390, 1440]) {
    test(`customer account and marketplace labels and active styling at ${width}px`, async ({ page, context, baseURL }, testInfo) => {
      const runId = createRunId('signed-in-customer-brand');
      try {
        const { users } = await seedBackendFixtures(page.request, runId);
        await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
        await page.setViewportSize({ width, height: 900 });
        await loginAs(page, users.customer);
        await page.goto('/settings#account-type-card');
        const openTrade = page.getByRole('button', { name: 'Open a trade account' });
        await expect(openTrade).toBeVisible();
        await openTrade.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('button', { name: 'Switch to a trade account' })).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('settings-trade-account.png') });
        await page.goto('/my-marketplace-listings');
        await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveCSS('border-bottom-color', 'rgb(255, 176, 32)');
        await page.getByRole('button', { name: 'Saved Items' }).click();
        const saved = page.getByRole('button', { name: 'Saved Items' });
        await expect(saved).toHaveClass(/active/);
        await expect(saved).toHaveCSS('color', 'rgb(147, 73, 0)');
        await page.screenshot({ path: testInfo.outputPath('marketplace-saved.png') });
        await page.goto('/messenger/');
        await expect(page).toHaveTitle('Messenger | NowTrades');
        await page.getByRole('button', { name: 'New conversation', exact: true }).click();
        const contact = page.getByRole('dialog', { name: 'New message' });
        const tradeSearch = contact.getByLabel('Search tradespeople');
        await expect(tradeSearch).toBeFocused();
        await tradeSearch.fill('Unaffiliated Brand Fixture 9372');
        await expect(contact.getByRole('status')).toContainText('No tradespeople found');
        await page.screenshot({ path: testInfo.outputPath('messenger-trade-search.png') });
      } finally {
        await cleanupBackendFixtures(page.request, runId);
      }
    });

    test(`trade workspace and admin search accents at ${width}px`, async ({ page, context, baseURL }, testInfo) => {
      const runId = createRunId('signed-in-ops-brand');
      try {
        const { users, supplier } = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
        await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
        await page.setViewportSize({ width, height: 900 });
        await loginAs(page, users.supplier);
        await page.goto('/dashboard/supplier');
        await expect(page).toHaveTitle('Trade Dashboard — NowTrades');
        const category = await page.request.patch(`/api/me/suppliers/${supplier.id}`, {
          headers: { 'x-csrf-token': await getCsrfToken() }, data: { category: 'Other' },
        });
        expect(category.ok()).toBe(true);
        await page.goto('/supplier/profile-customization');
        await expect(page.locator('#pc-theme-auto-note')).toContainText('The NowTrades default accent');
        await expect(page.locator('#sup-save-btn')).toHaveCSS('background-color', 'rgb(255, 176, 32)');
        await expect(page.getByRole('radio', { name: /Automatic/ })).toBeChecked();
        await page.getByRole('radio', { name: /Custom/ }).check();
        await expect(page.getByRole('button', { name: 'Teal', exact: true })).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('trade-profile-customisation.png') });
        await page.goto('/supplier/marketplace-new-listing');
        await expect(page.getByRole('heading', { name: 'List an Item' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Publish Listing' })).toHaveCSS('background-color', 'rgb(255, 176, 32)');
        await page.screenshot({ path: testInfo.outputPath('trade-marketplace-editor.png') });
        await loginAs(page, users.admin);
        await page.goto('/admin-search');
        const search = page.locator('#globalSearchForm button[type=submit]');
        await expect(search).toBeVisible();
        await expect(search).toHaveCSS('background-color', 'rgb(255, 176, 32)');
        await expect(search).toHaveCSS('color', 'rgb(16, 40, 58)');
        await expect(page.locator('.search-filter-chip.active').first()).toHaveCSS('background-color', 'rgb(255, 246, 230)');
        await page.screenshot({ path: testInfo.outputPath('admin-search.png') });
      } finally {
        await cleanupBackendFixtures(page.request, runId);
      }
    });
  }
});
