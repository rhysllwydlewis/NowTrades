import { test, expect } from '@playwright/test';

const origin = 'https://editorial-feature-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-packages-init.js',
  '/assets/js/pages/admin-content-receipts.js',
  '/assets/js/pages/admin-content-init.js',
];

for (const width of [320, 1440]) {
  test(`editorial feature copy distinguishes plan eligibility at ${width}px`, async ({ page }) => {
    const writes = [];
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() !== 'GET') {
        writes.push(url.pathname);
        return route.abort();
      }
      if (['/admin-packages', '/admin-content'].includes(url.pathname))
        return route.fulfill({ path: `public${url.pathname}.html`, contentType: 'text/html' });
      if (
        scripts.includes(url.pathname) ||
        (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
      )
        return route.fulfill({ path: `public${url.pathname}` });
      if (url.pathname.endsWith('.js'))
        return route.fulfill({ body: '', contentType: 'application/javascript' });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'fixture' } });
      if (url.pathname === '/api/admin/suppliers')
        return route.fulfill({ json: { items: [{ id: 'fixture', name: 'Fixture trade' }] } });
      if (url.pathname === '/api/admin/packages') {
        if (url.searchParams.get('view') === 'editor-window') {
          return route.fulfill({ json: {
            items: [], total: 0, baseTotal: 0, page: 1, pages: 1, limit: 50,
            snapshot: 'a'.repeat(64), restarted: false, selected: null,
          } });
        }
        // Content Manager still consumes the unchanged default featured list.
        return route.fulfill({ json: { items: [] } });
      }
      return route.fulfill({ json: [] });
    });
    await page.goto(`${origin}/admin-packages`);
    await expect(page.locator('.admin-pager__label')).toHaveText('No services');
    await expect(page.locator('#serviceWindowStatus')).toBeHidden();
    await expect(page.locator('#servicesFeatureHelp')).toBeVisible();
    await expect(page.locator('#servicesFeatureHelp')).toHaveText(
      'Feature prioritises category listings; homepage sponsorship is plan-based.'
    );
    await page.locator('#addPackageBtn').click();
    const editorial = page.locator('#packageFeatured');
    await expect(editorial).toBeVisible();
    await expect(editorial).toHaveAccessibleName('Editorial feature (category listings)');
    await expect(editorial).toHaveAccessibleDescription(
      'This does not control homepage placement; sponsorship is plan-based.'
    );
    await page.goto(`${origin}/admin-content`);
    await page.locator('button[data-tab="featured"]').click();
    await expect(page.locator('#featured')).toBeVisible();
    await expect(page.locator('#featured .card > p.small').first()).toBeVisible();
    await expect(page.locator('#featured')).toContainText(
      'Editorial flags prioritise category listings and contribute to the separate featured-services feed. Homepage sponsorship is plan-based, not controlled here.'
    );
    expect(writes).toEqual([]);
  });
}
