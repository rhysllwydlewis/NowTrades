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
  test('service management labels and existing listing actions stay aligned', async ({
    page, context, baseURL,
  }) => {
    const runId = createRunId('admin-service-copy');
    try {
      const fixture = await actor(page, context, baseURL, runId);
      await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
      await page.goto('/admin');
      await expect(page.locator('#packageManagementBtn')).toHaveText('Services');
      await page.goto('/admin-packages');
      await expect(page.getByRole('heading', { name: 'Service Management' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'All Services' })).toBeVisible();
      await expect(page.getByRole('search', { name: 'Search and filter services' })).toBeVisible();
      const row = page.locator('#packagesContainer tbody tr', { hasText: fixture.package.title });
      await expect(row).toBeVisible();
      await row.getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Edit Service' })).toBeVisible();
      await expect(page.getByLabel('Service Title')).toHaveValue(fixture.package.title);
      await expect(page.getByRole('button', { name: 'Save Service' })).toBeVisible();
      await page.locator('#cancelFormBtn').click();
      await page.getByRole('button', { name: '+ Add Service' }).click();
      await expect(page.getByRole('heading', { name: 'Add Service' })).toBeVisible();
      await page.locator('#cancelFormBtn').click();
      await page.getByLabel('Search services', { exact: true }).fill('no-such-service-zzzz');
      await expect(page.locator('#packagesContainer')).toContainText('No services found.');
      await page.getByLabel('Search services', { exact: true }).fill('');
      await expect(row).toBeVisible();
      await page.goto('/admin-supplier-detail?id=' + encodeURIComponent(fixture.supplier.id));
      await page.getByRole('button', { name: 'Services', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Services', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Add New Service' })).toBeVisible();
      await page.goto('/admin-content');
      await expect(page.getByRole('link', { name: 'Manage services' })).toBeVisible();
      await page.getByRole('button', { name: 'Featured Services' }).click();
      await expect(page.getByRole('heading', { name: 'Featured Services' })).toBeVisible();
      await page.goto('/admin-search');
      await expect(page.getByRole('button', { name: 'Services', exact: true })).toBeVisible();
      await page.goto('/admin-settings#settings-features');
      await expect(page.getByText('Require Service Approval', { exact: true })).toBeVisible();
      await expect(page.getByRole('checkbox', { name: /^Require Service Approval/ })).toHaveCount(1);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/admin-packages');
      await expect(page.getByRole('heading', { name: 'Service Management' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    } finally {
      await cleanupBackendFixtures(page.request, runId);
    }
  });

  for (const width of [320, 768]) {
    test(`service management filters and row actions fit at ${width}px`, async ({
      page, context, baseURL,
    }) => {
      const runId = createRunId('service-narrow-controls');
      try {
        const fixture = await actor(page, context, baseURL, runId);
        await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/admin-packages');
        const inViewport = async (control) => {
          await expect(control).toBeVisible();
          const bounds = await control.boundingBox();
          expect(bounds.x).toBeGreaterThanOrEqual(0);
          expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
          expect(bounds.height).toBeGreaterThanOrEqual(44);
        };
        for (const name of ['All', 'Real Only', 'Test Only']) {
          const filter = page.getByRole('button', { name, exact: true });
          await inViewport(filter);
          await filter.click();
          await expect(filter).toHaveAttribute('aria-pressed', 'true');
        }
        await page.getByRole('button', { name: 'All', exact: true }).click();
        await page.getByLabel('Search services', { exact: true }).fill(fixture.package.title);
        const table = page.getByRole('table', { name: 'Services list' });
        await expect(table.getByRole('rowgroup')).toHaveCount(2);
        for (const heading of ['Image', 'Title', 'Price', 'Status', 'Actions']) {
          await expect(table.getByRole('columnheader', { name: heading, exact: true })).toBeVisible();
        }
        const row = table.getByRole('row').filter({ hasText: fixture.package.title });
        await expect(row.getByRole('cell')).toHaveCount(5);
        await expect(row.getByRole('cell').filter({ hasText: fixture.package.title })).toBeVisible();
        await expect(row).toBeVisible();
        for (const action of ['editPackage', 'toggleApproval', 'toggleFeatured', 'deletePackage']) {
          await inViewport(row.locator(`button[data-action="${action}"]`));
        }
        const edit = row.getByRole('button', { name: 'Edit', exact: true });
        await edit.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('heading', { name: 'Edit Service' })).toBeVisible();
        await expect(page.getByLabel('Service Title')).toHaveValue(fixture.package.title);
        await page.locator('#cancelFormBtn').click();
        await expect(row).toBeVisible();
      } finally {
        await cleanupBackendFixtures(page.request, runId);
      }
    });
  }

});

test.describe('Partner programme and analytics responsive layout @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');

  for (const width of [320, 768]) {
    test(`partner award table remains readable at ${width}px`, async ({ page, context, baseURL }) => {
      const runId = createRunId('admin-partner-rates-width');
      try {
        const fixture = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
        await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
        await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
        await loginAs(page, fixture.users.admin);
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/admin-partners');
        const table = page.getByRole('table', { name: 'Partner credit rates' });
        await expect(table).toBeVisible();
        const bounds = await table.boundingBox();
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
        const tableLayout = await table.evaluate(node => ({
          clientWidth: node.clientWidth, scrollWidth: node.scrollWidth,
          children: [...node.querySelectorAll('th, td, span')].map(cell => ({
            text: cell.textContent, width: cell.clientWidth, scroll: cell.scrollWidth,
            right: cell.getBoundingClientRect().right, whiteSpace: getComputedStyle(cell).whiteSpace,
            minWidth: getComputedStyle(cell).minWidth, display: getComputedStyle(cell).display,
          })),
        }));
        expect(tableLayout.scrollWidth, JSON.stringify(tableLayout)).toBeLessThanOrEqual(tableLayout.clientWidth + 1);
        for (const cell of tableLayout.children) {
          expect(cell.scroll, cell.text).toBeLessThanOrEqual(cell.width + 1);
        }
        for (const heading of ['Trigger event', 'Award', 'Limit']) {
          await expect(table.getByRole('columnheader', { name: heading, exact: true })).toBeVisible();
        }
        for (const award of ['+10 cr', '+100 cr', '+110 cr']) {
          await expect(table.getByText(award, { exact: true })).toBeVisible();
        }
      } finally {
        await cleanupBackendFixtures(page.request, runId);
      }
    });

    test(`analytics CSV export label remains readable at ${width}px`, async ({ page, context, baseURL }) => {
      const runId = createRunId('admin-analytics-export-width');
      try {
        const fixture = await seedBackendFixtures(page.request, runId);
        await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
        await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
        await loginAs(page, fixture.users.admin);
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/admin-analytics');
        const button = page.getByRole('button', { name: 'Export current period CSV' });
        await expect(button).toBeVisible();
        const bounds = await button.boundingBox();
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
        expect(await button.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        await button.focus();
        await expect(button).toBeFocused();
      } finally {
        await cleanupBackendFixtures(page.request, runId);
      }
    });
  }
});

test.describe('NowTrades media configuration labels @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');

  test('homepage defaults match the trade media fields', async ({ page, context, baseURL }) => {
    const runId = createRunId('admin-home-trade-media');
    try {
      const fixture = await seedBackendFixtures(page.request, runId);
      await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
      await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
      await loginAs(page, fixture.users.admin);
      // The saved/default values still exist in the authenticated manager
      // contract; legacy automatic search controls are intentionally inactive.
      const responsePromise = page.waitForResponse(response =>
        new URL(response.url()).pathname === '/api/v1/admin/homepage/manager' &&
        response.request().method() === 'GET'
      );
      await page.goto('/admin-homepage');
      const response = await responsePromise;
      expect(response.ok()).toBe(true);
      const { success, manager } = await response.json();
      expect(success).toBe(true);
      const library = manager.versions.v1.settings.mediaLibrary;
      expect(library.pexelsQueries).toEqual(expect.objectContaining({
        venues: 'UK house renovation builders',
        catering: 'kitchen installation carpentry',
        entertainment: 'electrician installing light fixture',
        photography: 'finished home renovation interior',
      }));
      expect(library.pexelsVideoQueries).toEqual(expect.objectContaining({
        venues: 'house construction site',
        catering: 'kitchen fitting carpentry',
        entertainment: 'electrician wiring installation',
        photography: 'finished home refurbishment',
      }));
      const sourceControl = page.getByLabel('Media source', { exact: true });
      await expect(page.locator('#heroManagerContext')).toContainText('built-in artwork');
      await expect(sourceControl).toHaveValue(library.mode);
      await expect(sourceControl.locator('option')).toHaveText([
        'Saved Pexels photos',
        'Saved Pexels videos',
        'Saved Pexels photos and videos',
        'Selected Pexels only',
        'Selected Pexels and uploads',
        'Uploaded media only',
      ]);
      await expect(page.getByLabel('Photos', { exact: true })).toBeChecked({ checked: library.mediaTypes.photos !== false });
      await expect(page.getByLabel('Videos', { exact: true })).toBeChecked({ checked: library.mediaTypes.videos === true });
      await expect(page.getByLabel(/^(Photo|Video) search:/)).toHaveCount(0);
      await expect(page.locator('#heroFallbackEnabled, #heroFallbackMinimum, #heroIntervalSeconds, #heroTransitionEffect, #heroTransitionDuration')).toHaveCount(0);
      await expect(page.locator('#heroSettingsForm')).not.toContainText(/automatic|rotation/i);
      await expect(page.getByRole('heading', { name: 'Selected hero media queue' })).toBeVisible();
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const geometry = await page.locator('.homepage-manager-layout').evaluate(grid => ({
          width: document.documentElement.scrollWidth,
          tracks: getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length,
        }));
        expect(geometry, `workspace at ${width}px`).toEqual({ width, tracks: width > 1180 ? 2 : 1 });
        const source = page.getByLabel('Media source', { exact: true });
        await source.focus();
        await expect(source).toBeFocused();
        const bounds = await source.boundingBox();
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      }
    } finally {
      await cleanupBackendFixtures(page.request, runId);
    }
  });

  test('media centre category chips offer trade searches', async ({ page, context, baseURL }) => {
    const runId = createRunId('admin-trade-media-chips');
    try {
      const fixture = await seedBackendFixtures(page.request, runId);
      await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
      await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
      await loginAs(page, fixture.users.admin);
      // Only the provider-availability and media fetch are synthetic. The
      // authenticated category API must respond from the real local server.
      await page.route('**/api/pexels/status', route => route.fulfill({ json: { configured: true } }));
      await page.route('**/api/pexels/curated?*', route => route.fulfill({ json: { photos: [], total_results: 0 } }));
      await page.goto('/admin-media');
      const chips = page.locator('#categoryChips');
      for (const category of ['Building work', 'Plumbing', 'Electrical work', 'Kitchen fitting', 'Roofing', 'Carpentry', 'Finished projects']) {
        await expect(chips.getByRole('button', { name: new RegExp(category) })).toBeVisible();
      }
      await expect(chips).not.toContainText(/venues|catering|photography|entertainment|flowers/i);
    } finally {
      await cleanupBackendFixtures(page.request, runId);
    }
  });

  test('supplier average rating uses the navy brand rather than old teal', async ({ page, context, baseURL }) => {
    const runId = createRunId('admin-supplier-rating-brand');
    try {
      const fixture = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
      await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
      await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
      await loginAs(page, fixture.users.admin);
      await page.goto('/admin-supplier-detail?id=' + encodeURIComponent(fixture.supplier.id));
      await page.getByRole('button', { name: 'Analytics', exact: true }).click();
      const stat = page.locator('.stat-box-blue');
      await expect(stat).toContainText('Average Rating');
      await expect(stat).toHaveCSS('border-top-color', 'rgb(16, 40, 58)');
    } finally {
      await cleanupBackendFixtures(page.request, runId);
    }
  });
});

test.describe('Compact admin navigation and recent user identity @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');
  for (const width of [320, 390, 412]) {
    test(`all admin header controls and recent user names remain readable at ${width}px`, async ({ page, context, baseURL }) => {
      const runId = createRunId('admin-compact-header');
      try {
        const fixture = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
        await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
        await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
        await loginAs(page, fixture.users.admin);
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/admin');
        const nav = page.getByRole('navigation', { name: 'Admin navigation' });
        for (const id of ['adminQuickNavBtn', 'adminNotifBellBtn', 'navRefreshBtn', 'adminUserBtn']) {
          const button = nav.locator('#' + id);
          await expect(button).toBeVisible();
          const b = await button.boundingBox();
          expect(b.x, id).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width, id).toBeLessThanOrEqual(width);
          expect(b.width, id).toBeGreaterThanOrEqual(44);
          expect(b.height, id).toBeGreaterThanOrEqual(44);
        }
        const recentUsers = page.locator('#recentUsersSection');
        const summary = recentUsers.locator('summary');
        await expect(recentUsers).toHaveJSProperty('open', false);
        await expect(summary).toBeVisible();
        await summary.focus();
        await page.keyboard.press('Enter');
        await expect(recentUsers).toHaveJSProperty('open', true);
        const identity = page.locator('#users .adh-user__email').filter({ hasText: fixture.users.customer.email });
        await expect(identity).toBeVisible();
        const row = identity.locator('..');
        for (const item of await row.locator('.adh-user__name, .adh-user__email').all()) {
          const metrics = await item.evaluate(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return {
              text: node.textContent,
              scroll: node.scrollWidth,
              client: node.clientWidth,
              right: Math.max(...[...range.getClientRects()].map(rect => rect.right)),
            };
          });
          expect(metrics.scroll, metrics.text).toBeLessThanOrEqual(metrics.client + 1);
          expect(metrics.right, metrics.text).toBeLessThanOrEqual(width);
        }
        await nav.locator('#adminQuickNavBtn').focus();
        await page.keyboard.press('Enter');
        await expect(nav.locator('#adminQuickNavBtn')).toHaveAttribute('aria-expanded', 'true');
        await page.keyboard.press('Escape');
        await expect(nav.locator('#adminQuickNavBtn')).toHaveAttribute('aria-expanded', 'false');
      } finally {
        await cleanupBackendFixtures(page.request, runId);
      }
    });
  }
});
