import { expect, test } from '@playwright/test';

async function followSection(nav, href) {
  const link = nav.locator(`a[href="${href}"]`);
  if (!(await link.isVisible())) {
    await nav.locator('.ef-nav-more summary').click();
  }
  await link.click();
}

test('header distinguishes the home route, current sections and current pages', async ({
  page,
  context,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route(
    url => url.origin !== new URL(baseURL).origin,
    route => route.abort()
  );
  const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  const current = nav.locator('a[aria-current]');
  const drawerCurrent = page.locator('.ef-mobile-nav a[aria-current]');
  const trades = nav.locator('a[href="/suppliers"]');

  await page.goto('/');
  await expect(nav).toBeVisible();
  await expect(trades).toBeVisible();
  await expect(current).toHaveCount(0);
  await expect(drawerCurrent).toHaveCount(0);
  await expect(page.locator('#nt-search button[type="submit"]')).toHaveCSS(
    'background-color',
    'rgb(255, 176, 32)'
  );

  // Follow actual section links so hashchange, not a fresh page boot, sets the current state.
  await followSection(nav, '/#request-quotes');
  await expect(page).toHaveURL(/\/#request-quotes$/);
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute('href', '/#request-quotes');
  await expect(current).toHaveAttribute('aria-current', 'location');
  await expect(drawerCurrent).toHaveCount(1);
  await expect(drawerCurrent).toHaveAttribute('href', '/#request-quotes');
  await expect(drawerCurrent).toHaveAttribute('aria-current', 'location');

  await followSection(nav, '/#launch-section');
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute('href', '/#launch-section');
  await expect(drawerCurrent).toHaveCount(1);
  await expect(drawerCurrent).toHaveAttribute('href', '/#launch-section');

  await page.keyboard.press('Tab');
  await trades.focus();
  await expect(trades).toBeFocused();
  await expect
    .poll(() => trades.evaluate(link => getComputedStyle(link).outlineStyle))
    .not.toBe('none');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/suppliers$/);
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute('href', '/suppliers');
  await expect(current).toHaveAttribute('aria-current', 'page');

  // Back may restore the earlier document from BFCache rather than rerunning its boot script.
  await page.goBack();
  await expect(page).toHaveURL(/\/#launch-section$/);
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute('href', '/#launch-section');
  await expect(drawerCurrent).toHaveAttribute('href', '/#launch-section');
  await page.goBack();
  await expect(current).toHaveAttribute('href', '/#request-quotes');
  await page.goBack();
  await expect(current).toHaveCount(0);
  await expect(drawerCurrent).toHaveCount(0);
  await page.goForward();
  await expect(current).toHaveAttribute('href', '/#request-quotes');
  await page.goForward();
  await expect(current).toHaveAttribute('href', '/#launch-section');
  await page.goForward();
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute('href', '/suppliers');
});
