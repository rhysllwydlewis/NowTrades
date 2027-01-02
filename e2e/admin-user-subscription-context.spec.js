import { test, expect } from '@playwright/test';

// Real page markup, Users Centre controller, and confirmation dialog; only fixture
// responses. No staff session, provider, backend mutation, or network is required.
const origin = 'https://admin-users-fixture.test';
const users = ['Amber', 'Blake'].map(name => ({
  id: name.toLowerCase(),
  name,
  email: `${name.toLowerCase()}@example.test`,
  role: 'supplier',
}));
const scripts = ['/assets/js/admin-shared.js', '/assets/js/pages/admin-users-init.js'];
const rowButton = (page, id) => page.locator(`[data-manage-subscription="${id}"]`);
const manager = page => page.getByRole('dialog', { name: 'Manage Subscription' });
const reason = page => page.getByLabel('Reason / Notes');

async function fixture(page, respond, listUsers = () => users) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      return route.abort();
    }
    const path = url.pathname;
    if (path === '/admin-users') {
      return route.fulfill({ contentType: 'text/html', path: 'public/admin-users.html' });
    }
    if (scripts.includes(path) || (path.startsWith('/assets/css/') && path.endsWith('.css'))) {
      return route.fulfill({ path: `public${path}` });
    }
    if (path === '/api/admin/users/list') {
      return route.fulfill({ json: { items: listUsers(), total: 2, pages: 1, page: 1, limit: 50 } });
    }
    if (path.startsWith('/api/admin/users/') && path !== '/api/admin/users/summary') {
      return respond(route, path);
    }
    if (path.startsWith('/api/')) {
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${origin}/admin-users`);
  await expect(rowButton(page, 'amber')).toBeVisible();
}

for (const lateStatus of [200, 503]) {
  test(`late history (${lateStatus}) and a previous account's note never reach the next account`, async ({
    page,
  }) => {
    let sendLate;
    const late = new Promise(resolve => {
      sendLate = resolve;
    });
    await fixture(page, async (route, path) => {
      if (path === '/api/admin/users/amber/subscription-history') {
        await late;
        return route.fulfill({
          status: lateStatus,
          json: { history: [{ reason: 'Amber history' }] },
        });
      }
      return route.fulfill({ json: { history: [{ reason: 'Blake history' }] } });
    });
    const a = rowButton(page, 'amber');
    const b = rowButton(page, 'blake');
    await a.focus();
    await page.keyboard.press('Enter');
    await reason(page).fill('Amber note');
    await page.keyboard.press('Escape');
    await expect(a).toBeFocused();
    await b.click();
    await expect(reason(page)).toHaveValue('');
    await expect(page.locator('#subscriptionHistory')).toContainText('Blake history');
    const delivered = page.waitForResponse(response =>
      response.url().endsWith('/amber/subscription-history')
    );
    sendLate();
    const response = await delivered;
    await response.finished();
    await page.evaluate(
      () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    await expect(page.locator('#subscriptionHistory')).toContainText('Blake history');
    await expect(page.locator('#subscriptionHistory')).not.toContainText('Amber history');
    await expect(page.getByRole('button', { name: 'Close subscription modal' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('button', { name: 'Remove Current Subscription' })).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await expect(b).toBeFocused();
  });
}

test('a named confirmation guards a grant; rejected changes keep the note for an explicit retry', async ({
  page,
}) => {
  const writes = [];
  await fixture(page, async (route, path) => {
    if (route.request().method() === 'POST') {
      writes.push({ path, payload: route.request().postDataJSON() });
      return route.fulfill(
        writes.length === 1 ? { status: 503, json: { error: 'Not saved' } } : { json: { ok: true } }
      );
    }
    return route.fulfill({ json: { history: [] } });
  });
  await rowButton(page, 'blake').click();
  await page.getByLabel('Tier', { exact: true }).selectOption('pro');
  await page.getByLabel('Duration').selectOption('30d');
  await reason(page).fill('Blake only');
  const submit = manager(page).getByRole('button', { name: 'Grant Subscription' });
  const confirmation = page.getByRole('dialog', { name: 'Grant subscription?' });
  await submit.click();
  await expect(confirmation).toContainText('blake@example.test');
  await page.keyboard.press('Escape');
  await expect(manager(page)).toBeVisible();
  expect(writes).toHaveLength(0);
  for (const attempt of [1, 2]) {
    await submit.click();
    await confirmation.getByRole('button', { name: 'Grant subscription' }).click();
    await expect.poll(() => writes.length).toBe(attempt);
    if (attempt === 1) {
      await expect(reason(page)).toHaveValue('Blake only');
      await expect(submit).toBeEnabled();
      await expect(page.getByText(/Subscription change for Blake.*Not saved/)).toBeVisible();
    }
  }
  await expect(manager(page)).toHaveCount(0);
  await expect(rowButton(page, 'blake')).toBeFocused();
  expect(writes).toEqual(
    Array(2).fill({
      path: '/api/admin/users/blake/subscription',
      payload: { tier: 'pro', duration: '30d', reason: 'Blake only' },
    })
  );
});

test('closing during a confirmed change never closes or clears the next account', async ({
  page,
}) => {
  let releaseWrite;
  const pending = new Promise(resolve => {
    releaseWrite = resolve;
  });
  const writes = [];
  await fixture(page, async (route, path) => {
    if (route.request().method() === 'DELETE') {
      writes.push({ path, reason: route.request().postDataJSON().reason });
      await pending;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { history: [] } });
  });
  await rowButton(page, 'amber').click();
  await reason(page).fill('Amber only');
  await manager(page).getByRole('button', { name: 'Remove Current Subscription' }).click();
  const confirm = page.getByRole('dialog', { name: 'Remove subscription?' });
  await expect(confirm).toContainText('amber@example.test');
  await confirm.getByRole('button', { name: 'Remove subscription' }).click();
  await expect.poll(() => writes.length).toBe(1);
  await expect(
    manager(page).getByRole('button', { name: 'Remove Current Subscription' })
  ).toBeDisabled();
  await manager(page).getByRole('button', { name: 'Cancel' }).click();
  await rowButton(page, 'blake').click();
  await expect(reason(page)).toHaveValue('');
  await reason(page).fill('Blake draft');
  const refreshed = page.waitForResponse(response =>
    response.url().includes('/api/admin/users/list?')
  );
  releaseWrite();
  await (await refreshed).finished();
  await expect(manager(page)).toBeVisible();
  await expect(manager(page)).toContainText('blake@example.test');
  await expect(reason(page)).toHaveValue('Blake draft');
  expect(writes).toEqual([{ path: '/api/admin/users/amber/subscription', reason: 'Amber only' }]);
});

test('same account cannot reopen with stale entitlements during a pending grant', async ({
  page,
}) => {
  let release;
  let persisted = false;
  const delay = new Promise(resolve => {
    release = resolve;
  });
  await fixture(
    page,
    async (route, path) => {
      if (path === '/api/admin/users/amber/subscription') {
        await delay;
        persisted = true;
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({
        json: { history: persisted ? [{ tier: 'pro', reason: 'New grant fixture' }] : [] },
      });
    },
    () =>
      users.map(user =>
        persisted && user.id === 'amber'
          ? { ...user, subscription: { tier: 'pro', status: 'active' } }
          : user
      )
  );
  const opener = rowButton(page, 'amber');
  await opener.click();
  await page.getByLabel('Tier', { exact: true }).selectOption('pro');
  await page.getByLabel('Duration').selectOption('30d');
  await manager(page).getByRole('button', { name: 'Grant Subscription' }).click();
  const posted = page.waitForRequest(request => request.url().endsWith('/amber/subscription'));
  await page
    .getByRole('dialog', { name: 'Grant subscription?' })
    .getByRole('button', { name: 'Grant subscription' })
    .click();
  await posted;
  await manager(page).getByRole('button', { name: 'Cancel' }).click();
  await opener.click();
  await expect(manager(page)).toHaveCount(0);
  release();
  await expect(page.getByRole('row').filter({ has: opener })).toContainText('Pro');
  await opener.click();
  await expect(page.locator('#currentSubscriptionStatus')).toContainText('Pro');
  await expect(page.locator('#subscriptionHistory')).toContainText('New grant fixture');
  await expect(reason(page)).toHaveValue('');
});
