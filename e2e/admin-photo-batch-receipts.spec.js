import { test, expect } from '@playwright/test';

const origin = 'https://photo-batch-receipt-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/utils/admin-photo-batch-receipts.js',
  '/assets/js/pages/admin-moderation-init.js',
  '/assets/js/pages/admin-photos-init.js',
];

async function fixture(page, action, contradiction = false) {
  let held = ['a', 'b', 'c'].map(id => ({
    id,
    caption: `Synthetic ${id}`,
    status: 'pending',
    supplierId: 'fixture-trade',
    supplierName: 'Synthetic trade',
    url: '/fixture.png',
  }));
  const calls = [];
  let reads = 0;
  let failRefresh = false;
  let malformedRefresh = false;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-moderation')
      return route.fulfill({ path: 'public/admin-moderation.html' });
    if (scripts.includes(url.pathname) || url.pathname.startsWith('/assets/css/')) {
      return route.fulfill({ path: 'public' + url.pathname });
    }
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({ json: { user: { id: 'fixture-admin', role: 'admin' } } });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (request.method() !== 'GET') {
      // All requests are intercepted. No real photo or decision endpoint is called.
      const match = /^\/api\/admin\/photos\/([^/]+)\/(approve|reject)$/.exec(url.pathname);
      if (!match || match[2] !== action) return route.abort();
      const id = match[1];
      calls.push(id);
      if (id === 'b' && calls.filter(value => value === 'b').length === 1)
        return route.fulfill({ status: 503, json: { error: 'Synthetic unconfirmed response' } });
      const photo = {
        ...held.find(row => row.id === id),
        id,
        status: action === 'approve' ? 'approved' : 'rejected',
      };
      if (!(contradiction && id === 'a')) held = held.filter(row => row.id !== id);
      return route.fulfill({ json: { success: true, photo } });
    }
    if (url.pathname.endsWith('/settings/features'))
      return route.fulfill({ json: { photoAutoApprove: false } });
    if (url.pathname === '/api/admin/photos/pending') {
      reads++;
      if (failRefresh) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json: { success: true, count: held.length + (malformedRefresh ? 1 : 0), photos: held },
      });
    }
    if (url.pathname === '/api/admin/suppliers') {
      expect(url.searchParams.get('view')).toBe('picker');
      return route.fulfill({ json: { items: [{ id: 'fixture-trade', name: 'Synthetic trade' }] } });
    }
    if (url.pathname.endsWith('.png')) return route.fulfill({ status: 204, body: '' });
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-moderation?tab=photos');
  return {
    calls,
    reads: () => reads,
    setMalformedRefresh: value => {
      malformedRefresh = value;
    },
    setFailRefresh: value => {
      failRefresh = value;
    },
  };
}

async function selectAll(page) {
  for (const box of await page.locator('.photo-queue__checkbox').all()) await box.check();
}
async function confirmBatch(page, action) {
  const button = page.locator(
    action === 'approve' ? '#photoBatchApproveBtn' : '#photoBatchRejectBtn'
  );
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Confirm' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
}

for (const action of ['approve', 'reject']) {
  test(`mixed ${action} receipt separates changed, failed and unattempted, then retries only held items`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: action === 'approve' ? 320 : 1440, height: 844 });
    const f = await fixture(page, action);
    await expect(page.locator('.photo-queue__checkbox')).toHaveCount(3);
    await page.locator('#supplierNameFilter').fill('Synthetic');
    await expect(page.getByRole('option', { name: /Synthetic trade/ })).toBeVisible();
    await page.getByRole('option', { name: /Synthetic trade/ }).click();
    await expect(page.locator('.photo-queue__checkbox')).toHaveCount(3);
    await page.locator('#supplierNameFilter').fill('');
    await selectAll(page);
    await confirmBatch(page, action);
    const receipt = page.locator('#photoBatchReceipt');
    await expect(receipt).toContainText('1 changed · 1 failed / not confirmed · 1 unattempted');
    await expect(receipt).toContainText(
      'Synthetic a (a): ' + (action === 'approve' ? 'Approved' : 'Rejected')
    );
    await expect(receipt).toContainText('Synthetic b (b): Failed / not confirmed');
    await expect(receipt).toContainText('Synthetic c (c): Not attempted');
    await expect(page.locator('.photo-queue__checkbox:checked')).toHaveCount(2);
    expect(f.calls).toEqual(['a', 'b']);
    expect(f.reads()).toBeGreaterThanOrEqual(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)).toBe(
      true
    );
    await confirmBatch(page, action);
    await expect(receipt).toContainText('2 changed · 0 failed / not confirmed · 0 unattempted');
    expect(f.calls).toEqual(['a', 'b', 'b', 'c']);
    await expect(page.locator('.photo-queue__checkbox:checked')).toHaveCount(0);
  });
}

test('contradictory completed response never reselects or enables that held row', async ({
  page,
}) => {
  const f = await fixture(page, 'approve', true);
  await expect(page.locator('.photo-queue__checkbox')).toHaveCount(3);
  await selectAll(page);
  await confirmBatch(page, 'approve');
  await expect(page.locator('#photoBatchReceipt')).toContainText(
    '1 response(s) awaiting confirmation'
  );
  const row = page.locator('.photo-queue__item[data-photo-id="a"]');
  await expect(row).toContainText('Decision response received; still held.');
  await expect(row.getByRole('button')).toHaveCount(0);
  await expect(row.locator('input')).toHaveCount(0);
  await expect(page.locator('.photo-queue__checkbox:checked')).toHaveCount(2);
  expect(f.calls).toEqual(['a', 'b']);
});

test('failed refresh keeps receipts but does not reselect unconfirmed work until a current queue returns', async ({
  page,
}) => {
  const f = await fixture(page, 'reject');
  await expect(page.locator('.photo-queue__checkbox')).toHaveCount(3);
  await selectAll(page);
  f.setFailRefresh(true);
  await confirmBatch(page, 'reject');
  const receipt = page.locator('#photoBatchReceipt');
  await expect(receipt).toContainText('Held queue could not be confirmed');
  await expect(page.locator('.photo-queue__checkbox:checked')).toHaveCount(0);
  f.setFailRefresh(false);
  await receipt.getByRole('button', { name: 'Retry photos' }).click();
  await expect(receipt).toContainText('1 changed · 1 failed / not confirmed · 1 unattempted');
  await expect(page.locator('.photo-queue__checkbox:checked')).toHaveCount(2);
  expect(f.calls).toEqual(['a', 'b']);
});

test('malformed post-batch queue never enables a retry before a current receipt arrives', async ({
  page,
}) => {
  const f = await fixture(page, 'approve');
  await expect(page.locator('.photo-queue__checkbox')).toHaveCount(3);
  await selectAll(page);
  f.setMalformedRefresh(true);
  await confirmBatch(page, 'approve');
  const receipt = page.locator('#photoBatchReceipt');
  await expect(receipt).toContainText('Held queue could not be confirmed');
  await expect(page.locator('#photoQueue')).toContainText('Failed to load held photos.');
  await expect(page.locator('.photo-queue__checkbox')).toHaveCount(0);
  await expect(page.locator('[data-photo-action]')).toHaveCount(0);
  expect(f.calls).toEqual(['a', 'b']);
  f.setMalformedRefresh(false);
  await receipt.getByRole('button', { name: 'Retry photos' }).click();
  await expect(receipt).toContainText('1 changed · 1 failed / not confirmed · 1 unattempted');
  await expect(page.locator('.photo-queue__checkbox:checked')).toHaveCount(2);
  expect(f.calls).toEqual(['a', 'b']);
});
