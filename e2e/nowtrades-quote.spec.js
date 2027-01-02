import { test, expect } from '@playwright/test';

test('request a quote from a featured trade and retain the form after a save failure', async ({
  page,
  baseURL,
}) => {
  const trade = {
    id: 'trade_1',
    ownerUserId: 'synthetic-owner',
    name: 'Synthetic Plumbing',
    category: 'Plumbing',
    approved: true,
    publicProfilePath: '/supplier/synthetic-plumbing--1234567890abcdef',
  };
  const requests = [];
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route('**/api/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/search/suppliers')) {
      return route.fulfill({ json: { data: { results: [trade] } } });
    }
    if (url.pathname.endsWith('/csrf-token')) {
      return route.fulfill({ json: { csrfToken: 'test' } });
    }
    if (url.pathname.endsWith('/quote-requests')) {
      requests.push(request.postDataJSON());
      if (requests.length === 1) {
        return route.fulfill({ status: 503, json: { success: false, error: 'Not saved' } });
      }
      return route.fulfill({ json: { success: true, data: { suppliersCount: 1 } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 375, height: 720 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#nt-featured').getByRole('button', { name: 'Request a quote' }).click();
  await page.locator('#quote-submit-btn').click();
  expect(requests).toHaveLength(0);
  await page.locator('#quote-name').fill('Synthetic Buyer');
  await page.locator('#quote-email').fill('buyer@example.invalid');
  await page.locator('#quote-event-type').selectOption('Repair');
  await page.locator('#quote-location').fill('Cardiff');
  await page.locator('#quote-budget').selectOption('Flexible');
  await page.locator('#quote-notes').fill('Replace the kitchen tap.');
  await page.locator('#quote-submit-btn').click();
  await expect(page.locator('.quote-error')).toContainText('Not saved');
  await expect(page.locator('#quote-notes')).toHaveValue('Replace the kitchen tap.');
  await page.locator('#quote-submit-btn').click();
  await expect(page.locator('.quote-success')).toContainText('1 tradesperson');
  expect(requests).toHaveLength(2);
  expect(requests.every(request => !('idempotencyKey' in request))).toBe(true);
  expect(requests[1].suppliers).toEqual([
    { supplierId: trade.id, supplierName: trade.name, category: trade.category },
  ]);
  await page.locator('#quote-success-close').click();
  // This dialog stays mounted to preserve its transition; inert and transparent means closed.
  await expect(page.locator('#quote-request-modal')).toHaveAttribute('inert', '');
  await expect(page.locator('.quote-modal-content')).toHaveCSS('opacity', '0');
  const request = page.locator('#nt-featured').getByRole('button', { name: 'Request a quote' });
  await expect(request).toBeFocused();
  await request.click();
  await expect(page.locator('#quote-notes')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(request).toBeFocused();
});

test('homepage quote selects real recipients, retains a failed brief and sends only once on retry', async ({
  page, baseURL,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.context().addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  const trade = {
    id: 'plymouth_1', ownerUserId: 'owner', category: 'Plumbing', name: 'Fixture Plumbing',
    publicProfilePath: '/supplier/fixture-plumbing--1234567890abcdef', reviewCount: 1,
  };
  const sent = [];
  let matches = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/search/suppliers')) {
      return route.fulfill({ json: { data: { results: url.searchParams.has('category') ? matches : [trade] } } });
    }
    if (url.pathname.endsWith('/reviews')) {
      return route.fulfill({ json: { reviews: [{ comment: 'Kitchen tap repaired.' }] } });
    }
    if (url.pathname.endsWith('/csrf-token')) {
      return route.fulfill({ json: { csrfToken: 'test' } });
    }
    if (url.pathname.endsWith('/quote-requests')) {
      sent.push(request.postDataJSON());
      return sent.length === 1
        ? route.fulfill({ status: 503, json: { error: 'Not saved' } })
        : route.fulfill({ json: { success: true, data: { suppliersCount: 1 } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/');
  await expect(page.locator('#nt-reviews')).toContainText('Kitchen tap repaired.');
  await page.locator('#nt-category').selectOption('Plumbing');
  await page.locator('#nt-location').fill('Plymouth');
  await page.locator('.nt-quote-start a').click();
  const brief = page.locator('#nt-brief');
  const status = page.locator('#nt-brief-status');
  await expect(brief.locator('[name=area]')).toHaveValue('Plymouth');
  await brief.locator('[name=eventType]').selectOption('Repair');
  const next = () => brief.locator('button[type=submit]:visible').click();
  await next();
  await expect(status).toContainText('Nothing has been sent');
  matches = [
    trade, { ...trade, id: 'two', name: 'Second trade' },
    { ...trade, id: 'test', isTest: true }, { ...trade, id: 'hidden', approved: false },
    { ...trade, id: 'missing-owner', ownerUserId: null },
    { ...trade, id: 'unclaimed', ownershipStatus: 'unclaimed' },
  ];
  await next();
  const boxes = brief.getByRole('checkbox');
  await expect(boxes).toHaveCount(2);
  await next();
  await expect(status).toContainText('Select between');
  await boxes.first().check();
  await next();
  await brief.locator('[name=notes]').fill('Kitchen tap leaking.');
  await brief.locator('[name=name]').fill('Fixture Buyer');
  await brief.locator('[name=email]').fill('buyer@example.invalid');
  const buffer = await page.screenshot({ type: 'jpeg', clip: { x: 0, y: 0, width: 12, height: 12 } });
  await brief.locator('[name=pictures]').setInputFiles({ name: 'tap.jpg', mimeType: 'image/jpeg', buffer });
  const phone = brief.locator('[name=phone]');
  await phone.fill('not a number');
  await next();
  expect(await phone.evaluate(el => el.validity.patternMismatch)).toBe(true);
  expect(sent).toHaveLength(0);
  await phone.fill('+44 (0) 7700 900123');
  await phone.press('Enter');
  await expect(status).toContainText('Not saved');
  await expect(brief.locator('[name=notes]')).toHaveValue('Kitchen tap leaking.');
  await next();
  await expect(status).toContainText('Request sent to Fixture Plumbing');
  expect(sent).toHaveLength(2);
  expect(sent[1].suppliers).toEqual([{ supplierId: trade.id, supplierName: trade.name, category: trade.category }]);
  expect(sent[1].phone).toBe('+44 (0) 7700 900123');
  expect(sent[1].photos).toEqual([expect.stringMatching(/^\/9j\//)]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  await brief.locator('[data-reset]').click();
  await expect(brief.locator('[name=trade]')).toHaveValue('Plumbing');
  await expect(brief.locator('[name=area]')).toHaveValue('Plymouth');
  await expect(brief.locator('[name=notes]')).toHaveValue('');
  await expect(brief.locator('[name=pictures]')).toHaveValue('');
  await expect(brief.locator('[name=email]')).toHaveValue('');
  await expect(brief.locator('#nt-recipients input')).toHaveCount(0);
});

test('homepage quote recovers from failed matching and discards stale recipients on a new search', async ({
  page, baseURL,
}) => {
  await page.context().addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  let failed = false;
  await page.route('**/api/v2/search/suppliers?**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('category')) {
      return route.fulfill({ json: { data: { results: [] } } });
    }
    if (!failed) {
      failed = true;
      return route.fulfill({ contentType: 'text/html', body: '<p>Unavailable</p>' });
    }
    const trade = {
      id: 'local', approved: true, name: 'Local Plumbing', category: 'Plumbing',
      ownerUserId: params.get('page') === '2' ? 'owner' : null,
    };
    return route.fulfill({
      json: { data: { results: [trade], pagination: { pages: 2, total: 2, limit: 1 } } },
    });
  });
  await page.goto('/');
  const open = page.locator('.nt-quote-start a');
  const form = page.locator('#nt-brief');
  const close = form.getByRole('link', { name: 'Close' });
  await page.locator('#nt-category').selectOption('Plumbing');
  await page.locator('#nt-location').fill('Plymouth');
  await open.click();
  await form.locator('[name=eventType]').selectOption('Repair');
  const search = form.getByRole('button', { name: /Find matches/ });
  await search.click();
  await expect(page.locator('#nt-brief-status')).toContainText('Unable to check for matches');
  await search.click();
  const details = form.getByRole('button', { name: /Add details/ });
  await expect(details).toBeDisabled();
  await form.locator('[data-more]').click();
  await form.getByRole('checkbox').check();
  await details.click();
  await form.locator('[name=notes]').fill('Kitchen tap');
  await close.click();
  await open.click();
  await expect(form.locator('[name=notes]')).toHaveValue('Kitchen tap');
  await close.click();
  await page.locator('#nt-category').selectOption('Electrical');
  await page.locator('#nt-location').fill('Cardiff');
  await open.click();
  await expect(search).toBeVisible();
  await expect(form.locator('[name=trade]')).toHaveValue('Electrical');
  await expect(form.locator('[name=area]')).toHaveValue('Cardiff');
  await expect(form.locator('#nt-recipients input')).toHaveCount(0);
  await expect(form.locator('#nt-confirm-list')).toBeEmpty();
});
