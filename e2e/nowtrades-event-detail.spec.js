import { expect, test } from '@playwright/test';

const EVENT = '/api/v1/public-calendar/events/fixture-open-day';
const PATH = '/events/fixture-open-day';
const EVENT_DATA = {
  id: 'fixture-open-day',
  title: 'Trade open day',
  description: 'A trade supplier open day.',
  startDate: '2026-07-22T12:30:00Z',
  endDate: '2026-07-22T14:00:00Z',
  location: 'Cardiff',
  status: 'published',
  savedByMe: false,
};

test.use({ timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });

async function fixture(page, options = {}) {
  // Cookie consent is not under test; use a visitor who declined optional storage.
  await page.context().addCookies([
    {
      name: 'eventflow_cookie_consent',
      value: 'rejected',
      url: test.info().project.use.baseURL,
    },
  ]);
  const state = {
    actor: options.guest ? null : { id: 'fixture-account-a', role: 'customer' },
    identityFails: false,
    event: { ...EVENT_DATA, ...options.event },
    calls: [],
    csrf: 0,
    replies: options.replies || [],
    beforeIdentity: null,
    beforeDetail: null,
    beforeWrite: null,
  };
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/auth/me') {
      if (state.beforeIdentity) await state.beforeIdentity();
      return route.fulfill(
        state.identityFails || options.badIdentity
          ? { status: options.badIdentity ? 200 : 503, json: {} }
          : { json: { user: state.actor } }
      );
    }
    if (url.pathname === '/api/v1/csrf-token') {
      return route.fulfill({ json: { csrfToken: 'fixture-' + ++state.csrf } });
    }
    if (url.pathname.startsWith(EVENT)) {
      const info = {
        path: url.pathname,
        method: request.method(),
        actor: request.headers()['x-public-calendar-account'],
        csrf: request.headers()['x-csrf-token'],
        body: request.postData(),
      };
      state.calls.push(info);
      if (request.method() === 'GET') {
        if (state.beforeDetail) await state.beforeDetail();
        return route.fulfill(options.detailReply || { json: { ok: true, event: state.event } });
      }
      if (state.beforeWrite) await state.beforeWrite();
      return route.fulfill(state.replies.shift() || { json: { ok: true } });
    }
    return route.fulfill({ json: {} });
  });
  return state;
}

for (const width of [320, 390, 768, 1024, 1440]) {
  test('event actions, UK local time and mobile layout at ' + width + 'px', async ({ page }) => {
    const state = await fixture(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(PATH);
    await expect(page.getByRole('heading', { name: EVENT_DATA.title })).toBeVisible();
    expect(state.calls[0].actor).toBe('fixture-account-a');
    await expect(page.locator('#event-panel')).toContainText(/13:30.*(BST|GMT\+1)/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
    await page.getByRole('button', { name: 'Add to calendar' }).click();
    await expect(page.getByRole('button', { name: 'Remove from calendar' })).toBeVisible();
    await page.getByRole('button', { name: 'Remove from calendar' }).click();
    await expect(page.getByRole('button', { name: 'Add to calendar' })).toBeVisible();
    expect(state.calls.map(c => [c.method, c.actor])).toEqual([
      ['GET', 'fixture-account-a'],
      ['POST', 'fixture-account-a'],
      ['DELETE', 'fixture-account-a'],
    ]);
  });
}

test('guest identity reads public detail but does not send a mutation', async ({ page }) => {
  const state = await fixture(page, { guest: true });
  await page.goto(PATH);
  await page.getByRole('button', { name: 'Add to calendar' }).click();
  await expect(page).toHaveURL(/\/auth\?redirect=%2Fevents%2Ffixture-open-day/);
  expect(state.calls.map(c => [c.method, c.actor])).toEqual([['GET', 'guest']]);
});

test('missing identity is unavailable, never an anonymous detail request', async ({ page }) => {
  const state = await fixture(page, { badIdentity: true });
  await page.goto(PATH);
  await expect(page.getByRole('button', { name: 'Retry session check' })).toBeVisible();
  expect(state.calls).toEqual([]);
});

test('temporary lookup failure is not reported as a missing event', async ({ page }) => {
  await fixture(page, { detailReply: { status: 503, json: { error: 'Unavailable' } } });
  await page.goto(PATH);
  await expect(page.getByRole('heading', { name: 'Event unavailable' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload event' })).toBeVisible();
});

test('one retry for an explicit CSRF error refreshes even a stale csrf cookie', async ({
  page,
  context,
  baseURL,
}) => {
  const state = await fixture(page, {
    replies: [
      { status: 403, json: { errorType: 'CSRFError', canRetry: true } },
      { status: 200, json: { ok: true } },
    ],
  });
  await context.addCookies([{ name: 'csrf', value: 'fixture-old', url: baseURL }]);
  await page.goto(PATH);
  await page.getByRole('button', { name: 'Add to calendar' }).click();
  await expect(page.getByRole('button', { name: 'Remove from calendar' })).toBeVisible();
  const writes = state.calls.filter(i => i.method === 'POST');
  expect(writes).toHaveLength(2);
  expect(writes[0].csrf).toBe('fixture-old');
  expect(writes[1].csrf).toMatch(/^fixture-\d+$/);
});

for (const [name, reply] of [
  ['unrelated forbidden', { status: 403, json: { error: 'Forbidden' } }],
  ['malformed successful write', { status: 200, json: {} }],
]) {
  test(name + ' does not fake a successful save or retry', async ({ page }) => {
    const state = await fixture(page, { replies: [reply] });
    await page.goto(PATH);
    await page.getByRole('button', { name: 'Add to calendar' }).click();
    await expect(page.locator('.event-detail-toast[role=alert]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add to calendar' })).toBeEnabled();
    expect(state.calls.filter(i => i.method === 'POST')).toHaveLength(1);
  });
}

test('report failure preserves notes and Escape restores keyboard focus', async ({ page }) => {
  await fixture(page, { replies: [{ status: 503, json: { error: 'Try later' } }] });
  await page.goto(PATH);
  const opener = page.getByRole('button', { name: 'Report this event' });
  await opener.click();
  const modal = page.getByRole('dialog', { name: 'Report this event' });
  await modal.getByLabel(/Notes for admin/).fill('Fixture description');
  await modal.getByRole('button', { name: 'Submit report' }).click();
  await expect(modal.getByRole('alert')).toContainText('Try later');
  await expect(modal.getByLabel(/Notes for admin/)).toHaveValue('Fixture description');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('report is submitted with bound account and only confirmed on provider acknowledgement', async ({
  page,
}) => {
  const state = await fixture(page, {
    replies: [{ status: 201, json: { ok: true, ticketId: 'fixture-ticket' } }],
  });
  await page.goto(PATH);
  await page.getByRole('button', { name: 'Report this event' }).click();
  const modal = page.getByRole('dialog', { name: 'Report this event' });
  await modal.getByLabel('Reason').selectOption('Duplicate event');
  await modal.getByRole('button', { name: 'Submit report' }).click();
  await expect(modal).toHaveCount(0);
  await expect(
    page.getByRole('status', { exact: true }).filter({ hasText: 'Event reported.' })
  ).toBeVisible();
  const write = state.calls.find(i => i.path.endsWith('/report'));
  expect([write.actor, JSON.parse(write.body).reason]).toEqual([
    'fixture-account-a',
    'Duplicate event',
  ]);
});

test('a dismissed pending report cannot be reopened or submitted twice', async ({ page }) => {
  const state = await fixture(page, {
    replies: [{ status: 201, json: { ok: true, ticketId: 'fixture-ticket' } }],
  });
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  state.beforeWrite = () => gate;
  try {
    await page.goto(PATH, { waitUntil: 'domcontentloaded' });
    const opener = page.getByRole('button', { name: 'Report this event' });
    await opener.click();
    await page.getByRole('button', { name: 'Submit report' }).click();
    await expect.poll(() => state.calls.filter(row => row.path.endsWith('/report')).length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Reporting event…' })).toBeDisabled();
    release();
    await expect(page.getByRole('button', { name: 'Report submitted' })).toBeDisabled();
    await expect(page.locator('.event-detail-toast')).toHaveText('Event reported.');
    expect(state.calls.filter(row => row.path.endsWith('/report'))).toHaveLength(1);
  } finally {
    release();
  }
});

test('a dismissed pending report can be retried after a definite failure', async ({ page }) => {
  const state = await fixture(page, {
    replies: [{ status: 503, json: { error: 'Try later' } }],
  });
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  state.beforeWrite = () => gate;
  try {
    await page.goto(PATH, { waitUntil: 'domcontentloaded' });
    const opener = page.getByRole('button', { name: 'Report this event' });
    await opener.click();
    await page.getByRole('button', { name: 'Submit report' }).click();
    await expect.poll(() => state.calls.filter(row => row.path.endsWith('/report')).length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Reporting event…' })).toBeDisabled();
    release();
    await expect(opener).toBeEnabled();
    await expect(page.locator('.event-detail-toast')).toHaveText('Try later');
    await opener.click();
    await expect(page.getByRole('button', { name: 'Submit report' })).toBeEnabled();
    expect(state.calls.filter(row => row.path.endsWith('/report'))).toHaveLength(1);
  } finally {
    release();
  }
});

test('confirmed account change clears private content, metadata and open notes', async ({
  page,
}) => {
  const state = await fixture(page, { event: { title: 'Private fixture title' } });
  await page.goto(PATH);
  await page.getByRole('button', { name: 'Report this event' }).click();
  await page.getByLabel(/Notes for admin/).fill('Private notes');
  state.actor = { id: 'fixture-account-b', role: 'customer' };
  await page.evaluate(() =>
    window.dispatchEvent(new StorageEvent('storage', { key: 'user', newValue: 'changed' }))
  );
  await expect(page.getByRole('heading', { name: 'Session changed' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Report this event' })).toHaveCount(0);
  expect(await page.locator('head').innerHTML()).not.toContain('Private fixture title');
  expect(state.calls.filter(i => i.method !== 'GET')).toHaveLength(0);
});

test('the server rejecting an old account cannot toggle saved or show success', async ({
  page,
}) => {
  await fixture(page, { replies: [{ status: 409, json: { code: 'CALENDAR_ACCOUNT_CHANGED' } }] });
  await page.goto(PATH);
  await page.getByRole('button', { name: 'Add to calendar' }).click();
  await expect(page.getByRole('heading', { name: 'Session changed' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove from calendar' })).toHaveCount(0);
});

test('late save response after same-tab confirmed logout is ignored', async ({ page }) => {
  const state = await fixture(page);
  let release;
  const pending = new Promise(r => {
    release = r;
  });
  state.beforeWrite = () => pending;
  await page.goto(PATH);
  await page.getByRole('button', { name: 'Add to calendar' }).click();
  try {
    await expect.poll(() => state.calls.filter(i => i.method === 'POST').length).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event('eventflow-logout-confirmed')));
    await expect(page.getByRole('heading', { name: 'Session changed' })).toBeVisible();
    release();
    await expect(page.getByRole('button', { name: 'Remove from calendar' })).toHaveCount(0);
  } finally {
    release();
  }
});

test('pending and unavailable identity checks hide detail and preserve only a confirmed same-account draft', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto(PATH);
  await page.getByRole('button', { name: 'Report this event' }).click();
  await page.getByLabel('Reason').selectOption('Duplicate event');
  await page.getByLabel(/Notes for admin/).fill('Unsent fixture note');
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  state.beforeIdentity = () => gate;
  try {
    await page.evaluate(() =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'eventflow_logout', newValue: 'hint' })
      )
    );
    await expect(page.getByRole('heading', { name: 'Checking session' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Report this event' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add to calendar' })).toHaveCount(0);
    expect(await page.locator('head').innerHTML()).not.toContain(EVENT_DATA.title);
    state.identityFails = true;
    release();
    await expect(page.getByRole('heading', { name: 'Session unavailable' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Session changed' })).toHaveCount(0);
    state.identityFails = false;
    await page.getByRole('button', { name: 'Retry session check' }).click();
    await expect(page.getByRole('dialog', { name: 'Report this event' })).toBeVisible();
    await expect(page.getByLabel(/Notes for admin/)).toHaveValue('Unsent fixture note');
    await expect(page.getByLabel('Reason')).toHaveValue('Duplicate event');
    expect(state.calls.filter(i => i.method !== 'GET')).toHaveLength(0);
  } finally {
    release();
  }
});

test('a completion from the previous view cannot surface during session verification', async ({
  page,
}) => {
  const state = await fixture(page);
  let releaseWrite, releaseIdentity;
  const write = new Promise(resolve => {
    releaseWrite = resolve;
  });
  const identity = new Promise(resolve => {
    releaseIdentity = resolve;
  });
  state.beforeWrite = () => write;
  try {
    await page.goto(PATH);
    await page.getByRole('button', { name: 'Add to calendar' }).click();
    await expect.poll(() => state.calls.filter(i => i.method === 'POST').length).toBe(1);
    state.beforeIdentity = () => identity;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('heading', { name: 'Checking session' })).toBeVisible();
    const completed = page.waitForResponse(
      response => response.url().endsWith('/save') && response.request().method() === 'POST'
    );
    releaseWrite();
    await completed;
    await expect(page.locator('.event-detail-toast')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove from calendar' })).toHaveCount(0);
    state.event.savedByMe = true;
    releaseIdentity();
    await expect(page.getByRole('button', { name: 'Remove from calendar' })).toBeVisible();
    await expect(page.locator('.event-detail-toast')).toHaveCount(0);
  } finally {
    releaseWrite();
    releaseIdentity();
  }
});

test('restored page revalidates the session before redisplaying private data', async ({ page }) => {
  const state = await fixture(page);
  await page.goto(PATH);
  await expect(page.getByRole('heading', { name: EVENT_DATA.title })).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  );
  await expect(page.getByRole('button', { name: 'Add to calendar' })).toHaveCount(0);
  state.actor = null;
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  );
  await expect(page.getByRole('heading', { name: 'Session changed' })).toBeVisible();
});

test('a confirmed report followed by an unavailable identity check cannot be sent twice', async ({
  page,
}) => {
  const state = await fixture(page, {
    replies: [{ status: 201, json: { ok: true, ticketId: 'fixture-confirmed-ticket' } }],
  });
  state.beforeWrite = () => {
    state.identityFails = true;
  };
  await page.goto(PATH, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Report this event' }).click();
  await page.getByLabel(/Notes for admin/).fill('Fixture report');
  await page.getByRole('button', { name: 'Submit report' }).click();
  await expect(page.getByRole('heading', { name: 'Session unavailable' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Report this event' })).toHaveCount(0);
  state.identityFails = false;
  await page.getByRole('button', { name: 'Retry session check' }).click();
  await expect(page.locator('.event-detail-toast')).toHaveText('Event reported.');
  await expect(page.getByRole('dialog', { name: 'Report this event' })).toHaveCount(0);
  expect(state.calls.filter(row => row.method === 'POST')).toHaveLength(1);
});

test('same-account revalidation waits for an earlier save before reading the authoritative control', async ({
  page,
}) => {
  const state = await fixture(page);
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  state.beforeWrite = () => gate;
  try {
    await page.goto(PATH, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Add to calendar' }).click();
    await expect.poll(() => state.calls.filter(row => row.method === 'POST').length).toBe(1);
    await page.evaluate(() =>
      window.dispatchEvent(new StorageEvent('storage', { key: 'user', newValue: 'recheck' }))
    );
    await expect(page.getByRole('heading', { name: 'Updating event' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add to calendar' })).toHaveCount(0);
    expect(state.calls.filter(row => row.method === 'GET')).toHaveLength(1);
    state.event.savedByMe = true;
    release();
    await expect(page.getByRole('button', { name: 'Remove from calendar' })).toBeVisible();
    expect(state.calls.filter(row => row.method === 'GET')).toHaveLength(2);
    await expect(page.locator('.event-detail-toast')).toHaveCount(0);
  } finally {
    release();
  }
});
