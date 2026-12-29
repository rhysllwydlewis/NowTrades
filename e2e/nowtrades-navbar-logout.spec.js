import { expect, test } from '@playwright/test';

// A non-loopback synthetic browser origin backed entirely by the local test
// server. Browser storage events are genuine; no hosted or real account is used.
const HOST = 'https://nowtrades-preview.example.test';
const MARKER = 'eventflow_logout';
const DRAFT = 'nowtrades-project-draft-v1';
test.use({ serviceWorkers: 'block' });

async function hostedFixture(context, baseURL, options = {}) {
  const state = {
    signedIn: true,
    logoutPosts: [],
    csrfReads: 0,
    authReads: 0,
    responses: options.responses || [{ status: 200, json: { ok: true } }],
    beforeLogout: options.beforeLogout || null,
    delayedCsrf: options.delayedCsrf || null,
  };
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: HOST }]);
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== HOST) return route.abort();
    if (url.pathname === '/api/v1/auth/me') {
      state.authReads++;
      return route.fulfill(
        state.signedIn
          ? { json: { user: { id: 'synthetic-member', role: 'customer' } } }
          : { status: 401, json: { error: 'Unauthenticated' } }
      );
    }
    if (url.pathname === '/api/v1/csrf-token') {
      const hit = ++state.csrfReads;
      if (state.delayedCsrf && hit === 1) await state.delayedCsrf;
      return route.fulfill({ json: { csrfToken: `fixture-token-${hit}` } });
    }
    if (url.pathname === '/api/v1/auth/logout') {
      const index = state.logoutPosts.length;
      state.logoutPosts.push(route.request().headers()['x-csrf-token']);
      if (state.beforeLogout) await state.beforeLogout(index);
      const response = state.responses[index] || state.responses.at(-1);
      if (response.status === 200 && response.json?.ok === true) state.signedIn = false;
      return route.fulfill(response);
    }
    if (url.pathname === '/api/exchange/v1/availability') {
      return route.fulfill({ json: { available: true } });
    }
    if (url.pathname === '/api/exchange/v1/navigation') {
      return route.fulfill(
        state.signedIn
          ? { json: { eligible: true, target: '/exchange', requiresReauth: false } }
          : { status: 404, json: { eligible: false } }
      );
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
    const upstream = new URL(`${url.pathname}${url.search}`, baseURL);
    const response = await route.fetch({ url: upstream.href, maxRetries: 1 });
    return route.fulfill({ response });
  });
  return state;
}

async function openAccount(page, path = '/pricing') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${HOST}${path}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#ef-account-toggle')).toBeVisible();
  await page.locator('#ef-account-toggle').click();
  return page.locator('#ef-account-logout');
}

test('hosted confirmed logout broadcasts only after success and clears another actual Exchange entry', async ({
  page,
  context,
  baseURL,
}) => {
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const fixture = await hostedFixture(context, baseURL, {
    beforeLogout: index => (index === 0 ? gate : null),
  });
  const logout = await openAccount(page);
  await page.evaluate(key => sessionStorage.setItem(key, 'synthetic draft'), DRAFT);
  const exchange = await context.newPage();
  try {
    await exchange.goto(`${HOST}/exchange-info`);
    const entry = exchange.locator('#exchange-preview-entry');
    await expect(entry).toHaveAttribute('href', '/exchange');
    // Use the genuine menu button without forcing the other browser tab into
    // the background; its still-visible CTA must respond to the storage event.
    await logout.evaluate(button => button.click());
    await expect.poll(() => fixture.logoutPosts.length).toBe(1);
    expect(await page.evaluate(key => localStorage.getItem(key), MARKER)).toBeNull();
    expect(await page.evaluate(key => sessionStorage.getItem(key), DRAFT)).toBe('synthetic draft');
    await expect(entry).toHaveAttribute('href', '/exchange');
    release();
    await page.waitForURL(
      url => url.origin === HOST && url.pathname === '/' && url.searchParams.has('t')
    );
    await expect
      .poll(() => exchange.evaluate(key => localStorage.getItem(key), MARKER))
      .toMatch(/^\d{10,}$/);
    await expect(entry).toBeHidden();
    await expect(entry).not.toHaveAttribute('href', '/exchange');
    await expect(exchange.locator('#ef-auth-link')).toHaveText('Log in');
    expect(await page.evaluate(key => sessionStorage.getItem(key), DRAFT)).toBeNull();
  } finally {
    release();
    await exchange.close();
  }
});

for (const [description, response] of [
  ['HTTP failure', { status: 503, json: { error: 'Unavailable' } }],
  ['unrelated forbidden response', { status: 403, json: { error: 'Forbidden' } }],
  ['malformed apparent success', { status: 200, json: {} }],
]) {
  test(`${description} does not fake sign-out or erase a submitted draft; explicit retry works`, async ({
    page,
    context,
    baseURL,
  }) => {
    const fixture = await hostedFixture(context, baseURL, {
      responses: [response, { status: 200, json: { ok: true } }],
    });
    const logout = await openAccount(page, '/exchange-info');
    await expect(page.locator('#exchange-preview-entry')).toHaveAttribute('href', '/exchange');
    await page.evaluate(key => sessionStorage.setItem(key, 'synthetic draft'), DRAFT);
    await logout.click();
    const notice = page.locator('#ef-logout-notice');
    await expect(notice.getByRole('alert')).toContainText('couldn’t confirm sign-out');
    await expect(notice.getByRole('button', { name: 'Try again' })).toBeFocused();
    await expect(page).toHaveURL(`${HOST}/exchange-info`);
    expect(fixture.logoutPosts).toHaveLength(1);
    expect(await page.evaluate(key => localStorage.getItem(key), MARKER)).toBeNull();
    expect(await page.evaluate(key => sessionStorage.getItem(key), DRAFT)).toBe('synthetic draft');
    // A real revalidation, not the remembered role, restores access after failure.
    await expect(page.locator('#exchange-preview-entry')).toHaveAttribute('href', '/exchange');
    await notice.getByRole('button', { name: 'Try again' }).click();
    await page.waitForURL(
      url => url.origin === HOST && url.pathname === '/' && url.searchParams.has('t')
    );
    expect(fixture.logoutPosts).toHaveLength(2);
    expect(await page.evaluate(key => localStorage.getItem(key), MARKER)).toMatch(/^\d{10,}$/);
  });
}

test('only explicit retryable CSRF rejection refreshes token and retries once automatically', async ({
  page,
  context,
  baseURL,
}) => {
  const fixture = await hostedFixture(context, baseURL, {
    responses: [
      { status: 403, json: { errorType: 'CSRFError', canRetry: true } },
      { status: 200, json: { ok: true } },
    ],
  });
  const logout = await openAccount(page);
  await logout.click();
  await page.waitForURL(
    url => url.origin === HOST && url.pathname === '/' && url.searchParams.has('t')
  );
  expect(fixture.logoutPosts).toEqual(['fixture-token-1', 'fixture-token-2']);
  expect(await page.evaluate(key => localStorage.getItem(key), MARKER)).toMatch(/^\d{10,}$/);
});

test('a second CSRF rejection stops automatic retries and waits for the user', async ({
  page,
  context,
  baseURL,
}) => {
  const rejection = { status: 403, json: { errorType: 'CSRFError', canRetry: true } };
  const fixture = await hostedFixture(context, baseURL, { responses: [rejection, rejection] });
  const logout = await openAccount(page);
  await logout.click();
  await expect(page.locator('#ef-logout-notice').getByRole('alert')).toBeVisible();
  expect(fixture.logoutPosts).toEqual(['fixture-token-1', 'fixture-token-2']);
  expect(await page.evaluate(key => localStorage.getItem(key), MARKER)).toBeNull();
  await expect(page).toHaveURL(`${HOST}/pricing`);
});

test('an unconfirmed generic logout request revalidates the Exchange entry instead of permanently hiding it', async ({
  page,
  context,
  baseURL,
}) => {
  const fixture = await hostedFixture(context, baseURL, { responses: [{ status: 503, json: {} }] });
  await page.goto(`${HOST}/exchange-info`);
  const entry = page.locator('#exchange-preview-entry');
  await expect(entry).toHaveAttribute('href', '/exchange');
  await page.waitForFunction(() => typeof window.__eventflow_logout === 'function');
  await page.evaluate(() => window.dispatchEvent(new Event('logout-requested')));
  await expect(page.locator('#ef-logout-notice').getByRole('alert')).toBeVisible();
  expect(fixture.logoutPosts).toHaveLength(1);
  expect(await page.evaluate(key => localStorage.getItem(key), MARKER)).toBeNull();
  await expect(entry).toHaveAttribute('href', '/exchange');
});

test('mobile failure notice is usable and dismiss restores a visible menu control', async ({
  page,
  context,
  baseURL,
}) => {
  await hostedFixture(context, baseURL, { responses: [{ status: 503, json: {} }] });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${HOST}/pricing`);
  const menu = page.locator('#ef-mobile-toggle');
  await expect(menu).toBeVisible();
  await menu.click();
  await page.locator('#ef-mobile-logout').click();
  const notice = page.locator('#ef-logout-notice');
  await expect(notice).toBeVisible();
  const box = await notice.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toHaveCount(0);
  await expect(menu).toBeFocused();
  expect(await page.evaluate(key => localStorage.getItem(key), MARKER)).toBeNull();
});

test('early logout waits for the one in-flight CSRF read rather than skipping the POST', async ({
  page,
  context,
  baseURL,
}) => {
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const fixture = await hostedFixture(context, baseURL, { delayedCsrf: gate });
  try {
    const logout = await openAccount(page);
    await logout.click();
    expect(fixture.csrfReads).toBe(1);
    expect(fixture.logoutPosts).toHaveLength(0);
    release();
    await page.waitForURL(
      url => url.origin === HOST && url.pathname === '/' && url.searchParams.has('t')
    );
    expect(fixture.logoutPosts).toEqual(['fixture-token-1']);
  } finally {
    release();
  }
});
