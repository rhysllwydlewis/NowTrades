import { test, expect } from '@playwright/test';

for (const shell of ['category', 'discussion', 'member']) {
  for (const extension of ['', '.html']) {
    test(`bare community ${shell}${extension} links to the real community landing`, async ({
      page,
      request,
    }) => {
      const path = `/community-${shell}${extension}`;
      const redirect = await request.get(path, { maxRedirects: 0 });
      expect(redirect.status()).toBe(301);
      expect(redirect.headers().location).toBe('/community');
      await page.goto(path);
      await expect(page).toHaveURL(/\/community$/);
      await expect(
        page.getByRole('heading', { name: 'NowTrades Community', exact: true })
      ).toBeVisible();
    });
  }
}

// These journeys include the real shared shell; compare the control states after it is ready.
const compareExpect = expect.configure({ timeout: 20000 });

test('trade comparison uses public search results and keeps actions on screen at all widths', async ({
  page,
}) => {
  test.setTimeout(120000);
  const trades = [
    {
      id: 'north',
      name: "O'Brien & Sons",
      category: 'Plumbing',
      location: 'Cardiff',
      reviewCount: 4,
      calculatedRating: 4.75,
      startingPrice: 50,
      publicProfilePath: '/supplier/north--0123456789abcdef',
    },
    {
      id: 'west',
      name: 'West Joinery',
      category: 'Carpentry',
      location: 'Newport',
      reviewCount: 0,
    },
    { id: 'east', name: 'East Roofing', category: 'Roofing', location: 'Barry', reviewCount: 3 },
  ];
  await page.context().addCookies([
    {
      name: 'eventflow_cookie_consent',
      value: encodeURIComponent(
        JSON.stringify({
          v: 2,
          essential: true,
          functional: true,
          analytics: false,
          marketing: false,
        })
      ),
      url: new URL('/', test.info().project.use.baseURL).href,
    },
  ]);
  let fail = true;
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/search/suppliers') {
      expect(url.searchParams.get('perPage')).toBe('10');
      if (url.searchParams.get('q') === 'repair' && fail) {
        fail = false;
        return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      }
      return route.fulfill({
        json: {
          success: true,
          results: url.searchParams.get('q') === 'none' ? [] : trades,
          total: 3,
          page: 1,
          perPage: 10,
          totalPages: 1,
        },
      });
    }
    if (url.pathname === '/api/suppliers/north')
      return route.fulfill({ json: { messagingRecipientId: 'synthetic-worker' } });
    if (url.pathname === '/api/suppliers/west') return route.fulfill({ json: {} });
    if (url.pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: null } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.setViewportSize({ width: 320, height: 720 });
  const redirect = await page.request.get('/compare.html?from=directory', { maxRedirects: 0 });
  expect(redirect.status()).toBe(301);
  expect(redirect.headers().location).toBe('/compare?from=directory');
  await page.goto('/suppliers');
  // Seed exactly once; a stale session marker can be cleared on anonymous auth refresh.
  await page.evaluate(() => localStorage.setItem('supplier-comparison', 'bad old value'));
  await page.getByRole('link', { name: 'Compare trades', exact: true }).click();
  await compareExpect(page).toHaveURL(/\/compare$/);
  await page.waitForLoadState('domcontentloaded');
  await compareExpect
    .poll(() => page.evaluate(() => window.CookieConsent?.getConsent().functional))
    .toBe(true);
  const add = page.getByRole('button', { name: 'Add a trade', exact: true });
  await compareExpect(add).toHaveCount(1);
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add a trade' }),
    input = dialog.getByLabel('Search by name or trade');
  await compareExpect(input).toBeFocused();
  await input.fill('none');
  await compareExpect(dialog.getByText('No matching trades.')).toBeVisible();
  await input.fill('repair');
  await compareExpect(dialog.getByText('Search unavailable.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await dialog.getByRole('button', { name: /O'Brien/ }).click();
  for (const trade of trades.slice(1)) {
    await add.click();
    await input.fill('repair');
    await compareExpect(dialog.getByRole('button', { name: /O'Brien.*selected/ })).toBeDisabled();
    await dialog.getByRole('button', { name: new RegExp(trade.name) }).click();
  }
  await compareExpect(add).toBeDisabled();
  await compareExpect(page.getByRole('cell', { name: '£50' })).toBeVisible();
  await compareExpect(page.getByRole('cell', { name: '4.8/5 · 4 reviews' })).toBeVisible();
  await compareExpect(page.getByRole('cell', { name: 'No reviews' })).toBeVisible();
  await compareExpect(page.locator('#supplier-comparison')).not.toContainText(
    /Guest Capacity|Unlimited|Limited|amenities/i
  );
  await compareExpect(
    page.getByRole('link', { name: "View profile for O'Brien & Sons" })
  ).toHaveAttribute('href', trades[0].publicProfilePath);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
    const region = page.getByRole('region', { name: 'Trade comparison' });
    expect((await region.boundingBox()).width).toBeLessThanOrEqual(width);
  }
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('supplier-comparison') || '[]').length
    )
  ).toBe(3);
  await page.reload();
  await compareExpect(add).toBeDisabled();
  await page.getByRole('button', { name: 'Message West Joinery' }).click();
  await compareExpect(page.getByText('Messaging is unavailable for West Joinery.')).toBeVisible();
  await compareExpect(page).toHaveURL(/\/compare$/);
  await page.getByRole('button', { name: 'Remove West Joinery' }).click();
  await compareExpect(add).toBeFocused();
  await compareExpect(page.getByRole('columnheader', { name: 'East Roofing' })).toBeVisible();
  await compareExpect(page.getByRole('columnheader', { name: 'West Joinery' })).toHaveCount(0);
  await add.click();
  await page.keyboard.press('Escape');
  await compareExpect(dialog).toHaveCount(0);
  await compareExpect(add).toBeFocused();
  await page.route('**/messenger/?**', route =>
    route.fulfill({ contentType: 'text/html', body: '<title>Synthetic inbox</title>' })
  );
  await page.getByRole('button', { name: "Message O'Brien & Sons" }).click();
  await compareExpect(page).toHaveURL(/\/messenger\/\?/);
  const url = new URL(page.url());
  expect(url.searchParams.get('recipientId')).toBe('synthetic-worker');
  expect(url.searchParams.get('contextType')).toBe('supplier_profile');
  expect(url.searchParams.get('contextId')).toBe('north');
});

test('declining device storage keeps comparison in memory and stale searches cannot replace newer results', async ({
  page,
}) => {
  await page.addInitScript(() => {
    document.cookie = 'eventflow_cookie_consent=rejected; path=/';
    localStorage.setItem('supplier-comparison', '[{"id":"old","name":"Previous selection"}]');
  });
  let release, started;
  const waitForOld = new Promise(resolve => {
    started = resolve;
  });
  const slowResponse = new Promise(resolve => {
    release = resolve;
  });
  const stale = { id: 'old', name: 'Previous search' },
    fresh = { id: 'new', name: 'New search' };
  await page.route('**/api/search/suppliers?**', async route => {
    const old = new URL(route.request().url()).searchParams.get('q') === 'older';
    if (old) {
      started();
      await slowResponse;
    }
    return route.fulfill({ json: { success: true, results: [old ? stale : fresh] } });
  });
  await page.goto('/compare');
  const add = page.getByRole('button', { name: 'Add a trade', exact: true });
  await compareExpect(page.getByText('0 of 3 selected')).toBeVisible();
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add a trade' }),
    input = dialog.getByLabel('Search by name or trade');
  await input.fill('older');
  await waitForOld;
  await input.fill('newer');
  await compareExpect(
    dialog.getByRole('button', { name: 'New search', exact: true })
  ).toBeVisible();
  const arrived = page.waitForResponse(res => res.url().includes('q=older'));
  release();
  await arrived;
  await dialog.getByRole('button', { name: 'New search', exact: true }).click();
  await compareExpect(page.getByRole('columnheader', { name: 'New search' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('supplier-comparison'))).toBeNull();
  await page.reload();
  await compareExpect(page.getByText('0 of 3 selected')).toBeVisible();
});
