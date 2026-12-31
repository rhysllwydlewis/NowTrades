import { test, expect } from '@playwright/test';

const account = { id: 'buyer-1', role: 'customer', verified: true };
const api = '/api/v1/notifications';
const notification = (id, isRead) => ({
  id,
  _id: 'db-' + id,
  isRead,
  title: 'Notification ' + id,
  message: 'A project update',
  createdAt: '2027-01-12T09:00:00.000Z',
  actionUrl: '/dashboard/customer',
});

async function setup(page, baseURL) {
  const origin = new URL(baseURL).origin;
  await page.context().addCookies([
    { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    { name: 'test_auth', value: 'owner', url: origin },
  ]);
  await page.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  await page.route('**/api/**', route => {
    const endpoint = new URL(route.request().url()).pathname;
    if (endpoint.endsWith('/auth/me')) {
      return route.fulfill({ json: { user: account } });
    }
    if (endpoint.endsWith('/csrf-token')) {
      return route.fulfill({ json: { csrfToken: 'synthetic-token' } });
    }
    return route.fulfill({ json: { user: account, count: 0, notifications: [] } });
  });
}

test('read and unread filters page actual persisted IDs; scoped mutations refresh authoritative offsets', async ({
  page,
  baseURL,
}) => {
  await setup(page, baseURL);
  let rows = [
    notification('unread', false),
    ...Array.from({ length: 53 }, (_, index) => notification('read-' + index, true)),
  ];
  const mutations = [];
  const listQueries = [];
  await page.route(
    url => url.pathname === api || url.pathname.startsWith(api + '/'),
    async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (!req.headers()['x-notification-account']) {
        // Shared navbar has a separate ordinary inbox/badge request.
        return route.fulfill({ json: { notifications: [], count: 0, unreadCount: 0 } });
      }
      expect(req.headers()['x-notification-account']).toBe(account.id);
      if (req.method() === 'GET') {
        listQueries.push(url.search);
        const start = Number(url.searchParams.get('skip') || 0);
        const limit = Number(url.searchParams.get('limit') || 50);
        const filtered = rows.filter(row =>
          url.searchParams.get('readOnly') === 'true'
            ? row.isRead
            : url.searchParams.get('unreadOnly') === 'true'
              ? !row.isRead
              : true
        );
        return route.fulfill({
          json: {
            notifications: filtered.slice(start, start + limit),
            unreadCount: rows.filter(row => !row.isRead).length,
            pagination: { total: filtered.length, hasMore: start + limit < filtered.length },
          },
        });
      }
      mutations.push([req.method(), url.pathname]);
      expect(req.headers()['x-csrf-token']).toBeTruthy();
      if (url.pathname === api + '/unread/read') {
        rows.find(row => row.id === 'unread').isRead = true;
      } else if (url.pathname === api + '/read-52') {
        rows = rows.filter(row => row.id !== 'read-52');
      } else if (url.pathname === api && req.method() === 'DELETE') {
        rows = [];
      } else {
        throw Error('Unexpected mutation: ' + url.pathname);
      }
      return route.fulfill({ json: { success: true, message: 'Confirmed update' } });
    }
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/notifications');
  const list = page.locator('#notifications-container');
  await expect(list.locator('[data-id="unread"]')).toBeVisible();
  await page.getByRole('button', { name: 'Show read notifications' }).click();
  await expect(list.locator('.notification-item')).toHaveCount(50);
  await expect(list.locator('[data-id="unread"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(list.locator('.notification-item')).toHaveCount(53);
  expect(
    listQueries.some(query => query.includes('readOnly=true') && query.includes('skip=50'))
  ).toBe(true);
  await list
    .locator('[data-id="read-52"]')
    .getByRole('button', { name: 'Delete notification' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Confirm action' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(list.locator('.notification-item')).toHaveCount(50);
  expect(mutations[0]).toEqual(['DELETE', api + '/read-52']);

  await page.getByRole('button', { name: 'Show unread notifications' }).click();
  await list.getByRole('button', { name: 'Mark as read' }).click();
  await expect(list.getByText('No unread notifications')).toBeVisible();
  expect(mutations[1]).toEqual(['PUT', api + '/unread/read']);
  await expect(page.getByRole('button', { name: 'Delete all notifications' })).toBeEnabled();
  await page.getByRole('button', { name: 'Delete all notifications' }).click();
  await expect(dialog).toContainText('outside the current filter');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(rows).toHaveLength(53);
  await page.getByRole('button', { name: 'Delete all notifications' }).click();
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(() => rows.length).toBe(0);
  expect(mutations[2]).toEqual(['DELETE', api]);
  await expect(page.getByRole('button', { name: 'Show unread notifications' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('late filtered responses cannot overwrite current view and account switching clears the old inbox', async ({
  page,
  baseURL,
}) => {
  await setup(page, baseURL);
  let respondRead;
  let holdRead = false;
  let writes = 0;
  const gate = new Promise(resolve => {
    respondRead = resolve;
  });
  await page.route(
    url => url.pathname === api || url.pathname.startsWith(api + '/'),
    async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (!req.headers()['x-notification-account']) {
        return route.fulfill({ json: { notifications: [], unreadCount: 0, count: 0 } });
      }
      if (req.method() !== 'GET') {
        writes++;
        return route.fulfill({ status: 409, json: { code: 'SESSION_CHANGED' } });
      }
      if (url.searchParams.get('readOnly') === 'true') {
        holdRead = true;
        await gate;
        try {
          await route.fulfill({
            json: {
              notifications: [notification('late-read', true)],
              unreadCount: 1,
              pagination: { hasMore: false },
            },
          });
        } catch (_) {
          /* aborted */
        }
        return;
      }
      return route.fulfill({
        json: {
          notifications: [notification('current-unread', false)],
          unreadCount: 1,
          pagination: { hasMore: false },
        },
      });
    }
  );
  await page.goto('/notifications');
  const list = page.locator('#notifications-container');
  await expect(list.locator('[data-id="current-unread"]')).toBeVisible();
  await page.getByRole('button', { name: 'Show read notifications' }).click();
  await expect.poll(() => holdRead).toBe(true);
  await page.getByRole('button', { name: 'Show unread notifications' }).click();
  await expect(list.locator('[data-id="current-unread"]')).toBeVisible();
  respondRead();
  await expect(list.locator('[data-id="late-read"]')).toHaveCount(0);
  await list.getByRole('button', { name: 'Mark as read' }).click();
  await expect(page.locator('#notifications-error-message')).toContainText('account changed');
  await expect(list.locator('.notification-item')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete all notifications' })).toBeDisabled();
  expect(writes).toBe(1);
});

test('confirmed logout in a second actual tab closes the private confirmation and clears the original inbox without a write', async ({
  page,
  baseURL,
  context,
}) => {
  await setup(page, baseURL);
  let writes = 0;
  await page.route(
    url => url.pathname === api || url.pathname.startsWith(api + '/'),
    route => {
      const req = route.request();
      if (!req.headers()['x-notification-account']) {
        return route.fulfill({ json: { notifications: [], unreadCount: 0, count: 0 } });
      }
      if (req.method() !== 'GET') {
        writes++;
        return route.fulfill({ json: { success: true } });
      }
      return route.fulfill({
        json: {
          notifications: [notification('private-old-row', false)],
          unreadCount: 1,
          pagination: { hasMore: false },
        },
      });
    }
  );
  await page.goto('/notifications');
  const list = page.locator('#notifications-container');
  await expect(list.locator('[data-id="private-old-row"]')).toBeVisible();
  await page.getByRole('button', { name: 'Delete all notifications' }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm action' });
  await expect(dialog).toBeVisible();
  const other = await context.newPage();
  await other.goto(baseURL + '/api/health');
  await other.evaluate(() => localStorage.setItem('eventflow_logout', String(Date.now())));
  await expect(dialog).toBeHidden();
  await expect(list.locator('.notification-item')).toHaveCount(0);
  await expect(page.locator('#notifications-error-message')).toContainText('account changed');
  await expect(page.getByRole('button', { name: 'Delete all notifications' })).toBeDisabled();
  expect(writes).toBe(0);
  await other.close();
});

test('inbox controls stay readable and reachable from phone to desktop', async ({
  page,
  baseURL,
}) => {
  await setup(page, baseURL);
  await page.route(
    url => url.pathname === api,
    route =>
      route.fulfill({
        json: {
          notifications: [notification('estimate', false), notification('receipt', true)],
          unreadCount: 1,
          pagination: { total: 2, hasMore: false },
        },
      })
  );
  await page.setViewportSize({ width: 320, height: 840 });
  await page.goto('/notifications', { waitUntil: 'domcontentloaded' });
  const inbox = page.locator('.notifications-page');
  const entry = inbox.getByRole('article', { name: 'Unread notification', exact: true });
  await expect(
    entry.getByRole('link', { name: 'Notification estimate' })
  ).toHaveAccessibleDescription('A project update');
  await expect(inbox.getByRole('article', { name: 'Read notification', exact: true })).toHaveCount(
    1
  );
  // Checking the accessible name alone missed a renderer that erased the visible label.
  const markAll = inbox.getByRole('button', { name: 'Mark all notifications as read' });
  const preferences = inbox.getByRole('link', { name: 'Preferences' });
  await expect(preferences).toHaveAttribute('href', '/settings#notifications-card');
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 840 });
    await expect(markAll).toBeVisible();
    await expect(markAll).toHaveText('Mark all as read');
    const targetSizes = await inbox
      .locator('.notifications-toolbar button, .notification-item-actions button')
      .evaluateAll(controls =>
        controls.map(control => {
          const rect = control.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        })
      );
    expect(targetSizes.every(size => size.width >= 44 && size.height >= 44)).toBe(true);
    if (width <= 390) {
      const date = await entry.locator('time').boundingBox();
      const actions = await entry.locator('.notification-item-actions').boundingBox();
      expect(date.x + date.width).toBeLessThanOrEqual(actions.x);
      expect(date.y + date.height / 2).toBeGreaterThanOrEqual(actions.y);
      expect(date.y + date.height / 2).toBeLessThanOrEqual(actions.y + actions.height);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
  }
  await page.setViewportSize({ width: 320, height: 840 });
  await page.evaluate(() =>
    document.documentElement.style.setProperty('font-size', '200%', 'important')
  );
  expect(await inbox.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const lines = locator =>
    locator.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top))).size;
    });
  expect(await lines(inbox.getByRole('button', { name: 'Show unread notifications' }))).toBe(1);
  expect(await lines(entry.locator('time'))).toBeLessThanOrEqual(3);
  await preferences.click();
  await expect(page).toHaveURL(/\/settings#notifications-card$/);
  await expect(page.locator('#notifications-card')).toContainText('Notification preferences');
});
