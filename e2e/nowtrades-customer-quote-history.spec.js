import { test, expect } from '@playwright/test';
import path from 'node:path';

const canonical = '/supplier/renamed-heating--0123456789abcdef';
async function fixture(page) {
  const state = {
    owner: 'household-A',
    authCode: 200,
    authWait: Promise.resolve(),
    authHeaders: {},
    headers: [],
    loads: 0,
    hold: Promise.resolve(),
  };
  await page.route('**/quote-fixture', route =>
    route.fulfill({ contentType: 'text/html', body: '<main id="customer-quote-history"></main>' })
  );
  await page.route('**/api/v1/auth/me', async route => {
    await state.authWait;
    return route.fulfill({
      status: state.authCode,
      headers: state.authHeaders,
      json: { user: { id: state.owner, role: 'customer' } },
    });
  });
  await page.route('**/api/v1/quote-requests', async route => {
    state.loads++;
    state.headers.push(route.request().headers()['x-quote-account']);
    await state.hold;
    return route.fulfill({
      json: {
        data: {
          requests: [
            {
              id: 'qr_example',
              notes: 'Private survey notes',
              location: 'Cwm &amp; Co',
              suppliers: [
                { supplierId: 'A', supplierName: 'Original Heating', publicProfilePath: canonical },
                { supplierId: 'B', supplierName: 'Former trade', publicProfilePath: null },
                { supplierId: 'C', supplierName: 'Bad path', publicProfilePath: '//other.invalid' },
              ],
            },
          ],
        },
      },
    });
  });
  await page.goto('/quote-fixture');
  await page.evaluate(() => {
    window.__EF_DASHBOARD_USER__ = { id: 'household-A', role: 'customer' };
  });
  return {
    state,
    start: () =>
      page.addScriptTag({ path: path.resolve('public/assets/js/pages/customer-quote-history.js') }),
  };
}

test('a quote links only to a canonical trade and this quote, with a readable old receipt', async ({
  page,
}) => {
  const { state, start } = await fixture(page);
  await start();
  await expect(
    page.getByRole('link', { name: 'View Original Heating and message' })
  ).toHaveAttribute('href', canonical);
  await expect(page.getByRole('link', { name: 'Plan this work' })).toHaveAttribute(
    'href',
    '/start?quote=qr_example'
  );
  await expect(page.getByText('Former trade: profile unavailable')).toBeVisible();
  await expect(page.getByText('Bad path: profile unavailable')).toBeVisible();
  await expect(page.locator('main')).toContainText('Cwm & Co');
  expect(state.headers).toEqual(['household-A']);
});

test('account revalidation hides earlier receipts immediately and rejects late old-account responses', async ({
  page,
  context,
  baseURL,
}) => {
  const { state, start } = await fixture(page);
  let release;
  state.hold = new Promise(resolve => {
    release = resolve;
  });
  await start();
  await expect.poll(() => state.loads).toBe(1);
  const peer = await context.newPage();
  await peer.route('**/quote-peer', route =>
    route.fulfill({ contentType: 'text/html', body: 'Other tab' })
  );
  await peer.goto(new URL('/quote-peer', baseURL).href);
  state.owner = 'household-B';
  await peer.evaluate(() => localStorage.setItem('user', 'household-B'));
  await expect(page.getByRole('button', { name: 'Reload quote requests' })).toBeVisible();
  const response = page.waitForResponse('**/api/v1/quote-requests');
  release();
  await response;
  await expect(page.locator('main')).not.toContainText('Private survey notes');
  expect(state.loads).toBe(1);
  await peer.close();
});

test('a timeout fallback never exposes private quote history and the same owner can retry', async ({
  page,
}) => {
  const { state, start } = await fixture(page);
  state.authHeaders = { 'X-EF-Dashboard-Fallback': 'timeout' };
  await start();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(state.loads).toBe(0);
  state.authHeaders = {};
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('main')).toContainText('Private survey notes');
});
