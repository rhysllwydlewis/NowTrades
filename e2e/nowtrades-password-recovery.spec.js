import { test, expect } from '@playwright/test';
import {
  cleanupBackendFixtures,
  createRunId,
  E2E_HEADERS,
  seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test.describe('NowTrades password recovery @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');
  const runId = createRunId('nt-recovery');
  let user;

  test.beforeAll(async ({ request }) => {
    user = (await seedBackendFixtures(request, runId)).users.customer;
  });

  test.afterAll(async ({ request }) => {
    await cleanupBackendFixtures(request, runId);
  });

  test('a captured reset email lets the customer recover access', async ({
    page,
    request,
    context,
    baseURL,
  }) => {
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
    ]);
    await page.route(
      url => url.origin !== new URL(baseURL).origin,
      route => route.abort()
    );
    const since = Date.now();
    await page.goto('/forgot-password');
    await page.locator('#forgot-email').fill(user.email);
    await page.locator('#forgot-submit-btn').click();
    await expect(page.locator('#forgot-success')).toBeVisible();

    let resetPath;
    await expect
      .poll(async () => {
        const response = await request.get(
          `/__e2e/mail?to=${encodeURIComponent(user.email)}&since=${since}`,
          { headers: E2E_HEADERS }
        );
        if (!response.ok()) return false;
        const mail = await response.json();
        const match = (mail.html || mail.text || '').match(
          /https?:\/\/[^\s"'<>]*\/reset-password\?token=[^\s"'<>]+/i
        );
        if (!match) return false;
        const link = new URL(match[0]);
        resetPath = link.pathname + link.search;
        return true;
      })
      .toBe(true);

    await page.goto(resetPath);
    const password = 'FixtureRecovery42!safe';
    await page.locator('#new-password').fill(password);
    await page.locator('#confirm-password').fill(password);
    await page.locator('#submit-btn').click();
    await expect(page.locator('#success-message')).toBeVisible();

    const stale = await request.post('/api/auth/validate-reset-token', {
      headers: E2E_HEADERS,
      data: { token: new URL(resetPath, baseURL).searchParams.get('token') },
    });
    expect(stale.status()).toBe(400);

    await page.goto('/auth');
    await page.locator('#login-email').fill(user.email);
    await page.locator('#login-password').fill(password);
    await page.locator('#login-form [type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard\/customer/);
    const me = await (await page.request.get('/api/v1/auth/me')).json();
    expect(me.user.id).toBe(user.id);
  });
});
