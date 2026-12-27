import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/auth/me', route => route.fulfill({ status: 401, json: {} }));
  await page.route('**/api/v1/csrf-token', route =>
    route.fulfill({ json: { csrfToken: 'fixture-csrf' } })
  );
});

async function enterPartnerCredentials(page, path = '/partner') {
  await page.goto(path);
  await page.locator('#login-email').fill('partner@example.test');
  await page.locator('#login-password').fill('test-password');
  await page.locator('#login-btn').click();
}

test('partner supports authenticator retry without leaking challenge or password', async ({
  page,
}) => {
  const posted = [];
  await page.route('**/api/v1/auth/login', route =>
    route.fulfill({ json: { requires2FA: true, tempToken: 'fixture-challenge' } })
  );
  await page.route('**/api/v1/auth/login-2fa', route => {
    posted.push(route.request().postDataJSON());
    return route.fulfill(
      posted.length === 1
        ? { status: 401, json: { error: 'Invalid 2FA token or backup code' } }
        : { json: { user: { role: 'partner' } } }
    );
  });
  await page.route('**/partner/dashboard', route => route.fulfill({ body: 'Dashboard fixture' }));
  await enterPartnerCredentials(page, '/partner?redirect=%2Fpartner%2Fdashboard');
  await expect(page.locator('#partner-mfa-form')).toBeVisible();
  await expect(page.locator('#partner-mfa-code')).toBeFocused();
  await expect(page.locator('#login-password')).toHaveValue('');
  await expect(page.locator('#partner-login-form')).toBeHidden();
  await page.locator('#partner-mfa-code').fill('123456');
  await page.locator('#partner-mfa-btn').click();
  await expect(page.locator('#partner-mfa-status')).toHaveText('Invalid 2FA token or backup code');
  await page.locator('#partner-mfa-code').fill('A1B2C3D4');
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    'fixture-challenge'
  );
  await page.locator('#partner-mfa-btn').click();
  await expect(page).toHaveURL(/\/partner\/dashboard$/);
  expect(posted).toEqual([
    { tempToken: 'fixture-challenge', token: '123456' },
    { tempToken: 'fixture-challenge', backupCode: 'A1B2C3D4' },
  ]);
});

test('expired partner challenge restarts sign-in; unrelated redirect is ignored', async ({
  page,
}) => {
  let attempts = 0;
  await page.route('**/api/v1/auth/login', route =>
    route.fulfill({
      json:
        ++attempts === 1
          ? { requires2FA: true, tempToken: 'fixture-expired' }
          : { user: { role: 'partner' } },
    })
  );
  await page.route('**/api/v1/auth/login-2fa', route =>
    route.fulfill({ status: 401, json: { error: 'Invalid or expired token' } })
  );
  await page.route('**/partner/dashboard', route => route.fulfill({ body: 'Dashboard fixture' }));
  await enterPartnerCredentials(page, '/partner?redirect=%2Fauth%2Flogout');
  await page.locator('#partner-mfa-code').fill('123456');
  await page.locator('#partner-mfa-btn').click();
  await expect(page.locator('#partner-login-form')).toBeVisible();
  await expect(page.locator('#login-status')).toContainText('expired');
  await page.locator('#login-password').fill('test-password');
  await page.locator('#login-btn').click();
  await expect(page).toHaveURL(/\/partner\/dashboard$/);
});

test('password recovery reports HTTP refusal and tabs have keyboard navigation', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/forgot', route => route.fulfill({ status: 429, json: {} }));
  await page.goto('/partner');
  await page.locator('#login-email').fill('partner@example.test');
  await page.locator('#partner-forgot-link').click();
  await expect(page.locator('#login-status')).toContainText('Too many requests');
  await page.locator('#tab-signin').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#tab-signup')).toBeFocused();
  await expect(page.locator('#panel-signup')).toBeVisible();
  await expect(page.locator('#tab-signin')).toHaveAttribute('tabindex', '-1');
});

test('refreshes a rejected CSRF token once, not a general access refusal', async ({ page }) => {
  const csrfHeaders = [];
  let csrfRequests = 0;
  await page.unroute('**/api/v1/csrf-token');
  await page.route('**/api/v1/csrf-token', route =>
    route.fulfill({ json: { csrfToken: `csrf-${++csrfRequests}` } })
  );
  await page.route('**/api/v1/auth/login', route => {
    csrfHeaders.push(route.request().headers()['x-csrf-token']);
    return route.fulfill({
      status: 403,
      json:
        csrfHeaders.length === 1
          ? { error: 'Invalid CSRF token', errorType: 'CSRFError', canRetry: true }
          : { error: 'This account is restricted' },
    });
  });
  await enterPartnerCredentials(page);
  await expect(page.locator('#login-status')).toHaveText('This account is restricted');
  expect(csrfHeaders).toEqual(['csrf-1', 'csrf-2']);
});
