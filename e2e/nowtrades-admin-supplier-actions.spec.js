import { expect, test } from '@playwright/test';
import { cleanupBackendFixtures, createRunId, loginAs, seedBackendFixtures } from './helpers/backend-fixtures.js';

test.describe('Admin supplier row actions @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated admin fixtures');
  for (const width of [320, 390, 1440]) {
    test(`row actions stay visible, legible and keyboard reachable at ${width}px`, async ({ page, context, baseURL }) => {
      const runId = createRunId('supplier-action-width');
      try {
        const { users, pendingSupplier } = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
        await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
        await page.setViewportSize({ width, height: 900 });
        await loginAs(page, users.admin);
        await page.goto('/admin-suppliers?verification=awaiting');
        const actions = page.getByRole('row', { name: new RegExp(pendingSupplier.name) }).locator('.admin-supplier-row-actions');
        await expect(actions.getByRole('button')).toHaveCount(5);
        const layout = await actions.evaluate(node => {
          const wrapper = node.closest('.table-wrapper');
          const bounds = wrapper.getBoundingClientRect();
          return {
            mode: getComputedStyle(node).display, left: bounds.left, right: bounds.right,
            scrolls: wrapper.scrollWidth > wrapper.clientWidth,
            buttons: [...node.querySelectorAll('button')].map(button => ({
              ...button.getBoundingClientRect().toJSON(), label: button.textContent.trim(),
              fits: button.scrollWidth <= button.clientWidth + 1,
            })),
          };
        });
        const rows = new Set(layout.buttons.map(item => Math.round(item.top / 4)));
        if (width <= 480) {
          expect(layout.mode).toBe('grid');
          expect(rows.size).toBeGreaterThanOrEqual(2);
          expect(layout.scrolls).toBe(false);
          for (const button of layout.buttons) {
            expect(button.width).toBeGreaterThanOrEqual(44);
            expect(button.height).toBeGreaterThanOrEqual(44);
            expect(button.fits).toBe(true);
            expect(button.left).toBeGreaterThanOrEqual(layout.left - 1);
            expect(button.right).toBeLessThanOrEqual(layout.right + 1);
          }
        } else {
          expect(layout.mode).toBe('flex');
          expect(rows.size).toBe(1);
        }
        await actions.getByRole('button', { name: 'View profile' }).focus();
        await page.keyboard.press('Tab');
        await expect(actions.getByRole('button', { name: 'Edit supplier' })).toBeFocused();
        await page.keyboard.press('Tab');
        const approve = actions.getByRole('button', { name: /Approve/ });
        await expect(approve).toBeFocused();
        await page.keyboard.press('Tab');
        const reject = actions.getByRole('button', { name: /Reject/ });
        await expect(reject).toBeFocused();
        await reject.click();
        const confirmation = page.getByRole('dialog').filter({ hasText: /Reject/i });
        await expect(confirmation).toBeVisible();
        await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(confirmation).toBeHidden();
        await expect(approve).toBeVisible();
      } finally {
        await cleanupBackendFixtures(page.request, runId);
      }
    });
  }
});

test.describe('Admin awaiting verification repaints after a saved decision @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated admin fixtures');
  for (const interrupt of [false, true]) {
    test(interrupt ? 'keeps the last good filtered rows on a refresh outage' : 'removes an approved trade from Awaiting without a reload', async ({ page, context, baseURL }) => {
      const runId = createRunId('supplier-awaiting-refresh');
      try {
        const { users, pendingSupplier, supplier } = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
        await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
        await page.setViewportSize({ width: 390, height: 844 });
        await loginAs(page, users.admin);
        await page.goto('/admin-suppliers?verification=awaiting');
        const filter = page.getByRole('combobox', { name: 'Filter by verification status' });
        const pending = page.getByRole('row').filter({ hasText: pendingSupplier.name });
        const previouslyApproved = page.getByRole('row').filter({ hasText: supplier.name });
        await expect(filter).toHaveValue('awaiting');
        await expect(pending).toBeVisible();
        await expect(previouslyApproved).toHaveCount(0);
        if (interrupt) {
          await page.route('**/api/admin/suppliers', route => route.fulfill({
            status: 503, json: { error: 'Synthetic supplier refresh outage' },
          }));
        }
        await pending.getByRole('button', { name: /Approve/ }).click();
        const response = page.waitForResponse(res =>
          res.request().method() === 'POST' && res.url().endsWith(`/suppliers/${pendingSupplier.id}/approve`)
        );
        await page.getByRole('dialog', { name: 'Approve Supplier' }).getByRole('button', { name: 'Approve', exact: true }).click();
        expect((await response).ok()).toBeTruthy();
        if (interrupt) {
          await expect(page.getByText('The change was saved, but the supplier list could not be refreshed.', { exact: false })).toBeVisible();
          await expect(pending).toBeVisible();
          await expect(page.getByText('Supplier approved', { exact: true })).toHaveCount(0);
          await page.unroute('**/api/admin/suppliers');
        } else {
          await expect(pending).toHaveCount(0);
        }
        await expect(filter).toHaveValue('awaiting');
        await expect(previouslyApproved).toHaveCount(0);
        const saved = await page.request.get('/api/admin/suppliers');
        expect(saved.ok()).toBeTruthy();
        const { items, suppliers } = await saved.json();
        expect((items ?? suppliers).find(item => item.id === pendingSupplier.id)).toMatchObject({ verified: true });
        await page.reload();
        await expect(filter).toHaveValue('awaiting');
        await expect(page.getByRole('table', { name: 'Trade businesses list' })).not.toContainText('Loading trade businesses');
        await expect(pending).toHaveCount(0);
      } finally {
        await cleanupBackendFixtures(page.request, runId);
      }
    });
  }
});

test.describe('Trade verification controls @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');

  for (const width of [320, 768]) {
    test(`trade badge verification actions fit at ${width}px`, async ({ page, context, request, baseURL }) => {
      const runId = createRunId('admin-trust-responsive');
      try {
        const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
        await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
        await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
        await loginAs(page, fixture.users.admin);
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/admin-supplier-detail?id=' + encodeURIComponent(fixture.supplier.id));
        const actions = page.locator('button[data-trust-badge]');
        await expect(actions.first()).toBeVisible();
        for (const action of await actions.all()) {
          const geometry = await action.evaluate(button => ({
            left: button.getBoundingClientRect().left,
            right: button.getBoundingClientRect().right,
            height: button.getBoundingClientRect().height,
            scrollWidth: button.scrollWidth,
            clientWidth: button.clientWidth,
          }));
          expect(geometry.left).toBeGreaterThanOrEqual(0);
          expect(geometry.right).toBeLessThanOrEqual(width);
          expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
          expect(geometry.height).toBeGreaterThanOrEqual(44);
        }
        const verify = actions.filter({ hasText: 'Confirm verified' }).first();
        await verify.focus();
        await page.keyboard.press('Enter');
        const modal = page.getByRole('dialog');
        await expect(modal).toBeVisible();
        await modal.getByRole('button', { name: 'Cancel' }).click();
        await expect(modal).toHaveCount(0);
        await expect(verify).toBeVisible();
      } finally {
        await cleanupBackendFixtures(request, runId);
      }
    });
  }
});

test.describe('Trade detail tab and metadata typography @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');
  for (const width of [320, 390, 412, 768, 1440]) {
    test(`trade detail labels and navigation remain legible at ${width}px`, async ({ page, context, baseURL }) => {
      const runId = createRunId('supplier-detail-typography');
      try {
        const fixture = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
        await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
        await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
        await loginAs(page, fixture.users.admin);
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/admin-supplier-detail?id=' + encodeURIComponent(fixture.supplier.id));
        await expect(page.locator('#supplierName')).toHaveText(fixture.supplier.name);
        const tabs = page.locator('.supplier-tabs button');
        await expect(tabs).toHaveCount(7);
        for (const tab of await tabs.all()) {
          const geometry = await tab.evaluate(button => ({
            text: button.textContent,
            ...button.getBoundingClientRect().toJSON(),
            scroll: button.scrollWidth,
            client: button.clientWidth,
          }));
          expect(geometry.left, geometry.text).toBeGreaterThanOrEqual(0);
          expect(geometry.right, geometry.text).toBeLessThanOrEqual(width);
          expect(geometry.scroll, geometry.text).toBeLessThanOrEqual(geometry.client + 1);
          if (width <= 768) {
            expect(geometry.height, geometry.text).toBeGreaterThanOrEqual(44);
          }
        }
        await page.getByText('Record details', { exact: true }).click();
        await expect(page.locator('#supplierMeta')).toBeVisible();
        await expect(page.locator('.supplier-meta-item strong').first()).toBeVisible();
        for (const label of await page.locator('.supplier-meta-item strong').all()) {
          const layout = await label.evaluate(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return { text: node.textContent, lines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size };
          });
          expect(layout.lines, layout.text).toBe(1);
        }
        await page.locator('.supplier-tabs').getByRole('button', { name: 'Analytics', exact: true }).focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('heading', { name: 'Performance Metrics' })).toBeVisible();
        await page.locator('.supplier-tabs').getByRole('button', { name: 'Overview', exact: true }).click();
        const details = page.getByText('Business and contact information', { exact: true });
        await expect(details).toBeVisible();
        await expect(page.locator('#businessInfo')).toBeHidden();
        await details.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('heading', { name: 'Business', exact: true })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Contact', exact: true })).toBeVisible();
        await expect(page.locator('#businessInfo')).toBeVisible();
        await expect(page.locator('#contactInfo')).toBeVisible();
      } finally {
        await cleanupBackendFixtures(page.request, runId);
      }
    });
  }
});
