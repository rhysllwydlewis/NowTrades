import { expect, test } from '@playwright/test';

const origin = 'https://email-preview-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-campaigns-init.js',
  '/assets/js/pages/admin-campaigns-automation-init.js',
  '/assets/js/pages/admin-email-previews-init.js',
  '/assets/js/pages/admin-emails-init.js',
];
const templates = [
  {
    name: 'Fixture standard',
    category: 'account',
    categoryLabel: 'Account',
    purpose: 'Account information',
    preheader: 'Fixture preheader',
    textPreview: 'Fixture text fallback',
    filePath: 'email-templates/fixture-internal.html',
    variables: ['name', 'resetLink'],
    html: `<!doctype html><html><body><h1>Selected fixture email</h1><img src="${origin}/assets/fixture-logo.svg" alt="Fixture logo"></body></html>`,
  },
  {
    name: 'Fixture exception',
    category: 'support',
    categoryLabel: 'Support',
    purpose: 'Support information',
    html: '<!doctype html><html><body><h1>Other fixture email</h1></body></html>',
  },
];

async function fixture(page, { withCsp = false } = {}) {
  const state = {
    writes: [],
    previews: [],
    listReads: 0,
    listMode: 'ok',
    pending: new Map(),
    failedDrafts: new Set(),
    unconfirmedDrafts: new Set(),
  };
  await page.context().route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/assets/fixture-logo.svg')
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16"><rect width="32" height="16" fill="navy"/></svg>',
      });
    if (url.pathname === '/admin-emails')
      return route.fulfill({
        path: 'public/admin-emails.html',
        contentType: 'text/html',
        ...(withCsp
          ? {
              headers: {
                'Content-Security-Policy':
                  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self'; img-src 'self' data:; connect-src 'self'",
              },
            }
          : {}),
      });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/campaigns/preview' && request.method() === 'POST') {
      const draft = request.postDataJSON().subject;
      state.previews.push(draft);
      if (state.pending.has(draft))
        await new Promise(resolve => {
          state.pending.set(draft, resolve);
        });
      if (state.failedDrafts.has(draft))
        return route.fulfill({ status: 503, json: { error: 'Synthetic preview outage' } });
      const html = `<p>${draft.replace(/[^a-zA-Z -]/g, '')}</p>`;
      return route.fulfill({
        json: state.unconfirmedDrafts.has(draft) ? { html } : { ok: true, html },
      });
    }
    if (!url.pathname.startsWith('/api/')) return route.abort();
    if (request.method() !== 'GET') {
      state.writes.push(url.pathname);
      return route.fulfill({
        status: 400,
        json: { error: 'Synthetic fixture forbids sends and writes' },
      });
    }
    if (url.pathname === '/api/admin/email-previews') {
      state.listReads++;
      if (state.listMode === 'fail')
        return route.fulfill({ status: 503, json: { error: 'Synthetic catalogue outage' } });
      if (state.listMode === 'malformed')
        return route.fulfill({ json: { ok: true, templates: [null] } });
      return route.fulfill({
        json: { ok: true, templates, defaultTestEmail: 'fixture@example.invalid' },
      });
    }
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname.endsWith('/recipient-count')) return route.fulfill({ json: { total: 0 } });
    if (url.pathname.endsWith('/automation'))
      return route.fulfill({ json: { ok: true, automation: { enabled: false } } });
    return route.fulfill({ json: { items: [], summary: {}, pagination: { total: 0 } } });
  });
  return state;
}

test('campaign preview hides an old draft immediately and rejects late or failed receipts', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto(origin + '/admin-emails?tab=campaigns');
  const subject = page.locator('#campaignSubject');
  const preview = page.locator('#campaignPreviewFrame');
  const frameBody = page.frameLocator('#campaignPreviewFrame').locator('body');
  const status = page.locator('#campaignPreviewState');
  const refresh = page.locator('#refreshPreviewBtn');
  await expect(status).toHaveText('Preview matches the current draft.');
  await expect(frameBody).toContainText('News from NowTrades');
  for (const draft of ['First delayed draft', 'Second delayed draft']) {
    state.pending.set(draft, null);
    await subject.fill(draft);
    await expect(status).toHaveText('Updating preview…');
    await expect(preview).not.toHaveClass(/loaded/);
    await expect(preview).toHaveAttribute('inert', '');
    await expect.poll(() => typeof state.pending.get(draft)).toBe('function');
  }
  // Release the earlier draft while the current receipt is still pending.
  let response = page.waitForResponse(
    res =>
      res.url().endsWith('/preview') &&
      res.request().postDataJSON().subject === 'First delayed draft'
  );
  state.pending.get('First delayed draft')();
  await response;
  await expect(status).toHaveText('Updating preview…');
  await expect(preview).not.toHaveClass(/loaded/);
  // A later current response must render, and an even older response must not replace it.
  await subject.fill('Current draft');
  await expect(status).toHaveText('Preview matches the current draft.');
  await expect(frameBody).toContainText('Current draft');
  response = page.waitForResponse(
    res =>
      res.url().endsWith('/preview') &&
      res.request().postDataJSON().subject === 'Second delayed draft'
  );
  state.pending.get('Second delayed draft')();
  await response;
  await expect(frameBody).toContainText('Current draft');
  await expect(frameBody).not.toContainText('Second delayed draft');

  state.failedDrafts.add('Unavailable draft');
  await subject.fill('Unavailable draft');
  await expect(status).toHaveText('Preview unavailable. Refresh to retry.');
  await expect(preview).not.toHaveClass(/loaded/);
  await expect(preview).toHaveAttribute('aria-hidden', 'true');
  await expect(subject).toHaveValue('Unavailable draft');
  state.failedDrafts.delete('Unavailable draft');
  await refresh.click();
  await expect(status).toHaveText('Preview matches the current draft.');
  await expect(frameBody).toContainText('Unavailable draft');
  await expect(preview).not.toHaveAttribute('inert', '');
  state.unconfirmedDrafts.add('Unconfirmed draft');
  await subject.fill('Unconfirmed draft');
  await expect(status).toHaveText('Preview unavailable. Refresh to retry.');
  await expect(preview).not.toHaveClass(/loaded/);
  state.unconfirmedDrafts.delete('Unconfirmed draft');
  await refresh.click();
  await expect(status).toHaveText('Preview matches the current draft.');
  await expect(frameBody).toContainText('Unconfirmed draft');
  expect(state.writes).toEqual([]);
});

for (const width of [320, 390, 768, 1440]) {
  test(`template catalogue retries explicitly and opens the selected isolated preview at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const state = await fixture(page, { withCsp: true });
    state.listMode = 'fail';
    await page.goto(origin + '/admin-emails?tab=templates');
    const grid = page.locator('#emailPreviewGrid');
    const status = page.locator('#emailPreviewStatus');
    const retry = page.getByRole('button', { name: 'Retry previews' });
    await expect(status).toContainText('Could not load email previews');
    await expect(retry).toBeEnabled();
    await page.locator('#emailPreviewSearch').fill('Fixture');
    await expect(status).toContainText('Could not load email previews');
    expect(state.listReads).toBe(1);
    state.listMode = 'ok';
    await retry.click();
    await expect(grid.locator('.email-preview-card')).toHaveCount(2);
    const standard = grid.locator('.email-preview-card').filter({ hasText: 'Fixture standard' });
    const exception = grid.locator('.email-preview-card').filter({ hasText: 'Fixture exception' });
    await expect(standard).not.toContainText('Preheader');
    await expect(standard).not.toContainText('Text fallback');
    const details = standard.locator('details');
    await expect(details.getByText('email-templates/fixture-internal.html')).toBeHidden();
    await details.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(details.getByText('email-templates/fixture-internal.html')).toBeVisible();
    await expect(details.getByText('name, resetLink')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(details.getByText('email-templates/fixture-internal.html')).toBeHidden();
    await expect(exception).toContainText('Preheader missing');
    await expect(exception).toContainText('Text fallback missing');
    expect(await standard.evaluate(card => card.scrollWidth <= card.clientWidth + 1)).toBe(true);

    await standard.getByRole('button', { name: 'Large preview' }).click();
    const dialog = page.getByRole('dialog', { name: 'Fixture standard' });
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(dialog.frameLocator('iframe').getByText('Selected fixture email')).toBeVisible();
    const popupPromise = page.waitForEvent('popup');
    await dialog.getByRole('button', { name: 'Open HTML' }).click();
    const popup = await popupPromise;
    await expect(popup.frameLocator('iframe').getByText('Selected fixture email')).toBeVisible();
    expect(await popup.evaluate(() => window.opener === null)).toBe(true);
    await expect(popup.locator('iframe')).toHaveAttribute('sandbox', '');
    const logo = popup.frameLocator('iframe').getByAltText('Fixture logo');
    await expect.poll(() => logo.evaluate(img => img.naturalWidth)).toBe(32);
    await popup.close();
    await page.evaluate(() => {
      window.open = () => null;
    });
    await dialog.getByRole('button', { name: 'Open HTML' }).click();
    await expect(dialog.getByRole('status')).toContainText('Your browser blocked the preview');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();

    const refresh = page.getByRole('button', { name: 'Refresh previews' });
    state.listMode = 'malformed';
    await refresh.click();
    await expect(status).toContainText('Could not load email previews');
    await expect(grid.locator('.email-preview-card')).toHaveCount(0);
    state.listMode = 'ok';
    await retry.click();
    await expect(grid.locator('.email-preview-card')).toHaveCount(2);
    expect(state.listReads).toBe(4);
    expect(state.writes).toEqual([]);
  });
}

for (const width of [320, 390]) {
  test(`template details and preview actions stay usable with enlarged text at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const state = await fixture(page, { withCsp: true });
    await page.goto(origin + '/admin-emails?tab=templates');
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    const standard = page.locator('.email-preview-card').filter({ hasText: 'Fixture standard' });
    await expect(standard).toBeVisible();
    const details = standard.locator('details');
    await details.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(details.getByText('email-templates/fixture-internal.html')).toBeVisible();
    expect(await standard.evaluate(card => card.scrollWidth <= card.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true
    );
    const open = standard.getByRole('button', { name: 'Large preview' });
    await open.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Fixture standard' });
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(open).toBeFocused();
    expect(state.writes).toEqual([]);
  });
}
