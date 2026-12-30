import { test, expect } from '@playwright/test';

const listing = {
  id: 'fixture-drill',
  title: 'Cordless drill',
  condition: 'good',
  category: 'tools',
  createdAt: '2026-01-01T00:00:00Z',
  price: null,
};

async function rejectCookies(page, baseURL) {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
}

async function revealFilters(page) {
  const collapsed = page.locator('#marketplace-filter-panel:not([open]) > summary');
  if (await collapsed.isVisible()) {
    await collapsed.click();
  }
}

test('marketplace listing opens and restores focus with the keyboard', async ({
  page,
  baseURL,
}) => {
  await rejectCookies(page, baseURL);
  await page.route('**/api/v1/marketplace/listings?*', route =>
    route.fulfill({ json: { listings: [listing] } })
  );
  await page.goto('/marketplace');
  const opener = page.getByRole('button', { name: listing.title, exact: true });
  await expect(opener).toBeVisible();
  await expect(page.locator('.marketplace-item-price')).toHaveText('Price on request');
  await expect(page.locator('.marketplace-tag').first()).toHaveCSS('color', 'rgb(16, 40, 58)');
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: listing.title });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test('marketplace rapid filter changes ignore a slow previous response', async ({
  page,
  baseURL,
}) => {
  await rejectCookies(page, baseURL);
  let releaseOlder;
  const olderGate = new Promise(resolve => {
    releaseOlder = resolve;
  });
  await page.route('**/api/v1/marketplace/listings?*', async route => {
    const search = new URL(route.request().url()).searchParams.get('search');
    if (search === 'drill') {
      await olderGate;
    }
    return route.fulfill({ json: { listings: search === 'tiles' ? [] : [listing] } });
  });
  await page.goto('/marketplace');
  const result = page.locator('#marketplace-results');
  await expect(result).toContainText(listing.title);

  await revealFilters(page);
  const input = page.getByRole('textbox', { name: 'Search', exact: true });
  try {
    const olderRequest = page.waitForRequest(
      url => new URL(url.url()).searchParams.get('search') === 'drill'
    );
    await input.fill('drill');
    await olderRequest;
    await input.fill('tiles');
    await expect(result).toContainText('No matching listings');
    await expect(result).toContainText('Try another search or adjust your filters.');
    const olderResponse = page.waitForResponse(
      response => new URL(response.url()).searchParams.get('search') === 'drill'
    );
    releaseOlder();
    await (await olderResponse).finished();
    await expect(result).toContainText('No matching listings');
    await expect(result).not.toContainText(listing.title);
  } finally {
    releaseOlder();
  }
});

for (const signedIn of [false, true]) {
  test(`grid/list controls fit and announce the next view (${signedIn ? 'signed in' : 'signed out'})`, async ({
    page,
    baseURL,
  }) => {
    await rejectCookies(page, baseURL);
    const origin = new URL(baseURL).origin;
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    );
    await page.route('**/api/v1/auth/me', route =>
      route.fulfill({
        json: {
          user: signedIn ? { id: 'fixture-trade', name: 'Fixture trade', role: 'supplier' } : null,
        },
      })
    );
    await page.route('**/api/v1/marketplace/saved', route =>
      route.fulfill({ json: { savedItems: [] } })
    );
    await page.route('**/api/v1/marketplace/listings?*', route =>
      route.fulfill({ json: { listings: [listing] } })
    );
    await page.goto('/marketplace');
    const results = page.locator('#marketplace-results');
    await expect(results).toContainText(listing.title);
    const create = page.locator('#marketplace-list-btn');
    if (signedIn) {
      await expect(create).toBeVisible();
    } else {
      await expect(create).toBeHidden();
    }
    const main = page.getByRole('main');
    await expect(main).toHaveCount(1);
    const register = main.getByRole('link', { name: 'Create an account', exact: true });
    if (signedIn) {
      await expect(register).toBeHidden();
    } else {
      await expect(register).toHaveAttribute('href', '/auth?tab=create');
    }
    await expect(page.locator('#hero-create-listing-btn')).toHaveAttribute(
      'href',
      signedIn
        ? '/supplier/marketplace-new-listing'
        : '/auth?redirect=%2Fsupplier%2Fmarketplace-new-listing&intent=listing'
    );
    await expect(main.getByRole('link', { name: 'find a trade' })).toHaveAttribute(
      'href',
      '/suppliers'
    );
    const control = page.locator('#marketplace-view-toggle');
    const assertFits = async width => {
      const metrics = await control.evaluate(element => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const range = document.createRange();
        range.selectNodeContents(element);
        const text = range.getBoundingClientRect();
        return {
          width: box.width,
          height: box.height,
          leftSpace: text.left - box.left,
          rightSpace: box.right - text.right,
          minPadding: Math.min(parseFloat(style.paddingLeft), parseFloat(style.paddingRight)),
          horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
          insideViewport: box.left >= 0 && box.right <= window.innerWidth,
        };
      });
      expect(metrics.width, `${width}px target width`).toBeGreaterThanOrEqual(44);
      expect(metrics.height, `${width}px target height`).toBeGreaterThanOrEqual(44);
      expect(metrics.leftSpace).toBeGreaterThanOrEqual(metrics.minPadding - 1);
      expect(metrics.rightSpace).toBeGreaterThanOrEqual(metrics.minPadding - 1);
      expect(metrics.horizontalOverflow).toBeLessThanOrEqual(1);
      expect(metrics.insideViewport).toBe(true);
    };
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(
        page.getByRole('button', { name: 'Grid view; switch to list view' })
      ).toBeVisible();
      await expect(results).toHaveClass('marketplace-grid');
      await assertFits(width);
      await control.focus();
      await page.keyboard.press('Enter');
      await expect(
        page.getByRole('button', { name: 'List view; switch to grid view' })
      ).toBeFocused();
      await expect(results).toHaveClass('marketplace-list');
      await assertFits(width);
      await page.keyboard.press('Space');
      await expect(
        page.getByRole('button', { name: 'Grid view; switch to list view' })
      ).toBeFocused();
      await expect(results).toHaveClass('marketplace-grid');
    }
  });
}

test('marketplace requests retain the selected trade filters and each price band', async ({
  page,
  baseURL,
}) => {
  await rejectCookies(page, baseURL);
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  await page.route('**/api/v1/auth/me', route =>
    route.fulfill({ json: { id: 'fixture-trade', name: 'Fixture trade', role: 'supplier' } })
  );
  await page.route('**/api/v1/marketplace/saved', route =>
    route.fulfill({ json: { savedItems: [] } })
  );
  await page.route('**/api/v1/marketplace/listings?*', route =>
    route.fulfill({ json: { listings: [listing] } })
  );
  await page.addInitScript(() => {
    localStorage.setItem(
      'marketplaceLocation',
      JSON.stringify({
        postcode: 'CF10 1AA',
        lat: 51.48,
        lng: -3.18,
        radius: 10,
      })
    );
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const initialRequest = page.waitForRequest('**/api/v1/marketplace/listings?*');
  await page.goto(
    '/marketplace?category=tools&condition=good&search=drill&sort=price-low&minPrice=0&maxPrice=50'
  );
  const baseParams = {
    category: 'tools',
    condition: 'good',
    search: 'drill',
    sort: 'price-low',
    lat: '51.48',
    lng: '-3.18',
    radius: '10',
  };
  const paramsOf = req => Object.fromEntries(new URL(req.url()).searchParams);
  expect(paramsOf(await initialRequest)).toEqual({ ...baseParams, minPrice: '0', maxPrice: '50' });
  await expect(page.locator('#marketplace-list-btn')).toBeVisible();
  const price = page.locator('#marketplace-filter-price');
  for (const [choice, bounds] of [
    ['50-100', { minPrice: '50', maxPrice: '100' }],
    ['100-250', { minPrice: '100', maxPrice: '250' }],
    ['250-500', { minPrice: '250', maxPrice: '500' }],
    ['500-plus', { minPrice: '500' }],
    ['', {}],
  ]) {
    const next = page.waitForRequest('**/api/v1/marketplace/listings?*');
    await price.selectOption(choice);
    expect(paramsOf(await next)).toEqual({ ...baseParams, ...bounds });
  }
});

for (const storedLocation of ['{', 'null']) {
  test(`unreadable saved location does not hide listings or block location changes (${storedLocation})`, async ({
    page,
    baseURL,
  }) => {
    await rejectCookies(page, baseURL);
    const origin = new URL(baseURL).origin;
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    );
    await page.addInitScript(
      value => localStorage.setItem('marketplaceLocation', value),
      storedLocation
    );
    await page.route('**/api/v1/marketplace/listings?*', route => {
      const filters = new URL(route.request().url()).searchParams;
      expect(filters.get('category')).toBe('tools');
      for (const key of ['lat', 'lng', 'radius']) {
        expect(filters.has(key)).toBe(false);
      }
      return route.fulfill({ json: { listings: [listing] } });
    });
    await page.goto('/marketplace?category=tools');
    await expect(page.locator('#marketplace-results')).toContainText(listing.title);
    await revealFilters(page);
    await page.locator('#btn-change-location').click();
    await expect(page.locator('#location-postcode')).toBeVisible();
    await expect(page.locator('#location-postcode')).toHaveValue('');
  });
}
