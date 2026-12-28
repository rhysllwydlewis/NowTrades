import { test, expect } from '@playwright/test';
import {
  cleanupBackendFixtures,
  createRunId,
  seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test.describe('NowTrades account sessions @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');
  const runId = createRunId('nt-auth');
  let fixtures;
  test.beforeAll(async ({ request }) => {
    fixtures = await seedBackendFixtures(request, runId);
  });
  test.afterAll(async ({ request }) => {
    await cleanupBackendFixtures(request, runId);
  });
  test('a project draft return survives sign-in and an already-signed-in visit', async ({
    page,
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
    const { email, password } = fixtures.users.customer;
    await page.goto('/auth?returnTo=%2Fstart%3Frestore%3Dtrue');
    await page.locator('#login-email').fill(email);
    await page.locator('#login-password').fill(password);
    await page.locator('#login-form button[type=submit]').click();
    await expect(page).toHaveURL(/\/start\?restore=true$/);
    await page.goto('/auth?return=%2Fcommunity%2Fsaved');
    await expect(page).toHaveURL(/\/community\/saved$/);
  });
  for (const role of ['customer', 'supplier', 'admin']) {
    test(
      role + ' signs in, receives the right access and signs out',
      async ({ page, context, baseURL }) => {
        await context.addCookies([
          { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
        ]);
        await page.route(
          url => url.origin !== new URL(baseURL).origin,
          route => route.abort()
        );
        const user = fixtures.users[role];
        const me = async () => (await (await page.request.get('/api/v1/auth/me')).json()).user;
        expect(await me()).toBeNull();
        await page.goto('/auth');
        await page.locator('#login-email').fill(user.email);
        await page.locator('#login-password').fill(user.password);
        // The dashboard displays global counts. Other workers can seed or clean
        // fixtures between requests, so compare against the responses it actually rendered.
        const countPaths = ['/api/admin/users/summary', '/api/admin/metrics'];
        const countResponses =
          role === 'admin'
            ? countPaths.map(path =>
                page.waitForResponse(
                  response =>
                    response.request().method() === 'GET' &&
                    new URL(response.url()).pathname === path
                )
              )
            : [];
        const [, ...dashboardCounts] = await Promise.all([
          page.locator('#login-form [type="submit"]').click(),
          ...countResponses,
        ]);
        await expect.poll(me).toMatchObject({ id: user.id, role });
        for (const route of ['/supplier/subscription', '/supplier/profile-customization']) {
          const accountPage = await page.request.get(route, {
            headers: { Accept: 'text/html' },
            maxRedirects: 0,
          });
          expect(accountPage.status()).toBe(role === 'supplier' ? 200 : 302);
        }
        const response = await page.request.get('/admin', { maxRedirects: 0 });
        if (role === 'admin') {
          expect(response.ok()).toBe(true);
          await expect(page).toHaveURL(new URL('/admin', baseURL).href);
          await expect(page.locator('#adhGreeting')).toBeVisible();
          const [summaryResponse, metricsResponse] = dashboardCounts;
          expect(summaryResponse.ok()).toBe(true);
          expect(metricsResponse.ok()).toBe(true);
          const [summary, metrics] = await Promise.all([
            summaryResponse.json(),
            metricsResponse.json(),
          ]);
          await expect(page.locator('#status')).toHaveText(
            `${summary.total} users · ${summary.suppliers.total} trade accounts`
          );
          await expect(page.locator('#totalUsersCount')).toHaveText(String(summary.total));
          await expect(page.locator('#totalSuppliersCount')).toHaveText(
            String(metrics.counts.suppliersTotal || 0)
          );
          await expect(page.locator('#eventsCalendarBtn')).toHaveText('Trade Calendar');
          if (process.env.NOWTRADES_LOCAL_ACCEPTANCE === 'true') {
            await expect(page.locator('#dbStatusBadge')).toContainText('PostgreSQL');
          }
          await expect(page.locator('body')).not.toContainText('Event-Flow.co.uk');
          await test.info().attach('admin-overview', {
            body: await page.screenshot({ path: test.info().outputPath('admin-overview.png') }),
            contentType: 'image/png',
          });
          const openSignOut = async () => {
            if (!(await page.locator('#adminLogoutBtn').isVisible())) {
              await page.locator('#adminUserBtn').click();
            }
            await page.locator('#adminLogoutBtn').click();
          };
          await openSignOut();
          await page.locator('.admin-modal-cancel').click();
          expect(await me()).toMatchObject({ id: user.id, role });
          await openSignOut();
          await page.locator('.admin-modal-confirm').click();
          await expect.poll(me).toBeNull();
          return;
        } else {
          expect([302, 303, 403]).toContain(response.status());
        }
        const csrf = await (await page.request.get('/api/v1/csrf-token')).json();
        const result = await page.request.post('/api/v1/auth/logout', {
          headers: { 'x-csrf-token': csrf.csrfToken },
        });
        expect(result.ok()).toBe(true);
        expect(await me()).toBeNull();
      }
    );
  }
});

test('anonymous project navigation treats 200 null as signed out @backend', async ({
  page,
  baseURL,
}) => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires the actual Express auth route');
  await page.route(
    url => url.origin !== new URL(baseURL).origin,
    route => route.abort()
  );
  const authResponse = page.waitForResponse(response => response.url().endsWith('/api/v1/auth/me'));
  await page.goto('/start');
  const response = await authResponse;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ user: null });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const manager = window.AuthStateManager;
        if (!manager) return null;
        const result = await manager.init();
        return { state: result.state, user: result.user, authenticated: manager.isAuthenticated() };
      })
    )
    .toEqual({ state: 'unauthenticated', user: null, authenticated: false });
  const protectedPage = await page.request.get('/plan', { maxRedirects: 0 });
  expect(protectedPage.status()).toBe(302);
  expect(protectedPage.headers().location).toContain('/auth?');
});
