const { expect, test } = require('@playwright/test');

for (const [width, density, selected] of [
  [390, 1, [320, 320, 180, 180, 768]],
  [390, 2, [640, 640, 360, 360, 1280]],
  [1440, 1, [320, 320, 180, 180, 1280]],
  [1440, 2, [640, 640, 360, 360, 1920]],
]) {
  test(`homepage uses the right artwork at ${width}px and ${density}x`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      deviceScaleFactor: density,
      baseURL,
    });
    try {
      const page = await context.newPage();
      const stems = ['roofing', 'landscaping', 'homeowner', 'tradesperson', 'recruitment-van'];
      const categories = [
        'tiling',
        'decorating',
        'heating-gas',
        'handyman',
        'electrical',
        'carpentry',
      ];
      const artwork = [...stems, ...categories];
      const widths = [...selected, ...categories.map(() => (density === 1 ? 320 : 640))];
      const names = new Set();
      page.on('response', response => {
        if (response.ok()) {
          names.add(new URL(response.url()).pathname.split('/').at(-1));
        }
      });
      await page.goto('/', { waitUntil: 'load' });
      await expect
        .poll(() => artwork.every((stem, i) => names.has(`${stem}-home-${widths[i]}.webp`)))
        .toBe(true);
      for (const stem of artwork) {
        expect(names.has(`${stem}.webp`)).toBe(false);
      }
    } finally {
      await context.close();
    }
  });
}

for (const width of [390, 1440]) {
  test(`trade homepage choices and featured-photo fallbacks at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/api/v2/search/suppliers?limit=20&sortBy=rating', route =>
      route.fulfill({
        json: {
          data: {
            results: [
              {
                id: 'fixture-photo',
                name: 'Fixture Plumbing',
                category: 'Plumbing',
                approved: true,
                publicProfilePath: '/supplier/fixture-photo--0123456789abcdef',
                profilePhotoUrl: '/api/photos/fixture-photo',
              },
            ],
          },
        },
      })
    );
    await page.route('**/api/photos/fixture-photo?w=160', route =>
      route.fulfill({ status: 404, body: 'Photo unavailable' })
    );
    const loaded = page.waitForResponse(response =>
      response.url().includes('/api/photos/fixture-photo?w=160')
    );
    await page.goto('/');
    const reject = page.locator('#cookie-consent-reject');
    if (await reject.isVisible()) {
      await reject.click();
    }
    await page.locator('#featured-trades').scrollIntoViewIfNeeded();
    expect((await loaded).status()).toBe(404);
    const avatar = page.getByRole('link', { name: 'View Fixture Plumbing profile' });
    await expect(avatar).toHaveText('FP');
    await expect(avatar.locator('img')).toHaveCount(0);
    await page.getByRole('link', { name: 'How trade listings work' }).click();
    await expect(page).toHaveURL(/\/for-suppliers$/);
    await page.goto('/');
    await page.getByRole('link', { name: 'Project Guides', exact: true }).click();
    await expect(page).toHaveURL(/\/guides$/);
    await page.goto('/');
    await page.locator('.nt-quick-search').getByRole('link', { name: 'Plumbers' }).click();
    await expect(page).toHaveURL(/\/suppliers\?category=Plumbing$/);
  });
}

test('the configured sign-up banner can be dismissed and opens account creation', async ({
  page,
}) => {
  await page.route('**/api/v1/public/signup-popup', route =>
    route.fulfill({ json: { mode: 'banner', delaySeconds: 0 } })
  );
  await page.goto('/');
  const consent = page.locator('#cookie-consent-reject');
  await consent.click();
  const banner = page.locator('.signup-banner');
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Dismiss' }).click();
  await expect(banner).toHaveCount(0);
  await page.reload();
  await expect(banner).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem('ef_signup_popup_dismissed'));
  await page.reload();
  await banner.getByRole('button', { name: 'Log in / create account' }).click();
  await expect(page).toHaveURL(/\/auth\?tab=create$/);
});

test('optional home controls leave area links and essential search guidance visible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const heroes = page.locator('.nt-hero');
  const quick = heroes.locator('.nt-quick-search');
  const trust = heroes.locator('.nt-trust');
  const note = heroes.locator('#nt-search-note');
  const area = page.locator('#trade-locations').getByRole('link', { name: 'Cardiff', exact: true });
  await expect(quick).toBeVisible();
  await expect(trust).toBeVisible();

  // Simulate the body classes emitted by the server for each independent setting.
  await page.evaluate(() => document.body.classList.remove('ef-home-quicklinks'));
  await expect(quick).toBeHidden();
  await expect(trust).toBeVisible();
  await expect(area).toBeVisible();
  await expect(note).toBeVisible();
  await expect(area).toHaveAttribute('href', '/suppliers?location=Cardiff');

  await page.evaluate(() => {
    document.body.classList.add('ef-home-quicklinks');
    document.body.classList.remove('ef-home-guidance');
  });
  await expect(quick).toBeVisible();
  await expect(trust).toBeHidden();
  await expect(area).toBeVisible();
  await expect(note).toBeVisible();
});

for (const width of [320, 390, 1440]) {
  test(`service glyphs sit in the middle of their badges at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const badges = page.locator('.nt-categories .nt-category-icon');
    await expect(badges).toHaveCount(9);
    for (const offset of await badges.evaluateAll(elements =>
      elements.map(badge => {
        const icon = badge.querySelector('img, svg').getBoundingClientRect();
        const frame = badge.getBoundingClientRect();
        return {
          x: Math.abs(icon.left + icon.width / 2 - frame.left - frame.width / 2),
          y: Math.abs(icon.top + icon.height / 2 - frame.top - frame.height / 2),
        };
      })
    )) {
      expect(offset.x).toBeLessThan(1);
      expect(offset.y).toBeLessThan(1);
    }
  });
}
