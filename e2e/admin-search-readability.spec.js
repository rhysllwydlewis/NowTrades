import { expect, test } from '@playwright/test';

async function fixture(page) {
  let fail = true;
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== 'https://search-fixture.test') return route.abort();
    if (u.pathname === '/admin-search')
      return route.fulfill({ path: 'public/admin-search.html', contentType: 'text/html' });
    if (
      u.pathname.startsWith('/assets/') &&
      (u.pathname.endsWith('.css') ||
        u.pathname.endsWith('/admin-search-init.js') ||
        u.pathname.endsWith('/admin-shared.js'))
    )
      return route.fulfill({ path: 'public' + u.pathname });
    if (u.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (u.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: { user: { id: 'fixture', name: 'Demo Admin', role: 'admin' } },
      });
    if (u.pathname === '/api/admin/search') {
      if (fail) {
        fail = false;
        return route.fulfill({ status: 503, json: { error: 'Internal fixture details' } });
      }
      return route.fulfill({ json: { results: {}, totals: {} } });
    }
    return route.fulfill({
      body: '',
      contentType: u.pathname.endsWith('.js') ? 'application/javascript' : 'text/plain',
    });
  });
  await page.goto('https://search-fixture.test/admin-search');
}
for (const width of [320, 390, 768, 1440]) {
  test('search query remains legible at normal and enlarged text, ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixture(page);
    const field = page.getByRole('searchbox');
    const button = page.getByRole('button', { name: 'Search', exact: true });
    await field.fill('Cardiff plumbing');
    for (const size of ['100%', '200%']) {
      await page.evaluate(scale => {
        document.documentElement.style.fontSize = scale;
      }, size);
      const bounds = await field.evaluate(input => {
        const css = getComputedStyle(input);
        const form = input.closest('form');
        return {
          usable: input.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
          overflow: form.scrollWidth - form.clientWidth,
          right: form.getBoundingClientRect().right,
          inputBottom: input.getBoundingClientRect().bottom,
          buttonTop: form.querySelector('button[type="submit"]').getBoundingClientRect().top,
        };
      });
      expect(bounds.usable).toBeGreaterThan(85);
      expect(bounds.overflow).toBeLessThanOrEqual(1);
      expect(bounds.right).toBeLessThanOrEqual(width);
      if (width === 320) {
        expect(bounds.buttonTop).toBeGreaterThanOrEqual(bounds.inputBottom);
      }
      await expect(button).toBeVisible();
      await expect(field).toHaveValue('Cardiff plumbing');
    }
  });
}
test('one sanitised error, retained filters and query, and keyboard retry', async ({ page }) => {
  await fixture(page);
  const field = page.getByRole('searchbox');
  await page.getByRole('button', { name: 'Tickets', exact: true }).click();
  await field.fill('Cardiff plumbing');
  await field.press('Enter');
  await expect(page.getByRole('status')).toHaveText(
    'Search unavailable. Select Search to try again.'
  );
  await expect(page.locator('#searchResultsContainer')).toBeEmpty();
  await expect(page.getByText('Internal fixture details')).toHaveCount(0);
  await expect(field).toHaveValue('Cardiff plumbing');
  await expect(page.getByRole('button', { name: 'Tickets', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await field.press('Enter');
  await expect(page.getByRole('status')).toHaveText('0 results for “Cardiff plumbing”');
});

test('search opens exact records with truthful approval and restores controls, shown rows and scroll on return', async ({
  page,
}) => {
  const origin = 'https://search-fixture.test';
  const results = {
    users: [
      { id: 'user-1', name: 'Fixture user', email: 'fixture@example.test', role: 'customer' },
    ],
    suppliers: [{ id: 'trade-1', businessName: 'Fixture trade' }],
    packages: Array.from({ length: 12 }, (_, index) => ({
      id: 'service-' + index,
      title: 'Fixture service ' + index,
      ...(index === 0
        ? { approved: false, status: 'pending' }
        : index === 1
          ? { approved: true }
          : {}),
    })),
    tickets: [{ id: 'ticket-1', subject: 'Closed fixture ticket', status: 'closed' }],
    reports: [
      { id: 'report-1', type: 'review', reason: 'other', status: 'resolved' },
      { type: 'photo', reason: 'other' },
    ],
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    if (u.pathname === '/admin-search')
      return route.fulfill({ path: 'public/admin-search.html', contentType: 'text/html' });
    if (u.pathname === '/admin-packages')
      return route.fulfill({
        body: '<h1>Selected service destination</h1>',
        contentType: 'text/html',
      });
    if (
      u.pathname.endsWith('.css') ||
      ['/assets/js/admin-shared.js', '/assets/js/pages/admin-search-init.js'].includes(u.pathname)
    )
      return route.fulfill({ path: 'public' + u.pathname });
    if (u.pathname === '/api/admin/search') {
      const types = u.searchParams.get('types').split(',');
      const offset = Number(u.searchParams.get('offset')) || 0;
      const limit = Number(u.searchParams.get('limit')) || 10;
      return route.fulfill({
        json: {
          results: Object.fromEntries(
            types.map(type => [type, results[type].slice(offset, offset + limit)])
          ),
          totals: Object.fromEntries(types.map(type => [type, results[type].length])),
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-search');
  const field = page.getByRole('searchbox');
  await field.fill('fixture');
  await field.press('Enter');
  await expect(page.getByRole('link', { name: 'View user' })).toHaveAttribute(
    'href',
    '/admin-user-detail?id=user-1'
  );
  await expect(page.getByRole('link', { name: 'View trade' })).toHaveAttribute(
    'href',
    '/admin-supplier-detail?id=trade-1'
  );
  await expect(page.getByRole('link', { name: 'View ticket' })).toHaveAttribute(
    'href',
    '/admin-tickets?ticket=ticket-1'
  );
  await expect(page.getByRole('link', { name: 'View case' })).toHaveAttribute(
    'href',
    '/admin-moderation?tab=reports&report=report-1'
  );
  await expect(page.getByText('Record link unavailable')).toBeVisible();
  const rows = page.locator('.search-result-item').filter({ hasText: 'Fixture service' });
  await expect(rows.nth(0)).toContainText('Not approved · Status: pending');
  await expect(rows.nth(1)).toContainText('Approved');
  await expect(rows.nth(2)).toContainText('Approval unknown');
  await expect(rows.nth(2)).not.toContainText('active');
  await page.getByRole('button', { name: 'Users', exact: true }).click();
  await expect(page.getByRole('link', { name: 'View user' })).toHaveCount(0);
  await page.getByRole('button', { name: /Show 2 more/ }).click();
  await expect(rows).toHaveCount(12);
  const selected = rows.last().getByRole('link', { name: 'Open service' });
  await selected.scrollIntoViewIfNeeded();
  await selected.focus();
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await selected.press('Enter');
  await expect(page).toHaveURL(origin + '/admin-packages?id=service-11');
  await page.goBack();
  await expect(field).toHaveValue('fixture');
  await expect(page.getByRole('button', { name: 'Users', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  await expect(rows).toHaveCount(12);
  await expect
    .poll(() => page.evaluate(expected => Math.abs(window.scrollY - expected), scrollBefore))
    .toBeLessThan(100);
  // Reload uses the stored controls and re-reads the current source even without a cached DOM.
  await page.reload();
  await expect(rows).toHaveCount(12);
  await expect(field).toHaveValue('fixture');
  await expect
    .poll(() => page.evaluate(expected => Math.abs(window.scrollY - expected), scrollBefore))
    .toBeLessThan(100);
  expect(await page.evaluate(() => Object.keys(history.state.adminSearch).sort())).toEqual([
    'query',
    'scroll',
    'shown',
    'types',
  ]);
});
