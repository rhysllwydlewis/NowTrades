import { expect, test } from '@playwright/test';

test.use({ hasTouch: true });

for (const width of [320, 390]) {
  test(`mobile marketplace filters can be tapped, combined, and dismissed at ${width}px`, async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
    ]);
    await page.route(
      url => url.origin !== new URL(baseURL).origin,
      route => route.abort()
    );
    await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: null } }));
    const queries = [];
    await page.route('**/api/v1/marketplace/listings?*', route => {
      queries.push(new URL(route.request().url()).searchParams);
      return route.fulfill({ json: { listings: [] } });
    });
    await page.goto('/marketplace');
    const trigger = page.locator('#mobile-filter-toggle');
    await trigger.scrollIntoViewIfNeeded();
    // On the old fixed button the centre point activated the bottom navigation instead.
    const target = await trigger.evaluate(el => {
      const r = el.getBoundingClientRect();
      return {
        hit: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
        height: r.height,
        width: r.width,
        fits: r.left >= 0 && r.right <= innerWidth,
      };
    });
    expect(target.hit).toBe(true);
    expect(target.fits).toBe(true);
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.width).toBeGreaterThanOrEqual(44);
    const panel = page.getByRole('search', {
      name: 'Search and filter listings',
      includeHidden: true,
    });
    const category = page.getByLabel('Category', { exact: true });
    await expect(category).toBeHidden();
    await trigger.tap();
    await expect(category).toBeVisible();
    const search = panel.getByRole('textbox', { name: 'Search', exact: true });
    const searchButton = panel.getByRole('button', { name: 'Search', exact: true });
    for (const fontSize of ['', '200%']) {
      await page.evaluate(size => {
        document.documentElement.style.fontSize = size;
      }, fontSize);
      await expect
        .poll(async () =>
          search.evaluate((input, enlarged) => {
            const row = input.closest('.marketplace-search-row').getBoundingClientRect();
            const button = document
              .getElementById('marketplace-search-btn')
              .getBoundingClientRect();
            const field = input.getBoundingClientRect();
            return (
              field.width >= 120 &&
              field.height >= 44 &&
              button.height >= 44 &&
              field.left >= row.left - 1 &&
              field.right <= row.right + 1 &&
              button.left >= row.left - 1 &&
              button.right <= row.right + 1 &&
              button.right <= innerWidth + 1 &&
              (enlarged || Math.abs(field.top - button.top) <= 1)
            );
          }, Boolean(fontSize))
        )
        .toBe(true);
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
    await search.fill('cordless drill');
    await searchButton.tap();
    await expect.poll(() => queries.some(q => q.get('search') === 'cordless drill')).toBe(true);
    await expect(page).toHaveURL(/search=cordless\+drill/);
    await category.selectOption('tools');
    await page.getByLabel('Condition', { exact: true }).selectOption('good');
    await expect
      .poll(() =>
        queries.some(
          q =>
            q.get('category') === 'tools' &&
            q.get('condition') === 'good' &&
            q.get('search') === 'cordless drill'
        )
      )
      .toBe(true);
    await expect(page).toHaveURL(/category=tools/);
    const done = panel.getByRole('button', { name: 'Done', exact: true });
    await done.tap();
    await expect(category).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    await expect(category).toBeVisible();
    await expect(category).toHaveValue('tools');
    await panel.getByRole('textbox', { name: 'Search', exact: true }).press('Escape');
    await expect(category).toBeHidden();
    await expect(trigger).toBeFocused();
    // Desktop still exposes the same controls, including the current selection.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(trigger).toBeHidden();
    await expect(category).toBeVisible();
    await expect(category).toHaveValue('tools');
    await expect(page.getByLabel('Condition', { exact: true })).toHaveValue('good');
  });
}
