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
