import { expect, test } from '@playwright/test';

const origin = 'https://signup-prompt-fixture.test';
const storageKey = 'ef_signup_popup_dismissed';
const scriptPaths = new Set([
  '/assets/js/utils/auth-state.js',
  '/assets/js/components.js',
  '/assets/js/signup-popup.js',
  '/assets/css/signup-popup.css',
]);
const prompt = page => page.locator('#ef-signup-banner, .signup-popup-overlay.active');

async function setupFixture(page, { mode = 'banner', delaySeconds = 0, functional = true } = {}) {
  let authReply = { json: { user: null } };
  let authReads = 0;
  let settingReads = 0;
  const unexpected = [];
  await page.addInitScript(allowed => {
    window.CookieConsent = { getConsent: () => ({ functional: allowed }) };
  }, functional);
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.method() !== 'GET') {
      unexpected.push(url.pathname);
      return route.abort();
    }
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><head><link rel="stylesheet" href="/assets/css/signup-popup.css">
          <script src="/assets/js/utils/auth-state.js" defer></script>
          <script src="/assets/js/components.js" defer></script>
          <script src="/assets/js/signup-popup.js" defer></script></head>
          <body><h1>Fixture homepage</h1><button>Fixture action</button></body></html>`,
      });
    if (scriptPaths.has(url.pathname)) return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname === '/api/v1/auth/me') {
      authReads++;
      return route.fulfill(authReply);
    }
    if (url.pathname === '/api/v1/public/signup-popup') {
      settingReads++;
      return route.fulfill({ json: { mode, delaySeconds } });
    }
    if (url.pathname === '/auth')
      return route.fulfill({ contentType: 'text/html', body: '<h1>Fixture destination only</h1>' });
    return route.abort();
  });
  return {
    setAuthReply: reply => {
      authReply = reply;
    },
    setMode: value => {
      mode = value;
    },
    authReads: () => authReads,
    settingReads: () => settingReads,
    unexpected,
  };
}

for (const reply of [
  { status: 503, json: { error: 'Synthetic unavailable' } },
  { json: { user: { id: 'fixture-signed-in', role: 'customer' } } },
  { json: { success: true } },
  { json: { user: null, restricted: 'fixture-restricted' } },
]) {
  test(`delayed prompt suppresses an unconfirmed or changed guest receipt: ${JSON.stringify(reply)}`, async ({
    page,
  }) => {
    const fixture = await setupFixture(page, { delaySeconds: 1 });
    await page.goto(origin);
    await expect.poll(fixture.authReads).toBe(1);
    await expect.poll(fixture.settingReads).toBe(1);
    await expect
      .poll(() => page.evaluate(() => window.AuthStateManager.getState()))
      .toBe('unauthenticated');
    fixture.setAuthReply(reply);
    await expect.poll(fixture.authReads).toBe(2);
    await page.waitForTimeout(120);
    await expect(prompt(page)).toHaveCount(0);
    expect(fixture.unexpected).toEqual([]);
  });
}

test('a failed initial and display-time auth check cannot trigger a prompt', async ({ page }) => {
  const fixture = await setupFixture(page);
  fixture.setAuthReply({ status: 503, json: { error: 'Synthetic unavailable' } });
  await page.goto(origin);
  await expect.poll(fixture.authReads).toBe(2);
  await expect
    .poll(() => page.evaluate(() => window.AuthStateManager.getState()))
    .toBe('unauthenticated');
  await expect(prompt(page)).toHaveCount(0);
});

for (const mode of ['banner', 'popup']) {
  for (const action of ['close', 'CTA']) {
    test(`${mode} ${action} remembers the choice across variants when functional storage is allowed`, async ({
      page,
    }) => {
      const fixture = await setupFixture(page, { mode });
      await page.goto(origin);
      await expect(prompt(page)).toHaveCount(1);
      expect(fixture.authReads()).toBe(2);
      if (action === 'CTA') {
        await prompt(page).getByRole('button', { name: 'Log in / create account' }).click();
        await expect(page).toHaveURL(origin + '/auth?tab=create');
      } else if (mode === 'popup') {
        await page.keyboard.press('Escape');
      } else {
        await prompt(page).getByRole('button', { name: 'Dismiss' }).click();
      }
      await expect
        .poll(() => page.evaluate(key => localStorage.getItem(key), storageKey))
        .toBe('1');
      fixture.setMode(mode === 'popup' ? 'banner' : 'popup');
      await page.goto(origin);
      await expect.poll(fixture.authReads).toBe(3);
      await expect(prompt(page)).toHaveCount(0);
      expect(fixture.settingReads()).toBe(1);
      expect(fixture.unexpected).toEqual([]);
    });
  }
}

test('dismissal is not stored when functional storage is declined', async ({ page }) => {
  const fixture = await setupFixture(page, { functional: false });
  await page.goto(origin);
  await expect(prompt(page)).toHaveCount(1);
  await prompt(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(prompt(page)).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBeNull();
  await page.reload();
  await expect(prompt(page)).toHaveCount(1);
  expect(fixture.authReads()).toBe(4);
  expect(fixture.unexpected).toEqual([]);
});
