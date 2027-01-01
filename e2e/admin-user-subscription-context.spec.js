import { test, expect } from '@playwright/test';

// Real markup/controllers, with inert account records and explicit simulated receipts.
const origin = 'https://admin-users-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/pages/admin-users-init.js',
  '/assets/js/pages/admin-user-detail-init.js',
];
const rowButton = (page, id) => page.locator(`[data-manage-subscription="${id}"]`);
const manager = page => page.getByRole('dialog', { name: 'Manage Subscription' });
const reason = page => page.getByLabel('Reason / Notes');
const stamp = '2027-01-01T12:00:00.000Z';
const expiry = '2027-02-01T12:00:00.000Z';

function makeUsers() {
  return ['Amber', 'Blake'].map(name => ({
    id: name.toLowerCase(),
    name,
    email: `${name.toLowerCase()}@example.test`,
    role: 'supplier',
    subscription: { tier: 'pro', status: 'active', receiptId: 'existing-' + name, endDate: expiry },
    subscriptionHistory: [],
    subscriptionView: {
      account:
        name === 'Amber'
          ? { tier: 'pro_plus', source: 'billing', state: 'active', expiresAt: expiry }
          : { tier: 'free', source: 'starter', state: 'active' },
      manual: { tier: 'pro', state: 'active', expiresAt: expiry },
    },
  }));
}

function simulateReceipt(user, method, payload) {
  const removing = method === 'DELETE';
  const tier = removing ? 'free' : payload.tier;
  const entry = {
    receiptId: `fixture-${user.id}-${user.subscriptionHistory.length + 1}`,
    tier,
    action: removing ? 'cancelled' : 'granted',
    reason: payload.reason,
    date: stamp,
    endDate: removing ? null : expiry,
  };
  user.subscription = {
    receiptId: entry.receiptId,
    tier,
    reason: payload.reason,
    status: removing ? 'cancelled' : 'active',
    grantedAt: entry.date,
    endDate: entry.endDate,
  };
  user.subscriptionHistory.push(entry);
  user.subscriptionView.manual = {
    tier,
    state: removing ? 'removed' : 'active',
    expiresAt: entry.endDate,
  };
  return {
    success: true,
    userId: user.id,
    subscription: user.subscription,
    receipt: { id: entry.receiptId, ...entry },
  };
}

async function fixture(page, respond = async () => null) {
  const records = makeUsers();
  const writes = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === '/admin-users')
      return route.fulfill({ contentType: 'text/html', path: 'public/admin-users.html' });
    if (scripts.includes(path) || (path.startsWith('/assets/css/') && path.endsWith('.css')))
      return route.fulfill({ path: `public${path}` });
    if (path === '/api/admin/users/list')
      return route.fulfill({ json: { items: records, total: 2, pages: 1, page: 1 } });
    const match = /^\/api\/admin\/users\/([^/]+)\/(detail|subscription-history|subscription)$/.exec(
      path
    );
    if (match) {
      const user = records.find(item => item.id === match[1]);
      const method = route.request().method();
      if (method === 'POST' || method === 'DELETE') {
        const payload = route.request().postDataJSON();
        writes.push({ path, method, payload });
        const custom = await respond({ path, method, user, payload, writes });
        if (custom) return route.fulfill(custom);
        return route.fulfill({ json: simulateReceipt(user, method, payload) });
      }
      const custom = await respond({ path, method, user, writes });
      if (custom) return route.fulfill(custom);
      if (match[2] === 'detail') return route.fulfill({ json: { ok: true, user } });
      return route.fulfill({ json: { success: true, history: user.subscriptionHistory } });
    }
    if (path.startsWith('/api/') && route.request().method() === 'GET')
      return route.fulfill({ json: {} });
    return route.abort();
  });
  await page.goto(origin + '/admin-users');
  await expect(rowButton(page, 'amber')).toBeVisible();
  return { records, writes };
}

async function open(page, id) {
  await rowButton(page, id).click();
  await expect(manager(page).getByRole('button', { name: 'Save Manual Grant' })).toBeEnabled();
}

async function chooseGrant(page) {
  await page.getByLabel('Tier', { exact: true }).selectOption('pro');
  await page.getByLabel('Duration').selectOption('30d');
}

for (const lateStatus of [200, 503]) {
  test(`late history (${lateStatus}) and previous account's draft never reach the next account`, async ({
    page,
  }) => {
    let sendLate;
    const late = new Promise(resolve => {
      sendLate = resolve;
    });
    await fixture(page, async ({ path }) => {
      if (path.endsWith('/amber/subscription-history')) {
        await late;
        return {
          status: lateStatus,
          json: { success: true, history: [{ reason: 'Amber history' }] },
        };
      }
      if (path.endsWith('/blake/subscription-history'))
        return { json: { success: true, history: [{ reason: 'Blake history' }] } };
      return null;
    });
    const a = rowButton(page, 'amber');
    const b = rowButton(page, 'blake');
    await open(page, 'amber');
    await reason(page).fill('Amber note');
    await page.keyboard.press('Escape');
    await expect(a).toBeFocused();
    await open(page, 'blake');
    await expect(reason(page)).toHaveValue('');
    await expect(page.locator('#subscriptionHistory')).toContainText('Blake history');
    const delivered = page.waitForResponse(response =>
      response.url().endsWith('/amber/subscription-history')
    );
    sendLate();
    await (await delivered).finished();
    await expect(page.locator('#subscriptionHistory')).not.toContainText('Amber history');
    await expect(page.getByRole('button', { name: 'Close subscription modal' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(
      page.getByRole('button', { name: 'Remove Manual Grant', exact: true })
    ).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await expect(b).toBeFocused();
  });
}

test('reviewed reason and named account survive refused grant; confirmed local record does not claim billing or access', async ({
  page,
}) => {
  const state = await fixture(page, async ({ method, writes }) => {
    if (method === 'POST' && writes.length === 1)
      return { status: 503, json: { error: 'Not saved' } };
    return null;
  });
  await open(page, 'blake');
  await chooseGrant(page);
  await reason(page).fill('Blake only');
  const button = manager(page).getByRole('button', { name: 'Save Manual Grant' });
  const confirmation = page.getByRole('dialog', { name: 'Save manual grant?' });
  await button.click();
  await expect(confirmation).toContainText('blake@example.test');
  await expect(confirmation).toContainText('Blake only');
  await page.keyboard.press('Escape');
  expect(state.writes).toHaveLength(0);
  for (const attempt of [1, 2]) {
    await button.click();
    await confirmation.getByRole('button', { name: 'Save manual grant' }).click();
    await expect.poll(() => state.writes.length).toBe(attempt);
    if (attempt === 1) {
      await expect(reason(page)).toHaveValue('Blake only');
      await expect(button).toBeEnabled();
      await expect(page.getByText(/Manual grant change for Blake.*Not saved/)).toBeVisible();
    }
  }
  await expect(manager(page)).toBeHidden();
  await expect(rowButton(page, 'blake')).toBeFocused();
  await open(page, 'blake');
  await expect(page.locator('#currentSubscriptionStatus')).toContainText(
    'Effective account plan: Starter'
  );
  await expect(page.locator('#currentSubscriptionStatus')).toContainText(
    'Stored manual grant: Pro'
  );
  await expect(page.locator('#subscriptionHistory')).toContainText('Blake only');
});

test('closing during a confirmed removal never closes or clears the next account', async ({
  page,
}) => {
  let release;
  const pending = new Promise(resolve => {
    release = resolve;
  });
  const state = await fixture(page, async ({ method }) => {
    if (method === 'DELETE') await pending;
    return null;
  });
  await open(page, 'amber');
  await reason(page).fill('Amber only');
  await manager(page).getByRole('button', { name: 'Remove Manual Grant', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Remove manual grant?' });
  await expect(confirm).toContainText('amber@example.test');
  await expect(confirm).toContainText('Amber only');
  await confirm.getByRole('button', { name: 'Remove manual grant' }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  await manager(page).getByRole('button', { name: 'Cancel' }).click();
  await open(page, 'blake');
  await reason(page).fill('Blake draft');
  const refreshed = page.waitForResponse(response =>
    response.url().includes('/api/admin/users/list?')
  );
  release();
  await (await refreshed).finished();
  await expect(manager(page)).toBeVisible();
  await expect(manager(page)).toContainText('blake@example.test');
  await expect(reason(page)).toHaveValue('Blake draft');
  expect(state.writes).toEqual([
    {
      path: '/api/admin/users/amber/subscription',
      method: 'DELETE',
      payload: { reason: 'Amber only' },
    },
  ]);
});

test('same account cannot reopen during a pending grant and the later receipt is visible', async ({
  page,
}) => {
  let release;
  const pending = new Promise(resolve => {
    release = resolve;
  });
  const state = await fixture(page, async ({ method }) => {
    if (method === 'POST') await pending;
    return null;
  });
  await open(page, 'amber');
  await chooseGrant(page);
  await reason(page).fill('New grant fixture');
  await manager(page).getByRole('button', { name: 'Save Manual Grant' }).click();
  await page
    .getByRole('dialog', { name: 'Save manual grant?' })
    .getByRole('button', { name: 'Save manual grant' })
    .click();
  await expect.poll(() => state.writes.length).toBe(1);
  await manager(page).getByRole('button', { name: 'Cancel' }).click();
  await rowButton(page, 'amber').click();
  await expect(manager(page)).toBeHidden();
  const refreshed = page.waitForResponse(response =>
    response.url().includes('/api/admin/users/list?')
  );
  release();
  await (await refreshed).finished();
  await open(page, 'amber');
  await expect(page.locator('#currentSubscriptionStatus')).toContainText('Pro Plus');
  await expect(page.locator('#subscriptionHistory')).toContainText('New grant fixture');
});

for (const viaDropdown of [false, true]) {
  test(`removal via ${viaDropdown ? 'tier selector' : 'direct button'} records the reviewed reason without claiming paid access is Free`, async ({
    page,
  }) => {
    const state = await fixture(page);
    await open(page, 'amber');
    if (viaDropdown) await page.getByLabel('Tier', { exact: true }).selectOption('free');
    else await reason(page).fill('Reviewed local removal');
    const expected = viaDropdown ? 'Manual admin removal' : 'Reviewed local removal';
    const target = viaDropdown
      ? manager(page).locator('#subscriptionForm button[type=submit]')
      : manager(page).locator('#removeSubscriptionBtn');
    await target.click();
    const confirmation = page.getByRole('dialog', { name: 'Remove manual grant?' });
    await expect(confirmation).toContainText(expected);
    await expect(confirmation).toContainText('Billing plans are unchanged');
    await confirmation.getByRole('button', { name: 'Remove manual grant' }).click();
    await expect(manager(page)).toBeHidden();
    expect(state.writes).toEqual([
      {
        path: '/api/admin/users/amber/subscription',
        method: 'DELETE',
        payload: { reason: expected },
      },
    ]);
    await open(page, 'amber');
    await expect(page.locator('#currentSubscriptionStatus')).toContainText(
      'Effective account plan: Pro Plus'
    );
    await expect(page.locator('#subscriptionHistory')).toContainText(expected);
    await expect(manager(page).locator('#removeSubscriptionBtn')).toBeDisabled();
  });
}

test('a refreshed account never restores an earlier history response or stale account status', async ({
  page,
}) => {
  let historyCalls = 0;
  let deliverOld;
  const oldHistory = new Promise(resolve => {
    deliverOld = resolve;
  });
  await fixture(page, async ({ path }) => {
    if (path.endsWith('/amber/subscription-history')) {
      historyCalls += 1;
      if (historyCalls === 1) {
        await oldHistory;
        return { json: { success: true, history: [{ reason: 'Earlier history' }] } };
      }
      return { json: { success: true, history: [{ reason: 'Refreshed history' }] } };
    }
    return null;
  });
  await open(page, 'amber');
  await expect.poll(() => historyCalls).toBe(1);
  await manager(page).getByRole('button', { name: 'Refresh status' }).click();
  await expect(manager(page)).toContainText('Refreshed history');
  deliverOld();
  await expect.poll(() => historyCalls).toBe(2);
  await expect(manager(page)).not.toContainText('Earlier history');
  await expect(manager(page)).toContainText('Refreshed history');
});

test('a mismatched stored status cannot be shown as a confirmed manual receipt', async ({
  page,
}) => {
  const fixtureState = await fixture(page, async ({ method, user, payload }) => {
    if (method === 'POST') {
      const response = simulateReceipt(user, method, payload);
      response.subscription.status = 'cancelled';
      return { json: response };
    }
    return null;
  });
  await open(page, 'amber');
  await chooseGrant(page);
  await reason(page).fill('Fixture reviewed reason');
  await manager(page).getByRole('button', { name: 'Save Manual Grant' }).click();
  await page
    .getByRole('dialog', { name: 'Save manual grant?' })
    .getByRole('button', { name: 'Save manual grant', exact: true })
    .click();
  await expect(page.getByText(/Manual grant change for Amber.*not confirmed/)).toBeVisible();
  await expect(manager(page)).toBeVisible();
  await expect(reason(page)).toHaveValue('Fixture reviewed reason');
  expect(fixtureState.writes).toHaveLength(1);
});

test('unavailable trade source never offers provisioning while confirmed missing source does', async ({
  page,
}) => {
  const records = makeUsers();
  records[0].subscriptionView.tradeGrantStatus = 'unavailable';
  records[0].supplierProfile = null;
  records[1].subscriptionView.tradeGrantStatus = 'confirmed';
  records[1].supplierProfile = null;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/admin-users')
      return route.fulfill({ path: 'public/admin-users.html', contentType: 'text/html' });
    if (url.pathname === '/admin-user-detail')
      return route.fulfill({ path: 'public/admin-user-detail.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname === '/api/admin/users/list')
      return route.fulfill({ json: { items: records, total: 2, pages: 1, page: 1 } });
    if (url.pathname === '/api/admin/users/amber') return route.fulfill({ json: records[0] });
    if (url.pathname === '/api/admin/users/blake') return route.fulfill({ json: records[1] });
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-users');
  await expect(rowButton(page, 'amber')).toBeVisible();
  await expect(page.locator('[data-provision-profile="amber"]')).toHaveCount(0);
  await expect(page.locator('[data-provision-profile="blake"]')).toBeVisible();
  await page.goto(origin + '/admin-user-detail?id=amber');
  await expect(page.locator('#userDetailsContainer')).toContainText(
    'Trade profile grant unavailable'
  );
  await expect(page.locator('#userDetailsContainer')).toContainText('Pro Plus');
  await expect(page.locator('#provisionProfileBtn')).toHaveCount(0);
  await page.goto(origin + '/admin-user-detail?id=blake');
  await expect(page.locator('#provisionProfileBtn')).toBeVisible();
});

test('a confirmed local downgrade is displayed without downgrading the effective paid plan', async ({
  page,
}) => {
  let changed = false;
  const state = await fixture(page, async ({ path, method, user, payload }) => {
    if (path.endsWith('/amber/detail') && !changed) {
      user.subscription.tier = 'pro_plus';
      user.subscriptionView.manual.tier = 'pro_plus';
    }
    if (method === 'POST' && user.id === 'amber') {
      changed = true;
      const response = simulateReceipt(user, method, payload);
      response.receipt.action = 'downgraded';
      user.subscriptionHistory.at(-1).action = 'downgraded';
      return { json: response };
    }
    return null;
  });
  await open(page, 'amber');
  await chooseGrant(page);
  await reason(page).fill('Reviewed local downgrade');
  await manager(page).getByRole('button', { name: 'Save Manual Grant' }).click();
  await page
    .getByRole('dialog', { name: 'Save manual grant?' })
    .getByRole('button', { name: 'Save manual grant' })
    .click();
  await expect(manager(page)).toBeHidden();
  expect(state.writes).toHaveLength(1);
  await open(page, 'amber');
  await expect(page.locator('#currentSubscriptionStatus')).toContainText(
    'Effective account plan: Pro Plus'
  );
  await expect(page.locator('#subscriptionHistory')).toContainText('Downgraded');
  await expect(page.locator('#subscriptionHistory')).toContainText('Reviewed local downgrade');
});
