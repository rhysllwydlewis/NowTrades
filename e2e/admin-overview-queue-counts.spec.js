import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const origin = 'https://overview-counts.test';

for (const width of [390, 1440]) {
  test(`Overview fetches one compact current queue response and retains unknown counts (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      window.AdminShared = {
        api: async path => {
          const response = await fetch(path);
          if (!response.ok) throw new Error('Fixture unavailable');
          return response.json();
        },
        showToast: () => {},
        animateCounter: (element, total) => {
          element.textContent = String(total);
        },
      };
    });
    const html = readFileSync('public/admin.html', 'utf8')
      .replace(/<script[\s\S]*?<\/script>/g, '')
      .replace('</body>', '<script defer src="/assets/js/pages/admin-init.js"></script></body>');
    let state = 'initial';
    let release;
    const delay = new Promise(resolve => {
      release = resolve;
    });
    const observed = [];
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/admin') return route.fulfill({ body: html, contentType: 'text/html' });
      if (url.pathname === '/assets/js/pages/admin-init.js')
        return route.fulfill({
          path: 'public' + url.pathname,
          contentType: 'application/javascript',
        });
      if (url.pathname.startsWith('/api/')) observed.push(url.pathname);
      if (url.pathname.endsWith('/auth/me'))
        return route.fulfill({
          json: { user: { id: 'fixture-admin', name: 'Fixture', role: 'admin' } },
        });
      if (url.pathname.endsWith('/users/summary'))
        return route.fulfill({ json: { total: 4, suppliers: { total: 1 } } });
      if (url.pathname.endsWith('/users/list')) return route.fulfill({ json: { items: [] } });
      if (url.pathname.endsWith('/metrics')) return route.fulfill({ json: { counts: {} } });
      if (url.pathname.endsWith('/overview/queue-counts')) {
        if (state === 'refresh') {
          await delay;
          return route.fulfill({
            json: { counts: { suppliers: 0, photos: 0, reviews: null, reports: 0 } },
          });
        }
        if (state === 'outage')
          return route.fulfill({ status: 503, json: { error: 'Fixture outage' } });
        return route.fulfill({
          json: { counts: { suppliers: 2, photos: 1, reviews: 0, reports: 0 } },
        });
      }
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
      return route.fulfill({ body: '' });
    });
    try {
      await page.goto(origin + '/admin');
      const refresh = page.locator('#refreshBtn');
      const primary = page.locator('#adhPrimary');
      await expect(primary).toHaveAttribute('href', '/admin-suppliers?verification=awaiting');
      await expect(page.locator('#pendingSupplierVerificationCount')).toHaveText('2');
      await expect(page.locator('#adhPendingPhotosCount')).toHaveText('1');
      await expect(refresh).not.toHaveAttribute('aria-disabled', 'true');
      state = 'refresh';
      await refresh.click();
      await expect(page.locator('#adhNext')).toHaveText('Checking what needs you…');
      await expect(page.locator('#pendingSupplierVerificationCount')).toHaveText('—');
      await expect(primary).toHaveAttribute('href', '/admin-users');
      await page.evaluate(() => {
        window.refreshDashboardData();
      });
      release();
      await expect(page.locator('#pendingReviewsCount')).toHaveText('—');
      await expect(page.locator('#pendingSupplierVerificationCount')).toHaveText('0');
      await expect(page.locator('#adhNext')).toContainText('Some queue counts could not be loaded');
      await expect(refresh).not.toHaveAttribute('aria-disabled', 'true');
      state = 'outage';
      await refresh.click();
      await expect(refresh).not.toHaveAttribute('aria-disabled', 'true');
      await expect(page.locator('#pendingSupplierVerificationCount')).toHaveText('—');
      await expect(page.locator('#pendingReportsCount')).toHaveText('—');
      expect(observed.filter(path => path.endsWith('/overview/queue-counts'))).toHaveLength(3);
      expect(
        observed.filter(path =>
          /\/(photos\/pending|reviews\/pending|reports\/pending|suppliers\/pending-verification)$/.test(
            path
          )
        )
      ).toEqual([]);
    } finally {
      release();
    }
  });
}
