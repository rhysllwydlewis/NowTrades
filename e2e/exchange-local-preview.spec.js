'use strict';

// Explicitly opt in against the local launcher manifest only. No fixture secrets,
// real credentials, or private data belong in Playwright traces or reports.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const speakeasy = require('speakeasy');

const manifestPath = process.env.EXCHANGE_LOCAL_PREVIEW_MANIFEST;
const api = '/api/exchange/v1';
const previewLinks = '#ef-mobile-exchange-preview, #ef-desktop-exchange-preview';
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

function loadManifest() {
  if (!path.isAbsolute(manifestPath || ''))
    throw new Error('An absolute private launcher manifest is required');
  const stat = fs.lstatSync(manifestPath);
  if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
    throw new Error('The local launcher manifest must be an ordinary owner-private file');
  }
  const data = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const origin = new URL(data.origin);
  if (
    origin.protocol !== 'http:' ||
    origin.hostname !== '127.0.0.1' ||
    !origin.port ||
    origin.origin !== data.origin ||
    origin.username ||
    origin.password
  ) {
    throw new Error('Only the explicitly generated local loopback server is eligible');
  }
  if (!Array.isArray(data.accounts) || !data.initialDealId || data.accounts.length < 3) {
    throw new Error('Synthetic launcher seed data is missing');
  }
  for (const account of data.accounts) {
    if (
      typeof account.id !== 'string' ||
      typeof account.role !== 'string' ||
      !String(account.email).endsWith('.invalid') ||
      typeof account.password !== 'string' ||
      account.password.length < 12 ||
      !/^[A-Z2-7=]+$/u.test(account.totpSecret || '')
    )
      throw new Error('Non-synthetic or malformed local fixture');
  }
  return data;
}

async function isolatedBrowser(browser, origin, width = 390) {
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    serviceWorkers: 'block',
  });
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  // No browser request is sent to an external payment/registry/analytics host.
  // Ordinary site images or third-party marketing scripts are not needed here.
  await context.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  if (typeof context.routeWebSocket === 'function') {
    await context.routeWebSocket(/^wss?:\/\//, ws => {
      if (ws.url().replace(/^ws/, 'http').startsWith(`${origin}/`)) ws.connectToServer();
      else ws.close({ code: 1008, reason: 'Local preview only' });
    });
  }
  return { context, page: await context.newPage() };
}

function accountOf(data, name) {
  // Seed roles are fixed in the local launcher; never look up actual customers.
  const account = data.accounts.find(a => a.key === name);
  if (!account) throw new Error('Required local fixture is absent: ' + name);
  return account;
}

async function realLogin(page, data, account, destination) {
  await page.goto(`${data.origin}/auth?redirect=${encodeURIComponent(destination)}`);
  const login = page.locator('#login-form');
  await expect(login.locator('[type=submit]')).toBeEnabled({ timeout: 20000 });
  await login.locator('#login-email').fill(account.email);
  await login.locator('#login-password').fill(account.password);
  const passwordResponse = page.waitForResponse(
    res => new URL(res.url()).pathname === '/api/v1/auth/login'
  );
  await login.locator('[type=submit]').click();
  const challengeResponse = await passwordResponse;
  expect(challengeResponse.status()).toBe(200);
  expect((await challengeResponse.json()).requires2FA).toBe(true);
  const otp = page.locator('#login-twofactor-form');
  await expect(otp).toBeVisible();
  // A temporary password-only challenge must not grant navigation or data access.
  expect((await page.request.get(data.origin + api + '/navigation')).status()).toBe(404);
  expect((await page.request.get(data.origin + api + '/workspace')).ok()).toBe(false);
  await otp
    .locator('#login-twofactor-code')
    .fill(speakeasy.totp({ secret: account.totpSecret, encoding: 'base32' }));
  const otpResponse = page.waitForResponse(
    res => new URL(res.url()).pathname === '/api/v1/auth/login-2fa'
  );
  await otp.locator('[type=submit]').click();
  expect((await otpResponse).status()).toBe(200);
  await expect(page).not.toHaveURL(/\/auth(?:\?|$)/);
  const user = await page.request.get(data.origin + '/api/v1/auth/me');
  expect(user.ok()).toBe(true);
  expect((await user.json()).user.id).toBe(account.id);
}

async function settledHome(page, data) {
  await page.goto(data.origin + '/');
  await page.waitForFunction(() => !!window.AuthStateManager?.initialized);
}

async function openDrawer(page) {
  await page.locator('#ef-bottom-menu').click();
  await expect(page.locator('#ef-mobile-menu')).toHaveAttribute('aria-hidden', 'false');
}

async function assertNoOverflow(page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(1);
}

async function entitlement(page, data, target) {
  const response = await page.request.get(data.origin + api + '/navigation');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-store');
  expect(response.headers()['vary'] || '').toContain('Cookie');
  expect(await response.json()).toEqual({ eligible: true, target, requiresReauth: false });
}

test.describe('local-only private Exchange preview', () => {
  test.describe.configure({ mode: 'default' });
  test.skip(
    !manifestPath,
    'Requires the explicit isolated launcher manifest; never runs against a public site'
  );
  test.setTimeout(120000);

  let fixture;
  test.beforeAll(() => {
    fixture = loadManifest();
  });

  test('anonymous, forged local auth hint and non-loopback Host cannot discover private navigation or records', async ({
    browser,
  }) => {
    const { page, context } = await isolatedBrowser(browser, fixture.origin, 320);
    try {
      await page.addInitScript(() => localStorage.setItem('ef_auth_hint', 'customer'));
      await settledHome(page, fixture);
      const homeHeaders = (await page.request.get(fixture.origin + '/')).headers();
      expect(homeHeaders['content-security-policy']).toContain("connect-src 'self'");
      expect(homeHeaders['content-security-policy']).toContain("form-action 'self'");
      expect(homeHeaders['x-robots-tag']).toContain('noindex');
      await expect(page.locator(previewLinks)).toHaveCount(0);
      await openDrawer(page);
      await expect(page.locator(previewLinks)).toHaveCount(0);
      await assertNoOverflow(page);
      await page.keyboard.press('Escape');
      await expect(page.locator('#ef-bottom-menu')).toBeFocused();
      const unauth = await page.request.get(fixture.origin + api + '/navigation');
      expect(unauth.status()).toBe(404);
      expect(await unauth.json()).toEqual({ eligible: false });
      expect((await page.request.get(fixture.origin + api + '/workspace')).ok()).toBe(false);
      const spoofed = await page.request.get(fixture.origin + api + '/navigation', {
        headers: {
          Host: 'example.invalid',
          'X-Forwarded-Host': 'localhost',
          'X-Forwarded-For': '127.0.0.1',
        },
      });
      // The outer launcher denies forged Host/forwarding before the API router.
      expect([403, 404]).toContain(spoofed.status());
      expect(await spoofed.text()).not.toContain('"eligible":true');
      for (const [origin, site] of [
        ['http://127.0.0.1:1', 'same-site'],
        ['https://unrelated.example.invalid', 'cross-site'],
      ]) {
        const crossOrigin = await page.request.get(fixture.origin + api + '/navigation', {
          headers: { Origin: origin, 'Sec-Fetch-Site': site, 'Sec-Fetch-Mode': 'cors' },
        });
        expect([403, 404]).toContain(crossOrigin.status());
        expect(crossOrigin.headers()['access-control-allow-origin']).toBeUndefined();
      }
      for (const destination of [
        '/exchange',
        '/exchange.html',
        '/exchange-admin',
        '/exchange-admin.html',
      ]) {
        const direct = await page.request.get(fixture.origin + destination, { maxRedirects: 0 });
        expect(direct.status()).toBe(302);
        expect(direct.headers()['location']).toContain('/auth?');
        expect(direct.headers()['cache-control']).toContain('no-store');
        expect(direct.headers()['x-robots-tag']).toContain('noindex');
      }
      await page.goto(fixture.origin + '/exchange#overview');
      await expect(page.locator('body')).not.toContainText(fixture.initialDealId);
      await expect(page.locator('body')).not.toContainText('Synthetic Northfield Heat Systems');
      expect((await page.request.get(fixture.origin + api + '/workspace')).ok()).toBe(false);
    } finally {
      await context.close();
    }
  });

  test('genuine buyer OTP, phone burger, desktop More and actual persisted Exchange data', async ({
    browser,
  }) => {
    const buyer = accountOf(fixture, 'buyer');
    const { page, context } = await isolatedBrowser(browser, fixture.origin);
    try {
      await realLogin(page, fixture, buyer, '/exchange');
      await entitlement(page, fixture, '/exchange');
      expect(
        (await page.request.get(fixture.origin + '/exchange-admin', { maxRedirects: 0 })).status()
      ).toBe(404);
      const hosted = await page.request.get(fixture.origin + api + '/navigation', {
        headers: { Host: 'example.invalid', 'X-Forwarded-Host': 'localhost' },
      });
      expect([403, 404]).toContain(hosted.status());
      const workspace = async () => {
        const response = await page.request.get(fixture.origin + api + '/workspace');
        expect(response.ok()).toBe(true);
        return response.json();
      };
      const initial = await workspace();
      expect(initial.mode).toBe('sandbox');
      expect(initial.integrationStatus).toEqual({ provider: 'sandbox', registry: 'sandbox' });
      const seededDeal = initial.deals.find(d => d.id === fixture.initialDealId);
      expect(seededDeal).toMatchObject({
        status: 'OFFERED',
        quantityHalfUnits: 2000,
        quote: { unitPricePence: 30000 },
      });
      expect(initial.organisation.status).toBe('VERIFIED');
      expect(initial.orders).toHaveLength(2);
      expect(initial.deals).toHaveLength(2);
      // Verify the actual development HTTP middleware, not just an in-memory router.
      const csrfSession = await page.request.get(fixture.origin + api + '/session');
      const csrfToken = (await csrfSession.json()).csrfToken;
      const command = () => ({
        type: 'CREATE_ORDER',
        requestId: randomUUID(),
        payload: {
          side: 'buy',
          schemeYear: seededDeal.schemeYear,
          quantityHalfUnits: 2,
          minLotHalfUnits: 1,
          unitPricePence: 30000,
        },
      });
      const mutation = fixture.origin + api + '/commands';
      const noCsrf = await page.request.post(mutation, {
        data: command(),
        headers: { 'X-Exchange-Actor': buyer.id },
      });
      expect(noCsrf.status()).toBe(403);
      expect((await noCsrf.json()).code).toBe('CSRF_REQUIRED');
      const crossSite = await page.request.post(mutation, {
        data: command(),
        headers: {
          'X-CSRF-Token': csrfToken,
          'X-Exchange-Actor': buyer.id,
          Origin: 'https://unrelated.example.invalid',
        },
      });
      expect(crossSite.status()).toBe(403);
      const wrongActor = await page.request.post(mutation, {
        data: command(),
        headers: {
          'X-CSRF-Token': csrfToken,
          'X-Exchange-Actor': accountOf(fixture, 'outsider').id,
        },
      });
      expect(wrongActor.status()).toBe(409);
      expect((await wrongActor.json()).code).toBe('SESSION_CHANGED');
      expect((await workspace()).orders).toHaveLength(initial.orders.length);
      // Verify both menus receive the live entitlement; neither has a static link.
      await page.setViewportSize({ width: 1440, height: 975 });
      await settledHome(page, fixture);
      await expect(page.locator(previewLinks)).toHaveCount(0);
      await page.locator('.ef-nav-more summary').click();
      const desktop = page.locator('#ef-desktop-exchange-preview');
      await expect(desktop).toBeVisible();
      await expect(desktop).toHaveText('Exchange preview');
      await expect(desktop).toHaveAttribute('href', '/exchange');
      await expect(page.locator(previewLinks)).toHaveCount(1);
      // A desktop disclosure hidden by responsive CSS must not leave a
      // private link in the DOM. Returning to desktop needs a fresh lookup.
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator(previewLinks)).toHaveCount(0);
      await page.setViewportSize({ width: 1440, height: 975 });
      await expect(desktop).toBeVisible();
      await expect(page.locator(previewLinks)).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(page.locator(previewLinks)).toHaveCount(0);
      await page.locator('.ef-nav-more summary').click();
      await expect(desktop).toBeVisible();
      await desktop.click();
      await expect(page).toHaveURL(fixture.origin + '/exchange');
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'Exchange overview' })
      ).toBeVisible();
      await page.setViewportSize({ width: 320, height: 844 });
      await settledHome(page, fixture);
      await openDrawer(page);
      await expect(page.locator('#ef-mobile-exchange-preview')).toHaveAttribute(
        'href',
        '/exchange'
      );
      await assertNoOverflow(page);
      await page.keyboard.press('Escape');
      await expect(page.locator(previewLinks)).toHaveCount(0);
      await page.setViewportSize({ width: 390, height: 844 });
      await settledHome(page, fixture);
      await openDrawer(page);
      const mobile = page.locator('#ef-mobile-exchange-preview');
      await expect(mobile).toBeVisible();
      await expect(mobile).toHaveText('Exchange preview');
      await expect(mobile).toHaveAttribute('href', '/exchange');
      await expect(page.locator(previewLinks)).toHaveCount(1);
      await assertNoOverflow(page);
      // Menu closing must cancel a pending response, not restore a stale entry.
      await page.keyboard.press('Escape');
      await expect(page.locator(previewLinks)).toHaveCount(0);
      const navigationPattern = /\/api\/exchange\/v1\/navigation(?:\?|$)/;
      let unblock;
      const delayed = new Promise(resolve => {
        unblock = resolve;
      });
      let observed;
      const caught = new Promise(resolve => {
        observed = resolve;
      });
      let fulfilled;
      const delivered = new Promise(resolve => {
        fulfilled = resolve;
      });
      await page.route(navigationPattern, async route => {
        const actual = await route.fetch();
        observed();
        await delayed;
        try {
          await route.fulfill({ response: actual });
        } catch {
          /* closed tab */
        } finally {
          fulfilled();
        }
      });
      await openDrawer(page);
      await caught;
      await page.keyboard.press('Escape');
      await page.evaluate(() => {
        window.__qaPreviewLinkFlashed = false;
        window.__qaPreviewLinkObserver = new MutationObserver(records => {
          for (const record of records)
            for (const node of record.addedNodes) {
              if (
                node.nodeType === Node.ELEMENT_NODE &&
                (node.matches('#ef-mobile-exchange-preview, #ef-desktop-exchange-preview') ||
                  node.querySelector('#ef-mobile-exchange-preview, #ef-desktop-exchange-preview'))
              )
                window.__qaPreviewLinkFlashed = true;
            }
        });
        window.__qaPreviewLinkObserver.observe(document.body, { childList: true, subtree: true });
      });
      unblock();
      await delivered;
      await page.unroute(navigationPattern);
      await page.evaluate(
        () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      );
      await expect(page.locator(previewLinks)).toHaveCount(0);
      expect(
        await page.evaluate(() => {
          window.__qaPreviewLinkObserver.disconnect();
          return window.__qaPreviewLinkFlashed;
        })
      ).toBe(false);
      await openDrawer(page);
      await expect(mobile).toBeVisible();
      await mobile.click();
      await expect(page).toHaveURL(fixture.origin + '/exchange');
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'Exchange overview' })
      ).toBeVisible();
      await page.getByRole('button', { name: 'Open workspace menu' }).click();
      await page
        .getByRole('navigation', { name: 'Workspace' })
        .getByRole('link', { name: 'My deals' })
        .click();
      await expect(page.getByRole('main')).toHaveAttribute('data-view', 'deals');
      await expect(
        page
          .getByRole('main')
          .locator(`a[href="#deal/${encodeURIComponent(fixture.initialDealId)}"]`)
      ).toHaveCount(1);
      await assertNoOverflow(page);
      await page
        .getByRole('main')
        .locator(`a[href="#deal/${encodeURIComponent(fixture.initialDealId)}"]`)
        .click();
      await expect(page.getByRole('main')).toHaveAttribute('data-view', 'deal');
      await expect(page.getByRole('main')).toContainText('1,000 credits');
      await expect(page.getByRole('main')).toContainText('£300,000.00');
      await expect(page.locator('body')).toContainText(/Sandbox.*No live funds or credits/i);
      expect(
        await page.getByRole('main').locator('a[href^="http://"], a[href^="https://"]').count()
      ).toBe(0);
      await page.goto(fixture.origin + '/exchange#buy');
      const form = page.locator('form[data-form=create-order]');
      await expect(form).toBeVisible();
      await form.getByLabel('Credit quantity').fill('0.25');
      await form.getByLabel('Maximum price').fill('300');
      await form.getByLabel('I confirm').check();
      await form.getByRole('button', { name: 'Create request' }).click();
      expect((await workspace()).orders.length).toBe(initial.orders.length);
      await form.getByLabel('Credit quantity').fill('15.5');
      await form.getByLabel('Minimum lot').fill('0.5');
      await form.getByRole('button', { name: 'Create request' }).click();
      await expect(page.getByRole('main')).toHaveAttribute('data-view', 'requests');
      const prior = new Set(initial.orders.map(o => o.id));
      const created = (await workspace()).orders.find(o => !prior.has(o.id));
      expect(created).toMatchObject({ quantityHalfUnits: 31, unitPricePence: 30000 });
      await page.reload();
      expect((await workspace()).orders.some(o => o.id === created.id)).toBe(true);
      // Local synthetic read/write is real but never opens any payment/transfer rail.
      const hrefs = await page
        .getByRole('main')
        .locator('a[href]')
        .evaluateAll(nodes => nodes.map(n => n.getAttribute('href')));
      expect(hrefs.some(href => /^https?:\/\//i.test(href))).toBe(false);
      await settledHome(page, fixture);
      await openDrawer(page);
      await expect(mobile).toBeVisible();
      // A genuine account change in a second tab must revoke the old drawer,
      // including any stale sign-in hint. Do not simulate a fabricated identity.
      const otherTab = await context.newPage();
      try {
        await settledHome(otherTab, fixture);
        await openDrawer(otherTab);
        await expect(otherTab.locator('#ef-mobile-exchange-preview')).toBeVisible();
        await otherTab.locator('#ef-mobile-logout').click();
        await expect(otherTab).toHaveURL(/\/?\?t=\d+$/);
        await page.bringToFront();
        await expect(page.locator(previewLinks)).toHaveCount(0);
        expect((await page.request.get(fixture.origin + api + '/navigation')).status()).toBe(404);
        expect((await page.request.get(fixture.origin + api + '/workspace')).ok()).toBe(false);
        const outsider = accountOf(fixture, 'outsider');
        await realLogin(otherTab, fixture, outsider, '/exchange');
        await settledHome(otherTab, fixture);
        await page.bringToFront();
        await page.waitForFunction(
          id => window.AuthStateManager?.getUser()?.id === id,
          outsider.id
        );
        if ((await page.locator('#ef-mobile-menu').getAttribute('aria-hidden')) !== 'false')
          await openDrawer(page);
        await expect(page.locator(previewLinks)).toHaveCount(0);
      } finally {
        await otherTab.close();
      }
      await expect(page.locator(previewLinks)).toHaveCount(0);
      expect((await page.request.get(fixture.origin + api + '/navigation')).status()).toBe(404);
      expect((await page.request.get(fixture.origin + api + '/workspace')).ok()).toBe(false);
    } finally {
      await context.close();
    }
  });

  test('genuine unrelated ordinary account is denied, and authorised reviewer has separate operations preview', async ({
    browser,
  }) => {
    const outsider = accountOf(fixture, 'outsider');
    const staff = fixture.accounts.find(a => a.role === 'admin');
    if (!staff) throw new Error('Independent reviewer fixture is absent');
    const { page, context } = await isolatedBrowser(browser, fixture.origin, 320);
    const admin = await isolatedBrowser(browser, fixture.origin, 390);
    try {
      await realLogin(page, fixture, outsider, '/exchange');
      await settledHome(page, fixture);
      await openDrawer(page);
      const response = await page.request.get(fixture.origin + api + '/navigation');
      expect(response.status()).toBe(404);
      expect(await response.json()).toEqual({ eligible: false });
      expect((await page.request.get(fixture.origin + api + '/workspace')).ok()).toBe(false);
      await expect(page.locator(previewLinks)).toHaveCount(0);
      for (const destination of [
        '/exchange',
        '/exchange.html',
        '/exchange-admin',
        '/exchange-admin.html',
      ]) {
        expect(
          (await page.request.get(fixture.origin + destination, { maxRedirects: 0 })).status()
        ).toBe(404);
      }
      await page.goto(fixture.origin + '/exchange#overview');
      await expect(page.locator('body')).not.toContainText(fixture.initialDealId);
      await realLogin(admin.page, fixture, staff, '/exchange-admin');
      await entitlement(admin.page, fixture, '/exchange-admin');
      await settledHome(admin.page, fixture);
      await openDrawer(admin.page);
      const link = admin.page.locator('#ef-mobile-exchange-preview');
      await expect(link).toHaveText('Exchange admin preview');
      await expect(link).toHaveAttribute('href', '/exchange-admin');
      await expect(admin.page.locator(previewLinks)).toHaveCount(1);
      await link.click();
      await expect(
        admin.page.getByRole('main').getByRole('heading', { name: 'Exchange administration' })
      ).toBeVisible();
      await assertNoOverflow(admin.page);
    } finally {
      await Promise.all([context.close(), admin.context.close()]);
    }
  });
});
