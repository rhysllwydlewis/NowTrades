'use strict';

const { test: base, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const speakeasy = require('speakeasy');
const { hostedFixture } = require('../tests/helpers/exchange-hosted-fixture.cjs');

// All secrets and records here are synthetic, with a reserved .invalid HTTPS
// browser origin routed solely to the test's actual loopback gateway.
const test = base.extend({
  hosted: async ({ playwright }, use) => {
    if (!playwright.request) throw new Error('Playwright HTTP fixture support is required');
    const fixture = await hostedFixture();
    try {
      await use(fixture);
    } finally {
      await fixture.close();
    }
  },
});
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

async function browserApi(page, path, options = {}) {
  return page.evaluate(
    async ({ path, options }) => {
      const response = await fetch(path, { credentials: 'same-origin', ...options });
      const body = await response.json().catch(() => null);
      return { status: response.status, body };
    },
    { path, options }
  );
}
async function viewportNoOverflow(page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(1);
}
async function openDrawer(page) {
  await page.locator('#ef-bottom-menu:visible, #ef-mobile-toggle:visible').first().click();
  await expect(page.locator('#ef-mobile-menu')).toHaveAttribute('aria-hidden', 'false');
}
async function signedContext(browser, hosted, id, extra = {}) {
  const context = await hosted.browserContext(browser);
  await context.addCookies([
    {
      name: 'token',
      value: hosted.token(id, extra),
      url: hosted.origin,
      secure: true,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  return context;
}

test('public Exchange entry always works at desktop and phone widths while production trading is disabled', async ({
  browser,
  hosted,
}) => {
  hosted.configure({
    NODE_ENV: 'production',
    EXCHANGE_HOSTED_PREVIEW: 'false',
    EXCHANGE_MODE: 'disabled',
  });
  const context = await hosted.browserContext(browser, 1440);
  try {
    const page = await context.newPage();
    await page.goto(hosted.origin + '/');
    await page.locator('.ef-nav-more summary').click();
    const desktop = page
      .locator('.ef-nav-more')
      .getByRole('link', { name: 'Exchange', exact: true });
    await expect(desktop).toHaveAttribute('href', '/exchange-info');
    await desktop.click();
    await expect(page).toHaveURL(hosted.origin + '/exchange-info');
    const main = page.getByRole('main');
    await expect(
      main.getByRole('heading', { name: 'A private marketplace for heat pump credits.' })
    ).toBeVisible();
    await expect(main).toContainText('The preview is not yet open.');
    await expect(main.getByRole('link', { name: 'Sign in to preview' })).toHaveCount(0);
    await expect(main).not.toContainText(/Synthetic Hosted|SIM-HOSTED|£300,000|1,000 credits/i);
    await expect(main.locator('form')).toHaveCount(0);
    await viewportNoOverflow(page);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(hosted.origin + '/marketplace');
      await openDrawer(page);
      const link = page
        .locator('#ef-mobile-menu')
        .getByRole('link', { name: 'Exchange', exact: true });
      await expect(link).toHaveCount(1);
      await expect(link).toHaveAttribute('href', '/exchange-info');
      await viewportNoOverflow(page);
      await link.click();
      await expect(page).toHaveURL(hosted.origin + '/exchange-info');
      await expect(page.getByRole('main')).toContainText('The preview is not yet open.');
    }
    for (const url of ['/', '/suppliers', '/marketplace', '/pricing', '/exchange-info'])
      expect((await hosted.request(url)).status).toBe(200);
    for (const url of ['/exchange', '/exchange.html', '/exchange-admin', '/exchange-admin.html']) {
      const response = await hosted.request(url);
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toContain('no-store');
    }
    expect(await (await hosted.request(hosted.api + '/availability')).json()).toEqual({
      available: false,
    });
    expect((await hosted.request(hosted.api + '/workspace')).ok).toBe(false);
    expect(hosted.state.reads).toBe(0);
  } finally {
    await context.close();
  }
});

test('explicit hosted synthetic preview: guest sees sign-in, actual browser OTP establishes private session and CSRF-protected workspace', async ({
  browser,
  hosted,
}) => {
  const context = await hosted.browserContext(browser);
  try {
    const page = await context.newPage();
    await page.goto(hosted.origin + '/exchange-info');
    await expect(
      page.getByRole('main').getByRole('heading', { name: 'Restricted preview' })
    ).toBeVisible();
    const signin = page.getByRole('main').getByRole('link', { name: 'Sign in to preview' });
    await expect(signin).toHaveAttribute('href', '/auth?redirect=%2Fexchange-info');
    await signin.click();
    await expect(page).toHaveURL(/\/auth\?redirect=%2Fexchange-info/i);
    const login = page.locator('#login-form');
    await expect(login.locator('[type=submit]')).toBeEnabled();
    const user = hosted.users.get('buyer');
    await login.locator('#login-email').fill(user.email);
    await login.locator('#login-password').fill(hosted.password);
    await login.locator('[type=submit]').click();
    const otp = page.locator('#login-twofactor-form');
    await expect(otp).toBeVisible();
    expect((await browserApi(page, hosted.api + '/workspace')).status).not.toBe(200);
    await otp
      .locator('#login-twofactor-code')
      .fill(speakeasy.totp({ secret: user.secret, encoding: 'base32' }));
    await otp.locator('[type=submit]').click();
    await expect(page).toHaveURL(hosted.origin + '/exchange-info');
    const open = page.getByRole('main').getByRole('link', { name: 'Open Exchange preview' });
    await expect(open).toHaveAttribute('href', '/exchange');
    await open.click();
    await expect(page).toHaveURL(hosted.origin + '/exchange');
    await expect(
      page.getByRole('main').getByRole('heading', { name: 'Exchange overview' })
    ).toBeVisible();
    const session = await browserApi(page, hosted.api + '/session');
    expect(session.status).toBe(200);
    expect(session.body.authenticated).toBe(true);
    const initial = await browserApi(page, hosted.api + '/workspace');
    expect(initial.status).toBe(200);
    expect(initial.body.mode).toBe('sandbox');
    expect(initial.body.organisation.legalName).toContain('Synthetic Hosted buyer');
    expect(initial.body.deals.find(d => d.id === hosted.dealId)).toMatchObject({
      status: 'OFFERED',
      quantityHalfUnits: 2000,
      quote: { unitPricePence: 30000 },
    });
    const request = {
      type: 'CREATE_ORDER',
      requestId: randomUUID(),
      payload: {
        side: 'buy',
        schemeYear: initial.body.deals[0].schemeYear,
        quantityHalfUnits: 31,
        minLotHalfUnits: 1,
        unitPricePence: 30000,
      },
    };
    const denied = await browserApi(page, hosted.api + '/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Exchange-Actor': 'buyer' },
      body: JSON.stringify(request),
    });
    expect(denied.status).toBe(403);
    await page.goto(hosted.origin + '/exchange#buy');
    const form = page.locator('form[data-form=create-order]');
    await expect(form).toBeVisible();
    await form.getByLabel('Credit quantity').fill('15.5');
    await form.getByLabel('Maximum price').fill('300');
    await form.getByLabel('I confirm').check();
    await form.getByRole('button', { name: 'Create request' }).click();
    await expect(page.getByRole('main')).toHaveAttribute('data-view', 'requests');
    const updated = await browserApi(page, hosted.api + '/workspace');
    expect(updated.body.orders).toHaveLength(initial.body.orders.length + 1);
    expect(updated.body.orders.some(o => o.quantityHalfUnits === 31)).toBe(true);
    expect(hosted.state.ordinaryAccess).toBe(0);
    expect(
      await page.getByRole('main').locator('a[href^="http://"],a[href^="https://"]').count()
    ).toBe(0);
    await page.goto(hosted.origin + '/exchange-info');
    await expect(
      page.getByRole('main').getByRole('link', { name: 'Open Exchange preview' })
    ).toHaveAttribute('href', '/exchange');
    expect((await hosted.request('/exchange-admin', { id: 'buyer' })).status).toBe(404);
    await viewportNoOverflow(page);
  } finally {
    await context.close();
  }
});

test('current synthetic allowlist, explicit MFA reauth and separate reviewer scope protect hosted records', async ({
  browser,
  hosted,
}) => {
  for (const id of ['ordinary', 'non-synthetic']) {
    const context = await signedContext(browser, hosted, id);
    try {
      const page = await context.newPage();
      await page.goto(hosted.origin + '/exchange-info');
      await expect(page.getByRole('main')).toContainText(
        'Your account does not have preview access.'
      );
      await expect(
        page.getByRole('main').getByRole('link', { name: /Open .*preview/i })
      ).toHaveCount(0);
      const nav = await browserApi(page, hosted.api + '/navigation');
      expect(nav.body).toEqual({ eligible: false });
      const workspace = await browserApi(page, hosted.api + '/workspace');
      expect([401, 403, 404]).toContain(workspace.status);
      for (const url of ['/exchange', '/exchange.html', '/exchange-admin', '/exchange-admin.html'])
        expect((await hosted.request(url, { id })).status).toBe(404);
    } finally {
      await context.close();
    }
  }
  const stale = {
    auth_time: Math.floor(Date.now() / 1000) - 901,
    auth_time_ms: Date.now() - 901000,
  };
  const staleContext = await signedContext(browser, hosted, 'buyer', stale);
  try {
    const page = await staleContext.newPage();
    await page.goto(hosted.origin + '/exchange-info');
    const reauth = page.getByRole('main').getByRole('link', { name: 'Verify and open preview' });
    await expect(reauth).toBeVisible();
    await expect(reauth).toHaveAttribute('href', '/exchange');
    const denied = await hosted.request('/exchange', { id: 'buyer', extra: stale });
    expect(denied.status).toBe(302);
    expect(denied.headers.get('location')).toContain('reauth=exchange');
    expect((await browserApi(page, hosted.api + '/workspace')).status).not.toBe(200);
    // The fixture's reserved HTTPS origin is remapped to localhost, not an
    // actual DNS/TLS service. Verify the real 302 above, then load its exact
    // canonical target without relying on Chromium redirect interception.
    await page.goto(hosted.origin + denied.headers.get('location'));
    await expect(page).toHaveURL(/\/auth\?.*reauth=exchange/);
    await expect(page.locator('#login-form')).toBeVisible();
  } finally {
    await staleContext.close();
  }
  const reviewer = await signedContext(browser, hosted, 'review-one');
  try {
    const page = await reviewer.newPage();
    await page.goto(hosted.origin + '/exchange-info');
    const open = page.getByRole('main').getByRole('link', { name: 'Open reviewer preview' });
    await expect(open).toHaveAttribute('href', '/exchange-admin');
    await open.click();
    await expect(
      page.getByRole('main').getByRole('heading', { name: 'Exchange administration' })
    ).toBeVisible();
    await viewportNoOverflow(page);
    const s = await browserApi(page, hosted.api + '/session');
    expect(s.body.actor.role).toBe('admin');
    expect(s.body.actor.id).toBe(hosted.users.get('review-one').id);
    for (const endpoint of ['/admin', '/admin.html', '/admin-users', '/api/v1/admin/status']) {
      expect((await hosted.request(endpoint, { id: 'review-one' })).status).toBe(404);
      expect((await hosted.request(endpoint, { id: 'site-admin' })).status).toBe(200);
    }
    expect(
      (
        await hosted.request('/api/v1/admin/status', {
          id: 'review-one',
          method: 'POST',
          body: { test: true },
        })
      ).status
    ).toBe(404);
    const providerAttempt = await browserApi(page, hosted.api + '/commands', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': s.body.csrfToken,
        'X-Exchange-Actor': hosted.users.get('review-one').id,
      },
      body: JSON.stringify({
        type: 'PROVIDER_FUNDED',
        requestId: randomUUID(),
        payload: {
          dealId: hosted.dealId,
          amountPence: 30809232,
          currency: 'GBP',
          cleared: true,
          protected: true,
          payerRegistryId: 'SIM-HOSTED-BUYER',
        },
      }),
    });
    expect([400, 403, 404, 409, 422]).toContain(providerAttempt.status);
    expect(providerAttempt.body?.code).not.toBe('SESSION_CHANGED');
    const workspace = await browserApi(page, hosted.api + '/workspace');
    expect(workspace.body.deals.find(d => d.id === hosted.dealId).status).toBe('OFFERED');
    hosted.configure({ EXCHANGE_HOSTED_PREVIEW: 'false', EXCHANGE_MODE: 'disabled' });
    expect((await hosted.request('/admin', { id: 'review-one' })).status).toBe(404);
    expect((await hosted.request('/admin', { id: 'site-admin' })).status).toBe(200);
  } finally {
    await reviewer.close();
  }
});

test('hosted gateway marker, readiness, exact origin/host and production mode fail closed before private state access', async ({
  hosted,
}) => {
  expect(await (await hosted.request(hosted.api + '/availability')).json()).toEqual({
    available: true,
  });
  const deniedRequests = [
    { headers: { Host: 'other.example.invalid', 'X-Forwarded-Host': hosted.host } },
    { headers: { Origin: 'https://other.example.invalid', 'Sec-Fetch-Site': 'cross-site' } },
    { headers: { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors' } },
  ];
  for (const options of deniedRequests) {
    const response = await hosted.request(hosted.api + '/workspace', { id: 'buyer', ...options });
    expect(response.status).not.toBe(200);
  }
  expect(hosted.state.reads).toBe(0);
  for (const marker of ['ready', 'gateway', 'storeReady']) {
    hosted.state[marker] = false;
    expect(await (await hosted.request(hosted.api + '/availability')).json()).toEqual({
      available: false,
    });
    expect((await hosted.request(hosted.api + '/workspace', { id: 'buyer' })).ok).toBe(false);
    expect((await hosted.request('/exchange', { id: 'buyer' })).status).not.toBe(200);
    hosted.state[marker] = true;
  }
  hosted.configure({ NODE_ENV: 'production' });
  expect(await (await hosted.request(hosted.api + '/availability')).json()).toEqual({
    available: false,
  });
  expect((await hosted.request('/exchange', { id: 'buyer' })).status).toBe(404);
  expect((await hosted.request('/exchange-admin', { id: 'review-one' })).status).toBe(404);
  expect((await hosted.request(hosted.api + '/workspace', { id: 'buyer' })).ok).toBe(false);
  expect(hosted.state.reads).toBe(0);
  expect(hosted.state.ordinaryAccess).toBe(0);
});

test('private participant and reviewer can sign out securely and immediately clear other open workspace tabs', async ({
  browser,
  hosted,
}) => {
  for (const [persona, role, path] of [
    ['buyer', 'member', '/exchange#security'],
    ['review-one', 'admin', '/exchange-admin#overview'],
  ]) {
    const context = await signedContext(browser, hosted, persona);
    try {
      const page = await context.newPage();
      const secondTab = await context.newPage();
      await secondTab.goto(
        hosted.origin + (role === 'member' ? '/exchange#overview' : '/exchange-admin#overview')
      );
      await expect(secondTab.getByRole('main').locator('h1')).toContainText(
        role === 'member' ? 'Exchange overview' : 'Exchange administration'
      );
      await page.goto(hosted.origin + path);
      if (role === 'admin') {
        await expect(page.getByRole('link', { name: 'NowTrades Exchange' })).toHaveAttribute(
          'href',
          '/exchange-info'
        );
        expect((await hosted.request('/exchange-info', { id: persona })).status).toBe(200);
      }
      const openSignOut = async () => {
        if (role === 'admin')
          await page.getByRole('button', { name: 'AD, staff session details' }).click();
        return page.getByRole('button', { name: 'Sign out', exact: true });
      };
      // A server failure is not presented as successful sign-out or a redirect.
      await page.route('**/api/v1/auth/logout', route =>
        route.fulfill({ status: 503, json: { error: 'Synthetic unavailable' } })
      );
      await (await openSignOut()).click();
      await expect(page).toHaveURL(hosted.origin + path);
      await expect(
        page.getByText('Sign-out could not be confirmed. Please try again.')
      ).toBeVisible();
      await page.unroute('**/api/v1/auth/logout');
      const submitted = page.waitForRequest(
        req => new URL(req.url()).pathname === '/api/v1/auth/logout'
      );
      await (await openSignOut()).click();
      const request = await submitted;
      expect(request.method()).toBe('POST');
      expect((await request.allHeaders())['x-csrf-token']).toMatch(/^[a-f0-9]{64}$/);
      await expect(page).toHaveURL(hosted.origin + '/auth?redirect=%2Fexchange-info');
      expect((await context.cookies(hosted.origin)).some(cookie => cookie.name === 'token')).toBe(
        false
      );
      await expect(secondTab.getByRole('main').locator('h1')).toContainText(
        role === 'member' ? 'Sign in to Exchange' : 'Sign in to Exchange administration'
      );
      expect((await browserApi(secondTab, hosted.api + '/workspace')).status).not.toBe(200);
    } finally {
      await context.close();
    }
  }
});
