/* global document:readonly */
import { expect, test } from '@playwright/test';

const guestShortcuts = ['/#request-quotes', '/suppliers', '/categories'];
const routes = ['/', '/guides', '/pricing', '/forgot-password'];
const roles = {
  customer: ['/start', '/suppliers', '/guides', '/dashboard/customer'],
  supplier: [
    '/dashboard/supplier#sdh-enquiries',
    '/suppliers',
    '/categories',
    '/dashboard/supplier',
  ],
  admin: [...guestShortcuts, '/admin'],
};

async function prepare(context, baseURL) {
  const origin = new URL(baseURL).origin;
  await context.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
}

function bottomRail(page) {
  return page.getByRole('navigation', { name: 'Mobile bottom navigation' });
}

async function assertRail(page, expected) {
  const rail = bottomRail(page);
  const links = rail.locator('a:visible');
  await expect(rail).toBeVisible();
  await expect(links).toHaveCount(expected.length);
  expect(
    await links.evaluateAll(elements => elements.map(link => link.getAttribute('href')))
  ).toEqual(expected);
  expect(new Set(expected).size).toBe(expected.length);
  await expect(rail.getByRole('button', { name: 'Open menu' })).toHaveCount(1);
  expect(await rail.locator('a[aria-current]:visible').count()).toBeLessThanOrEqual(1);
}

test.describe('NowTrades mobile shortcut rail', () => {
  test.skip(process.env.E2E_MODE === 'full', 'Isolated public fixtures and mocked auth roles');
  test.use({ serviceWorkers: 'block' });

  test('guest shortcuts stay in the same order and issue real route and hash navigation', async ({
    page,
    context,
    baseURL,
  }) => {
    await prepare(context, baseURL);
    await page.setViewportSize({ width: 320, height: 720 });
    for (const route of routes) {
      await page.goto(route);
      await assertRail(page, guestShortcuts);
      expect(await bottomRail(page).locator('a[aria-current]:visible').count()).toBe(0);
    }

    const rail = bottomRail(page);
    await rail.getByRole('link', { name: 'Request quotes' }).click();
    await expect(page).toHaveURL(/\/#request-quotes$/);
    await expect(rail.getByRole('link', { name: 'Request quotes' })).toHaveAttribute(
      'aria-current',
      'location'
    );
    await page.goBack();
    await expect(page).toHaveURL(/\/forgot-password$/);
    expect(await rail.locator('a[aria-current]:visible').count()).toBe(0);
    await rail.getByRole('link', { name: 'Find trades' }).click();
    await expect(page).toHaveURL(/\/suppliers$/);
    await expect(rail.getByRole('link', { name: 'Find trades' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    const menu = rail.getByRole('button', { name: 'Open menu' });
    await menu.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#ef-mobile-menu')).toHaveClass(/open/);
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
  });

  for (const [role, hrefs] of Object.entries(roles)) {
    test(`${role} keeps one unclipped role-appropriate rail across shared pages`, async ({
      page,
      context,
      baseURL,
    }) => {
      await prepare(context, baseURL);
      await page.route('**/api/v1/auth/me', route =>
        route.fulfill({
          json: { user: { id: `qa-${role}`, role, name: 'Synthetic account' } },
        })
      );
      for (const [i, route] of routes.entries()) {
        const width = [320, 390, 767, 430][i];
        await page.setViewportSize({ width, height: 900 });
        await page.goto(route);
        await expect(
          bottomRail(page).getByRole('link', { name: 'Go to dashboard' })
        ).toHaveAttribute('href', hrefs[3]);
        await assertRail(page, hrefs);
        if (role === 'customer' && route === '/guides') {
          await expect(bottomRail(page).getByRole('link', { name: 'View guides' })).toHaveAttribute(
            'aria-current',
            'page'
          );
        }
        const bounds = await bottomRail(page)
          .locator('.ef-bottom-link:visible')
          .evaluateAll(elements =>
            elements.map(link => {
              const rect = link.getBoundingClientRect();
              const label = link.querySelector('.ef-bottom-label');
              return {
                inViewport:
                  rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1,
                minTarget: rect.width >= 44 && rect.height >= 44,
                labelFits: !label || label.scrollWidth <= label.clientWidth + 1,
              };
            })
          );
        expect(bounds, `${role} on ${route} at ${width}px`).toEqual(
          Array(5).fill({ inViewport: true, minTarget: true, labelFits: true })
        );
      }

      for (const width of [768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(bottomRail(page)).toBeHidden();
      }
    });
  }

  test('three useful guest destinations remain in original HTML when scripts are disabled', async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      javaScriptEnabled: false,
      viewport: { width: 375, height: 720 },
    });
    try {
      await prepare(context, baseURL);
      const page = await context.newPage();
      for (const route of routes) {
        await page.goto(route);
        await assertRail(page, guestShortcuts);
      }
    } finally {
      await context.close();
    }
  });
});
