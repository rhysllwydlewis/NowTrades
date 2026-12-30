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
    await category.selectOption('tools');
    await page.getByLabel('Condition', { exact: true }).selectOption('good');
    await expect
      .poll(() => queries.some(q => q.get('category') === 'tools' && q.get('condition') === 'good'))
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
