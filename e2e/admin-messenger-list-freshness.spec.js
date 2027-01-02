import { expect, test } from '@playwright/test';

const endpoint = '/api/v4/messenger/admin/conversations';
const rows = (label, count = 1) =>
  Array.from({ length: count }, (_, index) => ({
    _id: String(index + 1).padStart(24, '0'),
    participants: [{ displayName: `${label} ${index + 1}` }],
    type: 'direct',
    displayStatus: 'active',
    lastMessage: { content: 'Synthetic message preview' },
    updatedAt: '2027-01-01T10:00:00Z',
  }));
const pageData = (label, total, count) => ({
  success: true,
  total,
  conversations: rows(label, count),
});

async function fixture(page, baseURL) {
  const origin = new URL(baseURL).origin;
  const requests = [];
  const unexpected = [];
  const plans = new Map();
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (request.method() !== 'GET' || url.pathname.endsWith('/read')) {
      unexpected.push(url.pathname);
      return route.abort();
    }
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: {
          user: { id: 'fixture-admin', name: 'Fixture Admin', role: 'admin', verified: true },
        },
      });
    if (url.pathname === endpoint) {
      requests.push({
        search: url.searchParams.get('search'),
        status: url.searchParams.get('status'),
        skip: url.searchParams.get('skip'),
      });
      const plan = plans.get(requests.length);
      if (!plan) return route.fulfill({ status: 503, json: { error: 'Unplanned fixture read' } });
      await plan.promise;
      return route.fulfill({ status: plan.status, json: plan.payload });
    }
    return route.fulfill({ json: { success: true, ok: true, items: [], counts: {} } });
  });
  const plan = (number, payload, status = 200, hold = false) => {
    let release;
    const promise = new Promise(resolve => {
      release = resolve;
    });
    plans.set(number, { promise, status, payload });
    if (!hold) release();
    return release;
  };
  const open = async () => {
    await page.goto('/admin-messenger');
    await expect(page.locator('#conversationsTable')).toHaveAttribute('aria-busy', 'false');
    await page.evaluate(() => {
      const originalApi = window.AdminShared.api.bind(window.AdminShared);
      window.fixtureSettled = 0;
      window.AdminShared.api = async (...args) => {
        try {
          return await originalApi(...args);
        } finally {
          if (args[0].startsWith('/api/v4/messenger/admin/conversations?'))
            setTimeout(() => {
              window.fixtureSettled++;
            }, 0);
        }
      };
    });
  };
  const settled = count =>
    expect.poll(() => page.evaluate(() => window.fixtureSettled)).toBe(count);
  return { requests, unexpected, plan, open, settled };
}

for (const width of [320, 1440]) {
  test(`Staff searches and refresh use only the current conversation page at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const state = await fixture(page, baseURL);
    state.plan(1, pageData('Initial', 23, 20));
    const oldPage = state.plan(2, pageData('Old page', 23, 3), 200, true);
    const oldSearch = state.plan(3, { error: 'Synthetic older failure' }, 503, true);
    state.plan(4, pageData('Current filtered', 1, 1));
    const failure = state.plan(5, { error: 'Synthetic refresh failure' }, 503, true);
    state.plan(6, pageData('Retried current', 2, 2));
    state.plan(7, { success: true, conversations: [], total: '0' });
    state.plan(8, pageData('Empty', 0, 0));
    await state.open();

    const summary = page.locator('#resultsSummary');
    const body = page.locator('#conversationsBody');
    const pageInfo = page.locator('#pageInfo');
    const prev = page.locator('#prevPageBtn');
    const next = page.locator('#nextPageBtn');
    const search = page.locator('#messengerSearch');
    const filter = page.locator('#statusFilter');
    await expect(summary).toHaveText('Showing 1–20 of 23 conversations');
    await expect(pageInfo).toHaveText('Page 1 of 2');
    await next.click();
    await expect(summary).toHaveText('Loading conversations…');
    await expect(pageInfo).toHaveText('Loading…');
    await expect(body).not.toContainText('Initial');
    await expect(prev).toBeDisabled();
    await expect(next).toBeDisabled();
    await expect.poll(() => state.requests.length).toBe(2);
    await next.dispatchEvent('click');
    await search.fill('older request');
    await search.press('Enter');
    await expect.poll(() => state.requests.length).toBe(3);
    await search.fill('current request');
    await filter.selectOption('archived');
    await expect(summary).toHaveText('Showing 1–1 of 1 conversations');
    await expect(body).toContainText('Current filtered');
    await expect(pageInfo).toHaveText('Page 1 of 1');
    await expect(next).toBeDisabled();
    oldSearch();
    oldPage();
    await state.settled(3);
    await expect(body).toContainText('Current filtered');
    await expect(body).not.toContainText('Old page');
    await expect(summary).toHaveText('Showing 1–1 of 1 conversations');

    // Actual navbar refresh invokes one current-list read, not a reload.
    await page.locator('#navRefreshBtn').click();
    await expect.poll(() => state.requests.length).toBe(5);
    await expect(summary).toHaveText('Loading conversations…');
    await expect(body).not.toContainText('Current filtered');
    failure();
    await expect(summary).toHaveText('Conversations unavailable.');
    await expect(summary).toHaveAttribute('role', 'status');
    await expect(pageInfo).toHaveText('Unavailable');
    await expect(prev).toBeDisabled();
    await expect(next).toBeDisabled();
    await expect(search).toHaveValue('current request');
    await expect(filter).toHaveValue('archived');
    await body.getByRole('button', { name: 'Retry' }).focus();
    await page.keyboard.press('Enter');
    await expect(body).toContainText('Retried current');
    await expect(summary).toHaveText('Showing 1–2 of 2 conversations');

    // Malformed evidence is unavailable, not a genuine zero.
    await page.locator('#navRefreshBtn').click();
    await expect(summary).toHaveText('Conversations unavailable.');
    await expect(body).not.toContainText('No conversations found');
    await expect(body).not.toContainText('Retried current');
    await body.getByRole('button', { name: 'Retry' }).click();
    await expect(summary).toHaveText('No conversations found.');
    await expect(pageInfo).toHaveText('Page 1 of 1');
    await expect(prev).toBeDisabled();
    await expect(next).toBeDisabled();
    expect(state.requests).toEqual([
      { search: null, status: null, skip: '0' },
      { search: null, status: null, skip: '20' },
      { search: 'older request', status: null, skip: '0' },
      ...Array(5).fill({ search: 'current request', status: 'archived', skip: '0' }),
    ]);
    expect(state.unexpected).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(2);
  });
}

test('A shrinking conversation list re-reads its current last page, without a false empty result', async ({
  page,
  baseURL,
}) => {
  const state = await fixture(page, baseURL);
  state.plan(1, pageData('First', 21, 20));
  state.plan(2, pageData('Last', 21, 1));
  state.plan(3, pageData('Out of range', 12, 0));
  state.plan(4, pageData('Clamped', 12, 12));
  await state.open();
  await page.locator('#nextPageBtn').click();
  await expect(page.locator('#resultsSummary')).toHaveText('Showing 21–21 of 21 conversations');
  await page.locator('#navRefreshBtn').click();
  await expect(page.locator('#resultsSummary')).toHaveText('Showing 1–12 of 12 conversations');
  await expect(page.locator('#pageInfo')).toHaveText('Page 1 of 1');
  await expect(page.locator('#conversationsBody')).toContainText('Clamped');
  await expect(page.locator('#prevPageBtn')).toBeDisabled();
  await expect(page.locator('#nextPageBtn')).toBeDisabled();
  expect(state.requests.map(request => request.skip)).toEqual(['0', '20', '20', '0']);
  expect(state.unexpected).toEqual([]);
});

test('Malformed current conversation identities are unavailable and absent status is not reported as active', async ({
  page,
  baseURL,
}) => {
  const state = await fixture(page, baseURL);
  state.plan(1, pageData('Initial', 1, 1));
  state.plan(2, { success: true, total: 1, conversations: [{}] });
  const unknown = rows('Status unknown', 1)[0];
  delete unknown.displayStatus;
  state.plan(3, { success: true, total: 1, conversations: [unknown] });
  const duplicate = rows('Duplicate', 1)[0];
  state.plan(4, { success: true, total: 2, conversations: [duplicate, duplicate] });
  state.plan(5, pageData('Recovered', 2, 2));
  await state.open();
  const summary = page.locator('#resultsSummary');
  const body = page.locator('#conversationsBody');
  await expect(summary).toHaveText('Showing 1–1 of 1 conversations');
  await page.locator('#navRefreshBtn').click();
  await expect(summary).toHaveText('Conversations unavailable.');
  await expect(page.locator('#pageInfo')).toHaveText('Unavailable');
  await expect(body.locator('.admin-messenger-row')).toHaveCount(0);
  await body.getByRole('button', { name: 'Retry' }).click();
  await expect(body).toContainText('Status unknown');
  await expect(body.locator('.admin-messenger-status-badge')).toHaveText('Unknown');
  await page.locator('#navRefreshBtn').click();
  await expect(summary).toHaveText('Conversations unavailable.');
  await expect(body.locator('.admin-messenger-row')).toHaveCount(0);
  await body.getByRole('button', { name: 'Retry' }).click();
  await expect(summary).toHaveText('Showing 1–2 of 2 conversations');
  await expect(body).toContainText('Recovered');
  expect(state.unexpected).toEqual([]);
});

test('A transient list/count disagreement re-reads the current query once, then stops on persistent mismatch', async ({
  page,
  baseURL,
}) => {
  const state = await fixture(page, baseURL);
  state.plan(1, pageData('Initial', 1, 1));
  state.plan(2, pageData('First inconsistent', 2, 1));
  const recovery = state.plan(3, pageData('Confirmed current', 2, 2), 200, true);
  state.plan(4, pageData('Second inconsistent', 3, 2));
  state.plan(5, pageData('Still inconsistent', 3, 2));
  state.plan(6, pageData('Manual recovery', 3, 3));
  await state.open();
  const summary = page.locator('#resultsSummary');
  const body = page.locator('#conversationsBody');
  await page.locator('#messengerSearch').fill('specific filter');
  await page.locator('#statusFilter').selectOption('archived');
  await expect.poll(() => state.requests.length).toBe(3);
  await expect(summary).toHaveText('Loading conversations…');
  await expect(body.locator('.admin-messenger-row')).toHaveCount(0);
  await expect(page.locator('#nextPageBtn')).toBeDisabled();
  recovery();
  await expect(summary).toHaveText('Showing 1–2 of 2 conversations');
  await expect(body).toContainText('Confirmed current');
  await page.locator('#navRefreshBtn').click();
  await expect(summary).toHaveText('Conversations unavailable.');
  await expect(body.locator('.admin-messenger-row')).toHaveCount(0);
  expect(state.requests.length).toBe(5);
  await body.getByRole('button', { name: 'Retry' }).click();
  await expect(summary).toHaveText('Showing 1–3 of 3 conversations');
  await expect(body).toContainText('Manual recovery');
  expect(state.requests.slice(1)).toEqual(
    Array(5).fill({ search: 'specific filter', status: 'archived', skip: '0' })
  );
  expect(state.unexpected).toEqual([]);
});

test('A superseded reconciliation cannot publish old rows or initiate another request', async ({
  page,
  baseURL,
}) => {
  const state = await fixture(page, baseURL);
  state.plan(1, pageData('Initial', 1, 1));
  state.plan(2, pageData('Old inconsistent', 2, 1));
  const oldRecovery = state.plan(3, pageData('Old reconciliation', 2, 1), 200, true);
  state.plan(4, pageData('New filtered', 1, 1));
  await state.open();
  const summary = page.locator('#resultsSummary');
  const body = page.locator('#conversationsBody');
  await page.locator('#messengerSearch').fill('old filter');
  await page.locator('#searchBtn').click();
  await expect.poll(() => state.requests.length).toBe(3);
  await page.locator('#messengerSearch').fill('new filter');
  await page.locator('#statusFilter').selectOption('closed');
  await expect(body).toContainText('New filtered');
  oldRecovery();
  await state.settled(3);
  await expect(summary).toHaveText('Showing 1–1 of 1 conversations');
  await expect(body).not.toContainText('Old reconciliation');
  expect(state.requests).toEqual([
    { search: null, status: null, skip: '0' },
    { search: 'old filter', status: null, skip: '0' },
    { search: 'old filter', status: null, skip: '0' },
    { search: 'new filter', status: 'closed', skip: '0' },
  ]);
  expect(state.unexpected).toEqual([]);
});
