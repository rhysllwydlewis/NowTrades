import { expect, test } from '@playwright/test';

const listPath = '/api/admin/users/list';
const summaryPath = '/api/admin/users/summary';
const user = (id, name, role = 'customer') => ({
  id,
  name,
  email: `${id}@example.invalid`,
  role,
});
const result = (items, total = items.length, page = 1, limit = 25) => ({
  ok: true,
  items,
  total,
  page,
  pages: Math.max(1, Math.ceil(total / limit)),
  limit,
});

async function fixture(page, baseURL) {
  const origin = new URL(baseURL).origin;
  const requests = [];
  const unexpected = [];
  const plans = new Map();
  const summaryPlans = new Map();
  let summaries = 0;
  await page.context().addCookies([
    { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
  ]);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (request.method() !== 'GET' || url.pathname.startsWith('/api/admin/users/export')) {
      unexpected.push(url.pathname);
      return route.abort();
    }
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({ json: { user: { id: 'fixture-admin', name: 'Fixture Admin', role: 'admin', verified: true } } });
    if (url.pathname === listPath) {
      requests.push({
        search: url.searchParams.get('search'),
        role: url.searchParams.get('role'),
        page: url.searchParams.get('page'),
        limit: url.searchParams.get('limit'),
      });
      const plan = plans.get(requests.length);
      if (!plan) return route.fulfill({ status: 503, json: { error: 'Unplanned fixture list' } });
      await plan.promise;
      return route.fulfill({ status: plan.status, json: plan.payload });
    }
    if (url.pathname === summaryPath) {
      const plan = summaryPlans.get(++summaries);
      if (plan) {
        await plan.promise;
        return route.fulfill({ status: plan.status, json: plan.payload });
      }
      return route.fulfill({ json: { ok: true, summary: { totalUsers: 2 } } });
    }
    return route.fulfill({ json: { ok: true, success: true, items: [], counts: {} } });
  });
  function planFor(map, number, payload, status = 200, hold = false) {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    map.set(number, { promise, status, payload });
    if (!hold) release();
    return release;
  }
  const plan = (...args) => planFor(plans, ...args);
  const planSummary = (...args) => planFor(summaryPlans, ...args);
  const open = async (pageNumber = 1) => {
    await page.goto('/admin-users?limit=25' + (pageNumber > 1 ? `&page=${pageNumber}` : ''));
    await expect(page.locator('#usersDirectoryTable')).toHaveAttribute('aria-busy', 'false');
    await page.evaluate(() => {
      const originalApi = window.AdminShared.api.bind(window.AdminShared);
      window.fixtureListSettled = 0;
      window.fixtureSummarySettled = 0;
      window.AdminShared.api = async (...args) => {
        try {
          return await originalApi(...args);
        } finally {
          if (args[0].startsWith('/api/admin/users/list?'))
            setTimeout(() => { window.fixtureListSettled++; }, 0);
          if (args[0] === '/api/admin/users/summary')
            setTimeout(() => { window.fixtureSummarySettled++; }, 0);
        }
      };
    });
  };
  return { requests, unexpected, plan, planSummary, open };
}

for (const width of [390, 1440]) {
  test(`Users Centre only displays the latest confirmed filter at ${width}px`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 850 });
    const state = await fixture(page, baseURL);
    state.plan(1, result([user('one', 'Initial One'), user('two', 'Initial Two')]));
    const older = state.plan(2, result([user('old', 'Older result')]), 200, true);
    state.plan(3, result([user('current', 'Current result', 'supplier')]));
    const olderFailure = state.plan(4, { error: 'Synthetic stale failure' }, 503, true);
    const olderSummary = state.planSummary(2, { ok: true, summary: { totalUsers: 999 } }, 200, true);
    state.plan(5, { error: 'Synthetic latest failure' }, 503);
    state.planSummary(3, { ok: true, summary: { totalUsers: 7 } });
    state.plan(6, result([user('recovered', 'Recovered current', 'supplier')]));
    state.plan(7, { ok: true, items: [], total: '0' });
    state.plan(8, result([]));
    await state.open();

    const table = page.locator('#ucTableBody');
    const summary = page.locator('#ucUserSummary');
    const count = page.locator('#ucTotalCount');
    const all = page.locator('#ucSelectAll');
    const bar = page.locator('#ucBulkActionsBar');
    const search = page.locator('#ucSearch');
    const role = page.locator('#ucRoleFilter');
    await expect(summary).toHaveText('2 users · showing 1–2 · page 1 of 1');
    await page.getByLabel('Select Initial One').check();
    await expect(bar).toBeVisible();
    await search.fill('older');
    // Selection and stale rows disappear immediately, before the debounce fires.
    await expect(table).not.toContainText('Initial One');
    await expect(summary).toHaveText('Loading users…');
    await expect(count).toHaveText('—');
    await expect(all).toBeDisabled();
    await expect(bar).toBeHidden();
    await page.locator('#ucBulkExport').dispatchEvent('click');
    await expect(page.locator('#ucPrevPage')).toBeDisabled();
    await expect(page.locator('#ucNextPage')).toBeDisabled();
    await expect.poll(() => state.requests.length).toBe(2);
    // Exercise a combined filter change in one browser task, so slow test
    // execution cannot consume the next fixture during the 250 ms debounce.
    await page.evaluate(() => {
      const searchInput = document.getElementById('ucSearch');
      const roleFilter = document.getElementById('ucRoleFilter');
      searchInput.value = 'current';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      roleFilter.value = 'supplier';
      roleFilter.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect.poll(() => state.requests.length).toBe(3);
    await expect(table).toContainText('Current result');
    await expect(summary).toHaveText('1 users · showing 1–1 · page 1 of 1');
    await expect(count).toHaveText('1');
    await expect(all).toBeEnabled();
    older();
    await expect.poll(() => page.evaluate(() => window.fixtureListSettled)).toBe(2);
    await expect(table).not.toContainText('Older result');
    await expect(table).toContainText('Current result');
    await expect(bar).toBeHidden();

    // Two refreshes overlap. Only the newer error and global summary are shown.
    await page.locator('#ucRefreshBtn').click();
    await expect.poll(() => state.requests.length).toBe(4);
    await expect(summary).toHaveText('Loading users…');
    await expect(page.locator('#ucSummaryGrid')).toContainText('Loading account summary');
    await page.locator('#ucRefreshBtn').click();
    await expect(summary).toHaveText('Users unavailable.');
    await expect(table).not.toContainText('Current result');
    await expect(count).toHaveText('—');
    await expect(all).toBeDisabled();
    await expect(bar).toBeHidden();
    await expect(search).toHaveValue('current');
    await expect(role).toHaveValue('supplier');
    await expect(page.locator('#ucSummaryGrid .uc-summary-card__value').first()).toHaveText('7');
    olderFailure();
    olderSummary();
    await expect.poll(() => page.evaluate(() => window.fixtureListSettled)).toBe(4);
    await expect.poll(() => page.evaluate(() => window.fixtureSummarySettled)).toBe(2);
    await expect(summary).toHaveText('Users unavailable.');
    await expect(page.locator('#ucSummaryGrid .uc-summary-card__value').first()).toHaveText('7');
    await table.getByRole('button', { name: 'Retry' }).focus();
    await page.keyboard.press('Enter');
    await expect(table).toContainText('Recovered current');
    await expect(count).toHaveText('1');
    await page.getByLabel('Select Recovered current').check();
    await expect(bar).toBeVisible();

    await page.locator('#ucRefreshBtn').click();
    await expect(summary).toHaveText('Users unavailable.');
    await expect(table).not.toContainText('No users match');
    await expect(bar).toBeHidden();
    await expect(all).toBeDisabled();
    await table.getByRole('button', { name: 'Retry' }).click();
    await expect(table).toContainText('No users match the current filters');
    await expect(count).toHaveText('0');
    await expect(all).toBeDisabled();
    await expect(page.locator('#ucCurrentPage')).toHaveText('1');
    await expect(page.locator('#ucTotalPages')).toHaveText('1');
    expect(state.requests).toEqual([
      { search: null, role: null, page: '1', limit: '25' },
      { search: 'older', role: null, page: '1', limit: '25' },
      ...Array(6).fill({ search: 'current', role: 'supplier', page: '1', limit: '25' }),
    ]);
    expect(state.unexpected).toEqual([]);
  });
}

test('A server-clamped Users Centre page updates pagination and URL from the same confirmed result', async ({ page, baseURL }) => {
  const state = await fixture(page, baseURL);
  state.plan(1, result([user('last', 'Last page record')], 26, 2));
  state.plan(2, result([user('clamped', 'Clamped first record')], 1, 1));
  await state.open(2);
  await expect(page.locator('#ucCurrentPage')).toHaveText('2');
  await expect(page.locator('#ucTotalPages')).toHaveText('2');
  await expect(page.locator('#ucPrevPage')).toBeEnabled();
  await page.locator('#ucRefreshBtn').click();
  await expect(page.locator('#ucTableBody')).toContainText('Clamped first record');
  await expect(page.locator('#ucCurrentPage')).toHaveText('1');
  await expect(page.locator('#ucTotalPages')).toHaveText('1');
  await expect(page.locator('#ucTotalCount')).toHaveText('1');
  await expect(page.locator('#ucPrevPage')).toBeDisabled();
  await expect(page).toHaveURL(/\/admin-users\?limit=25$/);
  expect(state.requests.map(request => request.page)).toEqual(['2', '2']);
  expect(state.unexpected).toEqual([]);
});

test('well-shaped rows inconsistent with the confirmed filters are not selectable', async ({ page, baseURL }) => {
  const state = await fixture(page, baseURL);
  const correct = {
    ...user('matched', 'Matched trade', 'supplier'),
    signupMethod: 'google',
    verificationMethod: 'google',
    accountIssues: ['supplier_profile_missing'],
  };
  const noMatch = { ...correct, name: 'Different trade', email: 'different@example.invalid' };
  state.plan(1, result([user('initial', 'Initial person')]));
  state.plan(2, result([{ ...correct, role: 'customer' }]));
  state.plan(3, result([correct]));
  state.plan(4, result([{ ...correct, signupMethod: 'email_password' }]));
  state.plan(5, result([correct]));
  state.plan(6, result([{ ...correct, verificationMethod: 'pending' }]));
  state.plan(7, result([correct]));
  state.plan(8, result([{ ...correct, accountIssues: [] }]));
  state.plan(9, result([correct]));
  state.plan(10, result([noMatch]));
  state.plan(11, result([correct]));
  await state.open();
  const table = page.locator('#ucTableBody');
  const summary = page.locator('#ucUserSummary');
  const expectRejectedThenRecovered = async () => {
    await expect(summary).toHaveText('Users unavailable.');
    await expect(table.locator('.uc-user-checkbox')).toHaveCount(0);
    await expect(page.locator('#ucSelectAll')).toBeDisabled();
    await expect(page.locator('#ucBulkActionsBar')).toBeHidden();
    await table.getByRole('button', { name: 'Retry' }).click();
    await expect(table).toContainText('Matched trade');
    await expect(page.locator('#ucSelectAll')).toBeEnabled();
  };
  await page.locator('#ucRoleFilter').selectOption('supplier');
  await expectRejectedThenRecovered();
  await page.locator('#ucSignupFilter').selectOption('google');
  await expectRejectedThenRecovered();
  await page.locator('#ucVerifFilter').selectOption('google');
  await expectRejectedThenRecovered();
  await page.locator('#ucIssueFilter').selectOption('supplier_profile_missing');
  await expectRejectedThenRecovered();
  await page.locator('#ucSearch').fill('  MATCHED  ');
  await expectRejectedThenRecovered();
  expect(state.requests).toHaveLength(11);
  expect(state.unexpected).toEqual([]);
});
