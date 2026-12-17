import { expect, test } from '@playwright/test';
import {
  cleanupBackendFixtures, createRunId, loginAs, seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test.describe('Admin overview navigation and queue refresh @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated admin fixtures');

  async function actor(page, context, baseURL, runId) {
    const fixtures = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
    await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
    await loginAs(page, fixtures.users.admin);
    return fixtures;
  }

  test('mobile keyboard navigation reaches the actual waiting trade records', async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const runId = createRunId('admin-overview-verify');
    try {
      const fixture = await actor(page, context, baseURL, runId);
      await page.goto('/admin');
      await expect(page.getByRole('link', { name: /^skip to (main )?content$/i })).toHaveCount(0);
      await expect(page.locator('main#main-content')).toHaveCount(1);
      const review = page.getByRole('link', { name: 'Review pending trade verifications' });
      await expect(review).toHaveAttribute('href', '/admin-suppliers?verification=awaiting');
      for (let i = 0; i < 25 && !(await review.evaluate(node => node === document.activeElement)); i++) {
        await page.keyboard.press('Tab');
      }
      await expect(review).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/admin-suppliers\?verification=awaiting$/);
      await expect(page.getByRole('combobox', { name: 'Filter by verification status' })).toHaveValue('awaiting');
      await expect(page.getByRole('table').getByText(fixture.pendingSupplier.name, { exact: true })).toBeVisible();
      await expect(page.getByRole('table').getByText(fixture.supplier.name, { exact: true })).toHaveCount(0);
    } finally {
      await cleanupBackendFixtures(page.request, runId);
    }
  });

  test('a slow failed refresh clears stale moderation actions and distinguishes real zero', async ({ page, context, baseURL }) => {
    const runId = createRunId('admin-overview-refresh');
    await page.setViewportSize({ width: 1440, height: 900 });
    let release;
    const finished = new Promise(resolve => { release = resolve; });
    try {
      await actor(page, context, baseURL, runId);
      let refreshStarted = false;
      let reports = 0;
      await page.route('**/api/admin/photos/pending', route => route.fulfill({ json: { photos: [] } }));
      await page.route('**/api/admin/reviews/pending', route => route.fulfill({ json: { reviews: [] } }));
      await page.route('**/api/admin/metrics', route => refreshStarted
        ? route.fulfill({ status: 503, json: { error: 'Synthetic metrics outage' } })
        : route.continue());
      await page.route('**/api/admin/suppliers/pending-verification', route => route.fulfill({ json: { count: refreshStarted ? 0 : 1 } }));
      await page.route('**/api/admin/reports/pending', async route => {
        reports++;
        if (refreshStarted) {
          await finished;
          return route.fulfill({ status: 503, json: { error: 'Synthetic queue outage' } });
        }
        return route.fulfill({ json: { count: 0 } });
      });
      await page.goto('/admin');
      const primary = page.locator('#adhPrimary');
      const refresh = page.locator('#refreshBtn');
      await expect(primary).toHaveAttribute('href', '/admin-suppliers?verification=awaiting');
      await expect(refresh).not.toHaveAttribute('aria-disabled', 'true');
      refreshStarted = true;
      await refresh.focus();
      await page.keyboard.press('Enter');
      await expect(refresh).toBeFocused();
      await expect(refresh).toHaveAttribute('aria-disabled', 'true');
      await expect(primary).toHaveAttribute('href', '/admin-users');
      await expect(page.locator('#adhNext')).toHaveText('Checking what needs you…');
      await page.evaluate(() => { window.refreshDashboardData(); });
      release();
      await expect(page.locator('#adhNext')).toContainText('Some queue counts could not be loaded');
      await expect(page.locator('#pendingReportsCount')).toHaveText('—');
      await expect(page.locator('#pendingSupplierVerificationCount')).toHaveText('0');
      await expect(page.locator('#totalPackagesCount')).toHaveText('—');
      await expect(page.locator('#totalSuppliersCountCard')).toHaveText('—');
      await expect(page.locator('#status')).toHaveText('Dashboard loaded with warnings.');
      await expect(refresh).not.toHaveAttribute('aria-disabled', 'true');
      expect(reports).toBe(2);
    } finally {
      release();
      await cleanupBackendFixtures(page.request, runId);
    }
  });
});
