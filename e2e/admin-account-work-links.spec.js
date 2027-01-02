import { test, expect } from '@playwright/test';

const origin = 'https://account-work-links.test';
const actor = { id: 'fixture-admin', role: 'admin', name: 'Fixture Admin', verified: true };
const scripts = [
  '/assets/js/admin-navbar.js',
  '/assets/js/admin-shared.js',
  '/assets/js/pages/admin-init.js',
  '/assets/js/pages/admin-users-init.js',
  '/assets/js/utils/admin-stripe-reporting.js',
  '/assets/js/pages/admin-messages-init.js',
  '/assets/js/pages/admin-exchange-nav.js',
];
const users = [
  {
    id: 'missing-user',
    name: 'Missing profile',
    email: 'missing@fixture.invalid',
    role: 'supplier',
    accountIssues: ['supplier_profile_missing'],
  },
  {
    id: 'suspended-user',
    name: 'Suspended account',
    email: 'suspended@fixture.invalid',
    role: 'customer',
    accountIssues: ['suspended'],
  },
  {
    id: 'healthy-user',
    name: 'No issue',
    email: 'healthy@fixture.invalid',
    role: 'customer',
    accountIssues: [],
  },
];
test('account issue count opens the exact existing admin user list filter', async ({ page }) => {
  const queries = [],
    writes = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', route => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.method() !== 'GET') {
      writes.push(url.pathname);
      return route.abort();
    }
    if (['/admin', '/admin-users'].includes(url.pathname))
      return route.fulfill({ path: `public${url.pathname}.html`, contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      url.pathname.endsWith('.css') ||
      url.pathname.endsWith('.svg')
    )
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: actor } });
    if (url.pathname.endsWith('/users/summary'))
      return route.fulfill({
        json: {
          total: 3,
          issueCount: 2,
          suppliers: {
            total: 2,
            approved: 2,
            pending: 0,
            suppliersWithoutProfile: 1,
            orphanedSuppliers: 1,
          },
          summary: { totalUsers: 3 },
          supplierHealth: { linkIssues: 2 },
          byRole: { supplier: 1 },
        },
      });
    if (url.pathname.endsWith('/users/list')) {
      const issue = url.searchParams.get('issue');
      queries.push(issue);
      const items = issue === 'any' ? users.filter(user => user.accountIssues.length) : users;
      return route.fulfill({ json: { ok: true, items, total: items.length, pages: 1, page: 1 } });
    }
    if (url.pathname.endsWith('/overview/queue-counts'))
      return route.fulfill({
        json: { counts: { photos: 0, reviews: 0, reports: 0, suppliers: 0 } },
      });
    return route.fulfill({ json: { counts: {}, items: [], total: 0, csrfToken: 'fixture' } });
  });
  await page.goto(origin + '/admin');
  const userLink = page
    .locator('#dashUserHealthRows .adh-row')
    .filter({ hasText: 'Account issues' })
    .getByRole('link');
  await expect(userLink).toHaveText('2');
  await userLink.click();
  await expect(page.locator('#ucIssueFilter')).toHaveValue('any');
  await expect.poll(() => queries.includes('any')).toBe(true);
  await expect(page.locator('#ucTableBody')).toContainText('Missing profile');
  await expect(page.locator('#ucTableBody')).toContainText('Suspended account');
  await expect(page.locator('#ucTableBody')).not.toContainText('No issue');
  await expect(page.getByRole('link').filter({ hasText: 'Missing trade profiles' })).toContainText(
    '1'
  );
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(2);
  }
  expect(writes).toEqual([]);
});
