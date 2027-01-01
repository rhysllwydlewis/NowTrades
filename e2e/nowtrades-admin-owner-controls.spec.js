// Browser presentation regression against actual admin templates and scripts.
// API responses are synthetic; signed HTTP authorization is covered by
// tests/integration/admin-owner-authority.test.js.
import { expect, test } from '@playwright/test';

const createdAt = '2026-12-20T10:00:00.000Z';
const profile = (id, role, extra = {}) => ({
  id,
  name: id,
  email: `${id.toLowerCase().replace(/\s+/g, '-')}@example.invalid`,
  role,
  verified: true,
  signupMethod: 'email_password',
  verificationMethod: 'manual_admin',
  emailDeliveryStatus: 'not_required',
  createdAt,
  accountIssues: [],
  ...extra,
});
const owner = profile('Fixture Owner', 'admin', {
  id: 'fixture-owner',
  isOwner: true,
  isProtectedAccount: true,
});
const administrator = profile('Fixture Admin', 'admin', {
  id: 'fixture-admin',
  isProtectedAccount: true,
});
const peer = profile('Fixture Peer', 'admin', { id: 'fixture-peer', isProtectedAccount: true });
const customer = profile('Fixture Customer', 'customer', { id: 'fixture-customer' });
const staff = profile('Fixture Support', 'support', {
  id: 'fixture-support',
  isProtectedAccount: true,
});
const users = [owner, administrator, peer, customer, staff];

async function mountFixture(page, context, baseURL, actor) {
  const origin = new URL(baseURL).origin;
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (/\/auth\/me$/.test(url.pathname)) return route.fulfill({ json: { user: actor } });
    if (/\/csrf-token$/.test(url.pathname))
      return route.fulfill({ json: { csrfToken: 'fixture-csrf' } });
    if (/\/admin\/users\/summary$/.test(url.pathname)) {
      return route.fulfill({
        json: {
          ok: true,
          total: users.length,
          byRole: { customer: 1, admin: 3, support: 1 },
          suppliers: { total: 0 },
          health: {},
          bySignup: { email_password: 5 },
        },
      });
    }
    if (/\/admin\/users\/list$/.test(url.pathname))
      return route.fulfill({
        json: { ok: true, items: users, total: users.length, page: 1, pages: 1, limit: 20 },
      });
    const userId = url.pathname.match(/\/admin\/users\/([^/]+)(?:\/detail)?$/)?.[1];
    if (userId) return route.fulfill({ json: users.find(value => value.id === userId) || {} });
    if (/\/admin\/metrics$/.test(url.pathname))
      return route.fulfill({ json: { counts: { suppliersTotal: 0 }, users: users.length } });
    return route.fulfill({
      json: {
        ok: true,
        success: true,
        status: 'ok',
        items: [],
        users: [],
        suppliers: [],
        reviews: [],
        photos: [],
        reports: [],
        notifications: [],
        counts: {},
        features: {},
        count: 0,
      },
    });
  });
}

for (const [name, actor] of [
  ['ordinary admin', administrator],
  ['owner', owner],
]) {
  test(`${name} receives only permitted controls in the real dashboard`, async ({
    page,
    context,
    baseURL,
  }, info) => {
    await mountFixture(page, context, baseURL, actor);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/admin');
      await page.locator('#recentUsersSection > summary').click();
      const ordinary = page.locator('#users tr').filter({ hasText: customer.email });
      const peerRow = page.locator('#users tr').filter({ hasText: peer.email });
      const protectedOwner = page.locator('#users tr').filter({ hasText: owner.email });
      await expect(ordinary.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
      await expect(ordinary.getByRole('button', { name: 'Grant admin' })).toHaveCount(
        actor.isOwner ? 1 : 0
      );
      await expect(peerRow.getByRole('button', { name: 'Revoke admin' })).toHaveCount(
        actor.isOwner ? 1 : 0
      );
      await expect(peerRow.getByRole('button', { name: 'Delete' })).toHaveCount(0);
      await expect(protectedOwner.getByRole('button', { name: 'Revoke admin' })).toHaveCount(0);
      await expect(protectedOwner.getByText('Protected account')).toBeVisible();
      await page.locator('#createUserBtn').click();
      if (await page.locator('#create-user-role').count()) {
        await expect(page.locator('#create-user-role option[value="admin"]')).toHaveCount(
          actor.isOwner ? 1 : 0
        );
        await page.keyboard.press('Escape');
      }
      const dashboardWidth = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        window.innerWidth,
      ]);
      expect(dashboardWidth[0]).toBeLessThanOrEqual(dashboardWidth[1] + 2);
      if ([390, 1440].includes(width)) {
        const path = info.outputPath(`dashboard-${width}.png`);
        await page.screenshot({ path, fullPage: true });
        await info.attach(`dashboard-${width}`, { path, contentType: 'image/png' });
      }
      await page.goto('/admin-user-detail?id=fixture-peer');
      await expect(page.getByRole('heading', { name: 'Protected account' })).toBeVisible();
      await expect(
        page.getByRole('button', { name: /reset password|delete user|suspend user/i })
      ).toHaveCount(0);
      await expect(page.locator('#editUserForm')).toHaveCount(0);
      const dimensions = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        window.innerWidth,
      ]);
      expect(dimensions[0]).toBeLessThanOrEqual(dimensions[1] + 2);
      const detailPath = info.outputPath(`protected-account-${width}.png`);
      await page.screenshot({ path: detailPath, fullPage: true });
      await info.attach(`protected-account-${width}`, {
        path: detailPath,
        contentType: 'image/png',
      });
      await page.goto('/admin-users');
      await expect(page.locator('input[data-user-id="fixture-peer"]')).toBeDisabled();
      await expect(page.locator('input[data-user-id="fixture-customer"]')).toBeEnabled();
      const listWidth = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        window.innerWidth,
      ]);
      expect(listWidth[0]).toBeLessThanOrEqual(listWidth[1] + 2);
      if ([390, 1440].includes(width)) {
        const path = info.outputPath(`users-centre-${width}.png`);
        await page.screenshot({ path, fullPage: true });
        await info.attach(`users-centre-${width}`, { path, contentType: 'image/png' });
      }
    }
    expect(pageErrors).toEqual([]);
  });
}
