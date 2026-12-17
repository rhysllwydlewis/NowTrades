import { test, expect } from '@playwright/test';
import { createRunId, E2E_HEADERS } from './helpers/backend-fixtures.js';

test('a customer can resend verification, verify the address and sign in @backend', async ({
  page,
  request,
  context,
  baseURL,
}) => {
  test.skip(
    process.env.NOWTRADES_LOCAL_ACCEPTANCE !== 'true',
    'Requires disposable PostgreSQL and the test-only mailbox'
  );
  expect(new URL(baseURL).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route(
    url => url.origin !== new URL(baseURL).origin,
    route => route.abort()
  );
  const email = `${createRunId('signup')}@example.test`;
  const password = 'FixtureSignup42!safe';
  const mailSince = Date.now() - 100;
  const inbox = async () => {
    const response = await request.get(
      `/__e2e/mail?to=${encodeURIComponent(email)}&since=${mailSince}`,
      { headers: E2E_HEADERS }
    );
    return response.ok() ? response.json() : null;
  };
  await page.goto('/auth?tab=create');
  await page.locator('.auth-role-option[data-role="customer"]').click();
  await page.locator('#reg-firstname').fill('Fixture');
  await page.locator('#reg-lastname').fill('Customer');
  await page.locator('#reg-email').fill(email);
  await page.locator('#reg-password').fill(password);
  await page.locator('#reg-location').selectOption('Greater London');
  await page.locator('#reg-terms').check();

  // Only the disposable app runs with its development CAPTCHA verifier unconfigured.
  // Supply the same synthetic proof-of-widget-state fixture as the isolated auth UI suite.
  await page.evaluate(() => {
    window.__altchaRegPayload = 'synthetic-signup-fixture';
  });
  const registration = page.waitForResponse(
    response =>
      response.url().endsWith('/api/v1/auth/register') && response.request().method() === 'POST'
  );
  await page.locator('#register-form button[type="submit"]').click();
  const reply = await registration;
  expect(reply.status()).toBe(201);
  expect(await reply.json()).toMatchObject({
    requiresVerification: true,
    verificationEmailRequested: false,
  });
  expect(reply.headers()['set-cookie']).toBeUndefined();
  await expect(page.locator('#reg-status')).toContainText(
    'We could not request a verification email.'
  );
  const first = await inbox();
  expect(first?.subject).toContain('Confirm your NowTrades account');
  const resend = page.waitForResponse(response =>
    response.url().endsWith('/api/v1/auth/resend-verification')
  );
  await page.locator('#resend-verify-btn').click();
  expect((await resend).ok()).toBe(true);
  let verificationPath;
  await expect
    .poll(async () => {
      const mail = await inbox();
      if (!mail?.id || mail.id === first.id) return false;
      const match = (mail.html || mail.text || '').match(
        /https?:\/\/[^\s"'<>]*\/verify\?token=[^\s"'<>]+/i
      );
      if (!match) return false;
      const link = new URL(match[0]);
      verificationPath = link.pathname + link.search;
      return true;
    })
    .toBe(true);

  await page.goto(verificationPath);
  await expect(page.locator('#verify-heading')).toHaveText('Email Verified!');
  const signIn = page.getByRole('link', { name: 'Go to Sign In' });
  await expect(signIn).toHaveAttribute('href', '/auth');
  await signIn.click();
  await expect(page).toHaveURL(/\/auth$/);
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(password);
  await page.locator('#login-form [type="submit"]').click();
  await expect(page).toHaveURL(/\/dashboard\/customer/);
  const me = await (await page.request.get('/api/v1/auth/me')).json();
  expect(me.user).toMatchObject({ email, role: 'customer', emailVerified: true });
});
