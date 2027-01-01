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
