import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import parse from 'csv-parse/lib/sync';

const origin = 'https://admin-csv-fixture.test';
const scripts = [
  '/assets/js/utils/admin-csv-export.js',
  '/assets/js/pages/admin-users-init.js',
  '/assets/js/pages/admin-suppliers-init.js',
  '/assets/js/pages/admin-suppliers-health-consistency.js',
];
const users = [
  { id: 'fixture-one', name: 'Fixture One', email: 'one@example.invalid', role: 'customer' },
  { id: 'fixture-two', name: 'Fixture Two', email: 'two@example.invalid', role: 'supplier' },
];
const trades = [
  {
    id: 'trade-fixture',
    name: 'Cŵm, "Heating"',
    email: 'trade@example.invalid',
    description_long: 'Legacy complete description',
    location: 'Cardiff',
    category: 'Plumbing',
    price_display: 'Quote',
    responseRate: 0.8,
    averageRating: 0,
    rating: 5,
    bookingCount: 0,
    bookings: Array(10).fill('fixture'),
    photoCount: 0,
    photosGallery: [],
    images: Array(10).fill('fixture'),
    tags: ['Heating, "gas"', 'Repair; service\nNewline'],
    approved: true,
    verified: true,
  },
  { id: 'other-fixture', name: 'Other', email: 'other@example.invalid', category: 'Electrical' },
];

async function fixture(page) {
  const state = { exports: [], supplierReads: 0, failure: null, delay: null, writes: [] };
  await page.addInitScript(() => {
    window.fixtureToasts = [];
    window.AdminShared = {
      api: async path => {
        const response = await fetch(path);
        if (!response.ok) throw new Error('Fixture unavailable');
        return response.json();
      },
      showToast: (message, type) => window.fixtureToasts.push({ message, type }),
      showConfirmModal: async () => false,
    };
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (['/admin-users', '/admin-suppliers'].includes(path))
      return route.fulfill({ path: `public${path}.html`, contentType: 'text/html' });
    if (scripts.includes(path))
      return route.fulfill({ path: `public${path}`, contentType: 'application/javascript' });
    if (path.startsWith('/assets/css/')) return route.fulfill({ path: `public${path}` });
    if (!path.startsWith('/api/')) return route.abort();
    if (route.request().method() !== 'GET') {
      state.writes.push(path);
      return route.fulfill({ status: 400, json: {} });
    }
    if (path === '/api/admin/users/list')
      return route.fulfill({ json: { items: users, total: 2, pages: 1, page: 1, limit: 50 } });
    if (path === '/api/admin/users/summary') return route.fulfill({ json: { total: 2 } });
    if (path === '/api/admin/suppliers') {
      state.supplierReads++;
      return route.fulfill({ json: { items: trades } });
    }
    if (path === '/api/admin/users/export') {
      state.exports.push(url.searchParams.get('ids'));
      if (state.delay) await state.delay;
      if (state.failure === 'server')
        return route.fulfill({ status: 503, json: { error: 'Fixture failure' } });
      if (state.failure === 'html')
        return route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<html>Fixture</html>',
        });
      return route.fulfill({
        contentType: 'text/csv; charset=utf-8',
        body: '"id","name"\r\n"fixture-one","Fixture One"',
      });
    }
    return route.fulfill({ json: {} });
  });
  return state;
}

const toast = (page, type) =>
  page.evaluate(
    type => window.fixtureToasts.filter(item => item.type === type).at(-1)?.message,
    type
  );

for (const width of [390, 1440]) {
  test(`selected account export downloads only its checked synthetic scope and reports failures (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/admin-users');
    const first = page.getByLabel('Select Fixture One');
    await expect(first).toBeVisible();
    await first.check();
    const button = page.locator('#ucBulkExport');
    let release;
    state.delay = new Promise(resolve => {
      release = resolve;
    });
    const downloading = page.waitForEvent('download');
    await button.click();
    await expect(button).toBeDisabled();
    await expect.poll(() => state.exports).toEqual(['fixture-one']);
    await button.dispatchEvent('click');
    release();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('ef-users.csv');
    expect(parse(readFileSync(await download.path(), 'utf8'))).toEqual([
      ['id', 'name'],
      ['fixture-one', 'Fixture One'],
    ]);
    await expect(button).toBeEnabled();
    expect(state.exports).toEqual(['fixture-one']);
    state.delay = null;
    for (const failure of ['server', 'html']) {
      state.failure = failure;
      const downloads = [];
      const listener = item => downloads.push(item);
      page.on('download', listener);
      await button.click();
      await expect.poll(() => toast(page, 'error')).toContain('Could not export selected users');
      await expect(button).toBeEnabled();
      page.off('download', listener);
      expect(downloads).toEqual([]);
      await expect(first).toBeChecked();
    }
    expect(errors).toEqual([]);
    expect(state.exports).toEqual(['fixture-one', 'fixture-one', 'fixture-one']);
    expect(state.writes).toEqual([]);
  });
}

test('quote, comma and newline trade cells round-trip and the export matches canonical visible quality', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await fixture(page);
  await page.goto(origin + '/admin-suppliers');
  const row = page.locator('#suppliersTableBody tr').filter({ hasText: trades[0].name });
  const score = row.locator('.health-score-badge > span');
  await expect(score).toHaveText('60%');
  await expect(page.locator('#avgScore')).toHaveText('36.0%');
  await page.getByRole('textbox', { name: 'Search trade businesses' }).fill('Cŵm');
  const requested = page.waitForEvent('download');
  await page.locator('#exportSuppliersBtn').click();
  const download = await requested;
  expect(download.suggestedFilename()).toBe('suppliers-export.csv');
  const data = parse(readFileSync(await download.path(), 'utf8'), { bom: true });
  expect(data).toHaveLength(2);
  expect(data[0]).toEqual([
    'Name',
    'Email',
    'Category',
    'Approved',
    'Verification',
    'Subscription',
    'Quality Score',
    'Tags',
  ]);
  expect(data[1][0]).toBe(trades[0].name);
  expect(data[1][6]).toBe((await score.innerText()).trim().replace('%', ''));
  expect(data[1][7]).toBe(trades[0].tags.join(';'));
  expect(state.supplierReads).toBe(1);
  expect(state.writes).toEqual([]);
});
