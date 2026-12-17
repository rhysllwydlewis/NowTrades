import { expect, test } from '@playwright/test';
import {
  cleanupBackendFixtures, createRunId, inspectBackendFixtures, loginAs, seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test.describe('Admin overview to moderation @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');

  async function prepareBrowser(page, context, baseURL) {
    await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
    await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
  }

  test('an admin opens the review queue and persists one synthetic moderation decision', async ({
    page, context, request, baseURL,
  }) => {
    const runId = createRunId('admin-review-decision');
    try {
      const fixtures = await seedBackendFixtures(request, runId, { supplierTrade: true });
      const id = fixtures.reviews.pendingId;
      const publicPath = `/api/suppliers/${encodeURIComponent(fixtures.supplier.id)}/reviews?sortBy=date`;
      const approvedIds = async () => {
        const response = await request.get(publicPath);
        expect(response.ok(), 'public reviews request').toBe(true);
        return (await response.json()).reviews.map(review => review.id).sort();
      };
      expect(await approvedIds()).toEqual([fixtures.reviews.approvedId]);

      await prepareBrowser(page, context, baseURL);
      await loginAs(page, fixtures.users.admin);
      await page.goto('/admin');
      await page.getByRole('link', { name: 'Review pending reviews' }).click();
      await expect(page).toHaveURL(new URL('/admin-moderation?tab=reviews', baseURL).href);
      await expect(page.getByRole('heading', { name: 'Moderation', exact: true })).toBeVisible();
      await expect(page.getByRole('tab', { name: /^Reviews/ })).toHaveAttribute('aria-selected', 'true');

      const queue = page.locator('#reviewQueue');
      const card = queue.locator(`[data-review-id="${id}"]`);
      await expect(card.getByText(`This review must remain hidden for ${runId}.`, { exact: true })).toBeVisible();
      await card.getByRole('button', { name: /dismiss report/i }).click();
      const confirm = page.getByRole('dialog', { name: 'Dismiss Report' });
      await confirm.getByRole('button', { name: 'Cancel' }).click();
      await expect(card).toBeVisible();
      expect(await approvedIds()).toEqual([fixtures.reviews.approvedId]);

      await card.getByRole('button', { name: /dismiss report/i }).click();
      const approval = page.waitForResponse(response =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === `/api/v2/admin/reviews/${encodeURIComponent(id)}/approve`
      );
      await confirm.getByRole('button', { name: 'Confirm' }).click();
      const saved = await approval;
      expect(saved.ok(), await saved.text()).toBe(true);
      await expect(card).toHaveCount(0);

      const stored = await inspectBackendFixtures(request, runId);
      expect(stored.collections.reviews.find(review => review.id === id)).toMatchObject({
        id, approved: true, flagged: false, moderation: { state: 'approved' },
      });
      expect(await approvedIds()).toEqual([fixtures.reviews.approvedId, id].sort());

      const queueReload = page.waitForResponse(response =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/v2/admin/reviews/pending'
      );
      await page.reload();
      expect((await queueReload).ok()).toBe(true);
      await expect(card).toHaveCount(0);
      await page.getByRole('button', { name: /back to dashboard/i }).click();
      await expect(page).toHaveURL(new URL('/admin', baseURL).href);
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('a signed-in customer is redirected from the ordinary moderation page', async ({
    page, context, request, baseURL,
  }) => {
    const runId = createRunId('admin-customer-boundary');
    try {
      const fixtures = await seedBackendFixtures(request, runId);
      await prepareBrowser(page, context, baseURL);
      await loginAs(page, fixtures.users.customer);
      await page.goto('/admin-moderation?tab=reviews');
      await expect(page).toHaveURL(new URL('/auth?reason=forbidden&required=admin', baseURL).href);
      await expect(page.getByRole('heading', { name: 'Moderation', exact: true })).toHaveCount(0);
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });
});
