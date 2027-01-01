import { test, expect } from '@playwright/test';
const origin = 'https://compact-task-fixture.test';
const scripts = new Set([
  '/assets/js/admin-shared.js',
  '/assets/js/admin-navbar.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-marketplace-init.js',
  '/assets/js/pages/admin-marketplace-dom-init.js',
  '/assets/js/pages/admin-debug.js',
  '/assets/js/pages/admin-debug-background-jobs.js',
  '/assets/js/pages/admin-debug-mobile-improvements.js',
]);

test('marketplace and debug compact task headers preserve visible and keyboard-ready primary controls', async ({
  page,
}) => {
  const writes = [];
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (['/admin-marketplace', '/admin-debug'].includes(url.pathname)) {
      return route.fulfill({ path: `public${url.pathname}.html`, contentType: 'text/html' });
    }
    if (
      scripts.has(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    ) {
      return route.fulfill({ path: 'public' + url.pathname });
    }
    if (!url.pathname.startsWith('/api/')) return route.abort();
    if (request.method() !== 'GET') {
      writes.push(url.pathname);
      return route.fulfill({ status: 400, json: { error: 'Fixture reads only' } });
    }
    if (url.pathname.endsWith('/auth/me')) {
      return route.fulfill({
        json: { user: { id: 'fixture-staff', role: 'admin', name: 'Fixture' } },
      });
    }
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname.endsWith('/marketplace/listings'))
      return route.fulfill({ json: { listings: [] } });
    if (url.pathname.endsWith('/system-checks/catalog'))
      return route.fulfill({ json: { catalog: [] } });
    if (url.pathname.endsWith('/system-checks')) {
      return route.fulfill({
        json: {
          runs: [
            {
              status: 'fail',
              startedAt: '2026-12-01T10:00:00Z',
              checks: [{ name: 'Synthetic fixture', type: 'api', ok: false, statusCode: 503 }],
            },
          ],
        },
      });
    }
    return route.fulfill({ json: { notifications: [], count: 0, counts: {} } });
  });
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [768, 100],
    [1440, 100],
    [320, 200],
    [390, 200],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [path, selector] of [
      ['/admin-marketplace', '#heroReviewPendingBtn'],
      ['/admin-debug', '#sc-run-btn'],
    ]) {
      await page.goto(origin + path);
      await page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
      await expect(page.getByRole('navigation', { name: 'Admin navigation' })).toBeVisible();
      const header = page.locator('.admin-compact-task-header');
      const action = page.locator(selector);
      await expect(header.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(action).toBeEnabled();
      if (path === '/admin-debug')
        await expect(page.locator('#sc-view-failures-btn')).toBeVisible();
      const bounds = await action.boundingBox();
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
      expect(bounds.y).toBeLessThan(500);
      expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        `${path} ${width}px ${text}% page width`
      ).toBeTruthy();
      expect(
        await action.evaluate(el => {
          const box = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          );
        })
      ).toBeTruthy();
      await action.focus();
      await expect(action).toBeFocused();
      // No actual debug or marketplace operation is run.
    }
  }
  expect(writes).toEqual([]);
});
