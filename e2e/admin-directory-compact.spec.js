import { expect, test } from '@playwright/test';

const trades = Array.from({ length: 21 }, (_, i) => ({
  id: 'trade-' + i,
  name: i === 0 ? 'Alpha Thermal Services' : 'Trade ' + i,
  email: 'synthetic-very-long-address-' + i + '@example.invalid',
  approved: i !== 0,
  verified: i !== 0,
  verificationStatus: i === 0 ? 'pending_review' : 'approved',
  category: 'Plumbing',
  tags: ['Heating services'],
  photos: [],
}));
const users = Array.from({ length: 2 }, (_, i) => ({
  id: 'user-' + i,
  name: i === 0 ? 'Alpha User' : 'Beta User',
  email: 'synthetic-long-user-address-' + i + '@example.invalid',
  role: 'customer',
  verified: true,
  verificationMethod: 'email',
  signupMethod: 'email',
  accountIssues: [],
  createdAt: '2026-12-01T00:00:00Z',
}));

async function setup(page, baseURL) {
  const origin = new URL(baseURL).origin;
  const writes = [];
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      if (/^\/admin-(supplier|user)-detail$/.test(url.pathname))
        return route.fulfill({ contentType: 'text/html', body: '<h1>Fixture profile</h1>' });
      return route.continue();
    }
    if (url.pathname === '/api/v1/metrics/track') return route.fulfill({ json: { ok: true } });
    if (route.request().method() !== 'GET') {
      writes.push(url.pathname);
      return route.fulfill({
        status: 400,
        json: { error: 'Synthetic test does not permit writes' },
      });
    }
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: { user: { id: 'staff-fixture', role: 'admin', name: 'Staff', verified: true } },
      });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname === '/api/admin/suppliers') return route.fulfill({ json: { items: trades } });
    if (url.pathname === '/api/admin/users/list')
      return route.fulfill({
        json: { items: users, total: users.length, page: 1, pages: 1, limit: 50 },
      });
    return route.fulfill({ json: { items: [], counts: {}, notifications: [], features: {} } });
  });
  return writes;
}

async function hitTest(control) {
  await control.scrollIntoViewIfNeeded();
  const hit = await control.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return {
      correct: target === node || node.contains(target),
      width: rect.width,
      height: rect.height,
    };
  });
  expect(hit.correct).toBe(true);
  expect(hit.width).toBeGreaterThanOrEqual(44);
  expect(hit.height).toBeGreaterThanOrEqual(44);
}

for (const width of [320, 390, 768, 1440]) {
  test(`Trade and User rows expose names and actions without overlap at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const writes = await setup(page, baseURL);
    for (const view of [
      {
        path: '/admin-suppliers',
        table: 'Trade businesses list',
        name: 'Alpha Thermal Services',
        profile: '/admin-supplier-detail?id=trade-0',
        action: 'View profile',
      },
      {
        path: '/admin-users',
        table: 'Users list',
        name: 'Alpha User',
        profile: '/admin-user-detail?id=user-0',
        action: 'View',
      },
    ]) {
      await page.goto(view.path);
      const table = page.getByRole('table', { name: view.table });
      const row = table
        .getByRole('row')
        .filter({ has: page.getByRole('link', { name: view.name, exact: true }) });
      await expect(row).toHaveCount(1);
      const checkbox = row.getByRole('checkbox');
      const link = row.getByRole('link', { name: view.name, exact: true });
      const action = view.path.includes('suppliers')
        ? row.getByRole('button', { name: view.action })
        : row.getByRole('link', { name: view.action, exact: true });
      for (const scenario of width === 320
        ? ['default', 'enlarged', 'narrow-fallback']
        : width === 390
          ? ['default', 'enlarged']
          : ['default']) {
        if (scenario === 'enlarged')
          await page.addStyleTag({ content: 'html {font-size:200% !important;}' });
        if (scenario === 'narrow-fallback') {
          // Exercise CI's narrower available content box with fallback glyph metrics.
          // The actual viewport stays 320px and text remains enlarged.
          await page.addStyleTag({
            content:
              '.admin-directory-wrap{max-width:183px !important;} body{font-family:Arial,sans-serif !important;}',
          });
        }
        if (width <= 960) {
          const layout = await table.evaluate(node => ({
            width: node.clientWidth,
            scroll: node.scrollWidth,
            wrapperWidth: node.parentElement.clientWidth,
            wrapperScroll: node.parentElement.scrollWidth,
          }));
          expect(layout.scroll).toBeLessThanOrEqual(layout.width + 1);
          expect(layout.wrapperScroll).toBeLessThanOrEqual(layout.wrapperWidth + 1);
          await hitTest(checkbox);
          await hitTest(link);
          await hitTest(action);
        }
        await checkbox.focus();
        await page.keyboard.press('Space');
        await expect(checkbox).toBeChecked();
        await page.keyboard.press('Space');
        await expect(checkbox).not.toBeChecked();
      }
      await link.click();
      await expect(page).toHaveURL(origin => origin.pathname + origin.search === view.profile);
    }
    expect(writes).toEqual([]);
  });
}

test('Trades master checkbox tracks none, mixed, all, empty results and pagination', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const writes = await setup(page, baseURL);
  await page.goto('/admin-suppliers');
  const rows = page.locator('#suppliersTableBody input[type="checkbox"]');
  const master = page.locator('#selectAll');
  await expect(rows).toHaveCount(20);
  await expect(master).toBeEnabled();
  await rows.first().check();
  await expect(master).toHaveJSProperty('indeterminate', true);
  await expect(page.locator('#selectedCount')).toHaveText('1 trade business selected');
  await master.focus();
  await page.keyboard.press('Space');
  await expect(master).toBeChecked();
  await expect(master).toHaveJSProperty('indeterminate', false);
  await expect(page.locator('#suppliersTableBody input:checked')).toHaveCount(20);
  await rows.last().uncheck();
  await expect(master).not.toBeChecked();
  await expect(master).toHaveJSProperty('indeterminate', true);
  await page.locator('#nextPageBtn').click();
  await expect(rows).toHaveCount(1);
  await expect(master).not.toBeChecked();
  await expect(master).toHaveJSProperty('indeterminate', false);
  await expect(page.locator('#bulkActionsBar')).toBeHidden();
  await rows.first().check();
  await expect(master).toBeChecked();
  await page.locator('#searchInput').fill('no such synthetic trade');
  await expect(master).toBeDisabled();
  await expect(master).not.toBeChecked();
  await expect(master).toHaveJSProperty('indeterminate', false);
  await expect(page.locator('#selectedCount')).toHaveText('0 trade businesses selected');
  await expect(page.locator('#bulkActionsBar')).toBeHidden();
  await expect(page.locator('#bulkDeleteBtn')).toBeDisabled();
  expect(writes).toEqual([]);
});
