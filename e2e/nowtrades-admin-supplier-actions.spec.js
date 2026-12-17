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
          expect(layout.scrolls).toBe(true);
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
