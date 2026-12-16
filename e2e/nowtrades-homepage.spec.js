import { test, expect } from '@playwright/test';

const trade = {
  id: 'trade-test',
  approved: true,
  ownerUserId: 'user-trade-test',
  name: 'Test Plumbing',
  category: 'Plumbing',
  location: 'Cardiff',
  publicProfilePath: '/supplier/test-plumbing--0123456789abcdef',
  reviewCount: 0,
};
const result = (results = []) => ({
  success: true,
  data: { results, pagination: { total: results.length, page: 1, totalPages: 1 } },
});
async function dismissConsent(page) {
  await page.waitForFunction(() => typeof window.CookieConsent?.hasConsent === 'function');
  if (!(await page.evaluate(() => window.CookieConsent.hasConsent()))) {
    const reject = page.locator('#cookie-consent-reject');
    await reject.waitFor({ state: 'visible' });
    await reject.click();
    await page.waitForFunction(() => window.CookieConsent.hasConsent());
    await expect(page.locator('#cookie-consent-banner')).toHaveCount(0);
  }
}
async function openHome(page, results = []) {
  await page.route('**/api/v2/search/suppliers?**', r => r.fulfill({ json: result(results) }));
  await page.goto('/');
  await expect(page.locator('#nt-featured')).not.toContainText('Loading tradespeople');
  await dismissConsent(page);
}
test('homepage routes and category filters', async ({ page }) => {
  await openHome(page);
  await expect(page.getByRole('heading', { name: 'Find local tradespeople, fast.' })).toBeVisible();
  await expect(page.locator('#nt-featured')).toContainText('No trade profiles');
  await expect(page.locator('[data-trade-category]')).toHaveCount(12);
  await page.locator('#nt-category').selectOption('Heating & Gas');
  await page.locator('#nt-location').fill('Cardiff');
  await page.locator('#nt-search button').click();
  await expect(page).toHaveURL(/\/suppliers\?category=Heating\+%26\+Gas&location=Cardiff/);
});
test('full postcode uses distance search', async ({ page }) => {
  await openHome(page);
  await page.locator('#nt-location').fill('CF10 1AA');
  await page.locator('#nt-search button').click();
  await expect(page).toHaveURL(/postcode=CF10\+1AA&maxDistance=25&sort=distance/);
});
test('featured card opens quote modal and submits the correct recipient', async ({
  page,
  context,
}) => {
  await openHome(page, [trade]);
  await expect(page.locator('#nt-featured a', { hasText: 'View profile' })).toHaveAttribute(
    'href',
    trade.publicProfilePath
  );
  await context.addCookies([
    { name: 'csrf', value: 'nowtrades-e2e-test', url: new URL(page.url()).origin },
  ]);
  let payload;
  await page.route('**/api/v1/quote-requests', async r => {
    payload = r.request().postDataJSON();
    await r.fulfill({
      json: { success: true, data: { quoteRequestId: 'qr_test', suppliersCount: 1 } },
    });
  });
  await page.locator('#nt-featured').getByRole('button', { name: 'Request a quote' }).click();
  await expect(page.locator('#quote-request-modal')).toHaveClass(/open/);
  await expect(page.locator('#quote-suppliers-list')).toContainText('Test Plumbing');
  await page.locator('#quote-name').fill('Test Customer');
  await page.locator('#quote-email').fill('customer@example.com');
  await page.locator('#quote-event-type').selectOption('Repair');
  await page.locator('#quote-location').fill('Cardiff');
  await page.locator('#quote-budget').selectOption('Flexible');
  await page.locator('#quote-notes').fill('Repair a leaking kitchen tap');
  await page.locator('#quote-submit-btn').click();
  await expect(page.locator('.quote-success')).toBeVisible();
  expect(payload.suppliers).toEqual([
    { supplierId: trade.id, supplierName: trade.name, category: trade.category },
  ]);
  expect(payload.notes).toBe('Repair a leaking kitchen tap');
  await page.locator('#quote-success-close').click();
  await page.locator('#nt-featured').getByRole('button', { name: 'Request a quote' }).click();
  await expect(page.locator('#quote-request-form')).toBeVisible();
});
test('error state recovers without fake listings', async ({ page }) => {
  let fail = true;
  await page.route('**/api/v2/search/suppliers?**', r =>
    fail ? r.fulfill({ status: 503, body: 'unavailable' }) : r.fulfill({ json: result() })
  );
  await page.goto('/');
  await dismissConsent(page);
  await expect(page.locator('#nt-featured')).toContainText('couldn’t load');
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('#nt-featured')).toContainText('No trade profiles');
});
test('mobile navigation and disclosure controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHome(page);
  await page.locator('#ef-mobile-toggle').click();
  await expect(page.locator('#ef-mobile-menu')).toHaveClass(/open/);
  await expect(
    page.locator('#ef-mobile-menu').getByText('Find Trades', { exact: true })
  ).toHaveAttribute('href', '/suppliers');
  await page.keyboard.press('Escape');
  await expect(page.locator('#ef-mobile-menu')).not.toHaveClass(/open/);
  await page.locator('a[href="#listing-standards"]').click();
  await expect(page.locator('#listing-standards')).toHaveAttribute('open', '');
});
test('an unresolved postcode does not show unrelated nationwide results', async ({ page }) => {
  await page.route('**/api/v2/search/suppliers?**', r =>
    r.fulfill({ status: 422, json: { success: false, code: 'POSTCODE_UNRESOLVED' } })
  );
  await page.goto('/suppliers?postcode=ZZ99+9ZZ&maxDistance=25&sort=distance');
  await expect(page.getByRole('heading', { name: 'Postcode not found' })).toBeVisible();
  await expect(page.locator('.sp-card')).toHaveCount(0);
});
test('every trade card is a complete clickable surface with the correct filter', async ({
  page,
}) => {
  await openHome(page);
  const names = await page
    .locator('[data-trade-category]')
    .evaluateAll(els => els.map(el => el.dataset.tradeCategory));
  for (const name of names) {
    const card = page.locator('[data-trade-category]').filter({ hasText: name }).first();
    const href = await card.getAttribute('href');
    expect(new URL(href, page.url()).searchParams.get('category')).toBe(name);
    await card.click({ trial: true });
  }
  await page.locator('[data-trade-category="Electrical"]').click();
  await expect.poll(() => new URL(page.url()).searchParams.get('category')).toBe('Electrical');
});
test('cookie preferences open and close', async ({ page }) => {
  await openHome(page);
  await page.locator('footer [data-cookie-prefs]').click();
  await expect(page.locator('#cookie-prefs-dialog')).toBeVisible();
  await page.locator('.cookie-prefs-close').click();
  await expect(page.locator('#cookie-prefs-dialog')).toHaveCount(0);
});
const widths = [
  320, 360, 375, 390, 414, 480, 640, 768, 820, 900, 1024, 1100, 1150, 1280, 1440, 1920, 2560,
];
test('responsive layout and actionable homepage surfaces at 17 widths', async ({
  page,
}, testInfo) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 320, height: 568 });
  await openHome(page, [trade]);
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : width < 900 ? 844 : 1000 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const layout = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      hero: document.querySelector('.nt-hero').getBoundingClientRect().width,
      search: document.querySelector('.nt-search').getBoundingClientRect().width,
    }));
    expect(layout.document, 'document horizontal overflow at ' + width).toBeLessThanOrEqual(
      layout.viewport + 2
    );
    expect(layout.body, 'body horizontal overflow at ' + width).toBeLessThanOrEqual(
      layout.viewport + 2
    );
    expect(layout.search, 'search overflow at ' + width).toBeLessThanOrEqual(layout.viewport);
    await expect(page.locator('#nt-search button')).toBeVisible();
    await expect(page.locator('.nt-hero-art img')).toBeVisible();
    expect(
      await page.locator('.nt-hero-art img').evaluate(img => img.complete && img.naturalWidth > 0)
    ).toBeTruthy();
    for (const selector of [
      '#nt-search button',
      '[data-trade-category="Plumbing"]',
      '[data-trade-category="Windows & Doors"]',
      '#nt-featured .nt-button',
      'footer [data-cookie-prefs]',
    ]) {
      const target = page.locator(selector).first();
      await target.evaluate(el =>
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      );
      await target.click({ trial: true, timeout: 5000 }).catch(error => {
        throw new Error(
          'Control ' + selector + ' not actionable at ' + width + 'px: ' + error.message
        );
      });
    }
    if ([320, 390, 768, 1024, 1440, 1920].includes(width)) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: testInfo.outputPath('nowtrades-' + width + '.png'),
        fullPage: true,
        animations: 'disabled',
      });
    }
  }
});
test('header and footer links match the defined destinations', async ({ page }) => {
  await openHome(page);
  const hrefs = await page
    .locator('header a[href], footer a[href],main a[href]')
    .evaluateAll(els => els.map(el => el.getAttribute('href')));
  for (const url of [
    '/',
    '/suppliers',
    '/#request-quotes',
    '/#launch-section',
    '/for-suppliers',
    '/auth',
    '/auth?tab=create',
    '/categories',
    '/locations',
    '/pricing',
    '/faq',
    '/contact',
    '/terms',
    '/privacy',
    '/legal',
    '/dashboard/customer',
    '/dashboard/supplier',
    '/auth?tab=create&role=supplier',
  ]) {
    expect(hrefs, url).toContain(url);
  }
  for (const href of hrefs) {
    if (href === '#') continue;
    const url = new URL(href, page.url());
    expect(url.origin).toBe(new URL(page.url()).origin);
    if (url.pathname === '/' && url.hash) await expect(page.locator(url.hash)).toHaveCount(1);
  }
});

test('popular searches preserve the entered location and normalise compact postcodes', async ({
  page,
}) => {
  await openHome(page);
  await page.locator('#nt-location').fill('cf101aa');
  const quick = page.locator('[data-quick-trade="Plumbing"]');
  await expect(quick).toHaveAttribute(
    'href',
    '/suppliers?category=Plumbing&postcode=CF10+1AA&maxDistance=25&sort=distance'
  );
  await quick.click();
  await expect(page).toHaveURL(/category=Plumbing&postcode=CF10\+1AA&maxDistance=25&sort=distance/);
});
test('quote pending prevents duplicate submits or closing, and errors are plain text', async ({
  page,
  context,
}) => {
  await openHome(page, [trade]);
  await context.addCookies([
    { name: 'csrf', value: 'nowtrades-e2e-test', url: new URL(page.url()).origin },
  ]);
  let calls = 0,
    release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/quote-requests', async route => {
    calls++;
    await gate;
    await route.fulfill({ status: 400, json: { success: false, error: '<b>Invalid request</b>' } });
  });
  await page.locator('#nt-featured').getByRole('button', { name: 'Request a quote' }).click();
  await page.locator('#quote-name').fill('Test Customer');
  await page.locator('#quote-email').fill('customer@example.com');
  await page.locator('#quote-event-type').selectOption('Repair');
  await page.locator('#quote-location').fill('Cardiff');
  await page.locator('#quote-budget').selectOption('Flexible');
  await page.locator('#quote-notes').fill('Repair a leaking tap');
  await page.locator('#quote-submit-btn').click();
  await expect(page.locator('#quote-request-modal')).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('#quote-submit-btn')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('#quote-request-modal')).toHaveClass(/open/);
  release();
  await expect(page.locator('.quote-error')).toHaveText('<b>Invalid request</b>');
  await expect(page.locator('.quote-error b')).toHaveCount(0);
  await expect(page.locator('#quote-submit-btn')).toBeEnabled();
  expect(calls).toBe(1);
});
test('duplicate and test business records are excluded and ratings link to reviews', async ({
  page,
}) => {
  await openHome(page, [
    { ...trade, averageRating: 4.8, reviewCount: 3 },
    { ...trade },
    { ...trade, id: 'test-hidden', isTest: true, name: 'Hidden test listing' },
  ]);
  await expect(page.locator('#nt-featured .nt-profile')).toHaveCount(1);
  await expect(page.locator('.nt-rating')).toHaveAttribute(
    'href',
    trade.publicProfilePath + '#sp-section-reviews'
  );
  await expect(page.locator('#nt-featured')).not.toContainText('Hidden test listing');
});

test('quote submission works when AbortSignal.timeout is unavailable', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined, configurable: true });
  });
  await openHome(page, [trade]);
  await context.clearCookies({ name: 'csrf' });
  await page.route('**/api/v1/csrf-token', route =>
    route.fulfill({ json: { csrfToken: 'nowtrades-e2e-fallback-token' } })
  );
  let csrfHeader;
  await page.route('**/api/v1/quote-requests', route => {
    csrfHeader = route.request().headers()['x-csrf-token'];
    return route.fulfill({ json: { success: true, data: { suppliersCount: 1 } } });
  });
  await page.locator('#nt-featured').getByRole('button', { name: 'Request a quote' }).click();
  await page.locator('#quote-name').fill('Test Customer');
  await page.locator('#quote-email').fill('customer@example.com');
  await page.locator('#quote-event-type').selectOption('Repair');
  await page.locator('#quote-location').fill('Cardiff');
  await page.locator('#quote-budget').selectOption('Flexible');
  await page.locator('#quote-notes').fill('Repair a leaking tap');
  await page.locator('#quote-submit-btn').click();
  await expect(page.locator('.quote-success')).toBeVisible();
  expect(csrfHeader).toBe('nowtrades-e2e-fallback-token');
});
