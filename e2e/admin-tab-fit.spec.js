import { test, expect } from '@playwright/test';

const origin = 'https://admin-tab-fit-fixture.test';
const pages = [
  ['admin-community', 'Community admin sections', 7],
  ['admin-debug', 'Debug sections', 6],
  ['admin-tickets', 'Enquiry sections', 3],
];
const scripts = new Set([
  'admin-shared.js',
  'core.js',
  'admin.js',
  'appeal-review.js',
  'admin-debug.js',
  'admin-debug-background-jobs.js',
  'admin-debug-mobile-improvements.js',
  'admin-tabs.js',
  'admin-pager.js',
  'admin-external-contacts-init.js',
  'admin-tickets-init.js',
  'modal-a11y.js',
]);

for (const [width, text] of [
  [320, 100],
  [390, 200],
  [768, 100],
  [1440, 100],
]) {
  for (const [slug, label, count] of pages) {
    test(`${label} exposes every section at ${width}px / ${text}% text`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const attemptedWrites = [];
      await page.route('**/*', async route => {
        const { origin: host, pathname } = new URL(route.request().url());
        if (host !== origin) return route.abort();
        if (pathname === `/${slug}`)
          return route.fulfill({ path: `public/${slug}.html`, contentType: 'text/html' });
        if (
          pathname.startsWith('/assets/css/') ||
          (pathname.startsWith('/assets/js/') && scripts.has(pathname.split('/').pop()))
        )
          return route.fulfill({ path: `public${pathname}` });
        if (!pathname.startsWith('/api/')) return route.abort();
        if (route.request().method() !== 'GET') {
          attemptedWrites.push(pathname);
          return route.fulfill({ status: 400, json: { error: 'Read-only fixture' } });
        }
        if (pathname.endsWith('/auth/me'))
          return route.fulfill({ json: { user: { id: 'fixture-staff', role: 'admin' } } });
        if (pathname.endsWith('/csrf-token'))
          return route.fulfill({ json: { csrfToken: 'fixture-token' } });
        return route.fulfill({
          json: {
            items: [],
            reports: [],
            runs: [],
            checks: [],
            content: {},
            responsiveness: {},
            safety: {},
            summary: {},
            pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
          },
        });
      });
      await page.goto(`${origin}/${slug}`);
      await page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
      if (slug === 'admin-debug')
        await expect(page.locator('.sc-tabs')).toHaveClass(/sc-tabs--mobile-enhanced/);
      const tablist = page.getByRole('tablist', { name: label });
      await expect(tablist.getByRole('tab')).toHaveCount(count);
      await expect
        .poll(() =>
          tablist.evaluate(el => {
            const bounds = el.getBoundingClientRect();
            return [...el.querySelectorAll('[role="tab"]')].flatMap(tab => {
              const box = tab.getBoundingClientRect();
              const good =
                box.width > 0 &&
                box.height >= 44 &&
                box.left >= bounds.left - 1 &&
                box.right <= Math.min(bounds.right, window.innerWidth) + 1;
              return good
                ? []
                : [
                    {
                      label: tab.textContent.trim(),
                      left: box.left,
                      right: box.right,
                      height: box.height,
                      boundsLeft: bounds.left,
                      boundsRight: bounds.right,
                      width: window.innerWidth,
                    },
                  ];
            });
          })
        )
        .toEqual([]);
      await expect(tablist.getByRole('tab', { selected: true })).toHaveCount(1);
      await tablist.getByRole('tab', { selected: true }).press('ArrowRight');
      await expect(tablist.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
      await expect(tablist.getByRole('tab').nth(1)).toBeFocused();
      expect(attemptedWrites).toEqual([]);
    });
  }
}
