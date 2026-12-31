'use strict';

const { test, expect } = require('@playwright/test');
const { PLAN_PRESENTATION } = require('../config/billingPlans');

// Real account-page scripts and CSS; only the billing/account APIs are replaced.
// Block non-site requests. No provider or external account is used in this run.
async function openAccount(
  page,
  context,
  baseURL,
  { role = 'supplier', status = 200, state = 'open', paid = null } = {}
) {
  let pending = {
    attemptId: 'synthetic-attempt',
    planId: 'pro',
    billingInterval: 'year',
    state,
  };
  const posts = [];
  await context.addCookies([
    { name: 'test_auth', value: 'owner', url: baseURL },
    { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
  ]);
  const origin = new URL(baseURL).origin;
  await page.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  await page.route('**/api/**', async route => {
    const req = route.request();
    const pathname = new URL(req.url()).pathname;
    const json = (body, code = 200) => route.fulfill({ status: code, json: body });
    if (req.method() === 'POST')
      posts.push({ pathname, body: req.postDataJSON(), token: req.headers()['x-csrf-token'] });
    if (pathname.endsWith('/auth/me')) return json({ user: { id: 'fixture', role } });
    if (pathname.includes('csrf-token')) return json({ csrfToken: 'synthetic-token' });
    if (pathname === '/api/v2/subscriptions/me')
      return json(paid ? paid.read() : { plan: 'free', subscription: null }, status);
    if (pathname === '/api/v2/subscriptions/checkout-intent')
      return json({ intent: paid ? null : pending });
    if (paid && pathname === '/api/v2/subscriptions/paid-fixture/downgrade') {
      const result = paid.change(req.postDataJSON());
      return json(result.body, result.status);
    }
    if (pathname === '/api/v2/subscriptions/checkout-intent/recheck') {
      pending = null;
      return json({ closed: true });
    }
    if (pathname === '/api/v2/subscriptions/checkout-intent/cancel') {
      pending = null;
      return json({ cancelled: true });
    }
    if (pathname === '/api/v2/subscriptions/plans') {
      return json({
        billing: Object.entries(PLAN_PRESENTATION).map(([tier, presentation]) => ({
          tier,
          presentation,
          checkout: tier !== 'free',
          intervals: { month: tier !== 'free', year: tier !== 'free' },
        })),
      });
    }
    return json({}, 404);
  });
  await page.goto('/supplier/subscription.html', { waitUntil: 'domcontentloaded' });
  return posts;
}

for (const width of [320, 390, 768, 1440]) {
  test(
    'pending trade checkout can be cancelled without another purchase at ' + width + 'px',
    async ({ page, context, baseURL }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      const posts = await openAccount(page, context, baseURL);
      const banner = page.getByRole('region', { name: 'Pending checkout' });
      await expect(banner).toContainText('Professional checkout', { timeout: 15000 });
      await expect(banner).toContainText('Annual');
      await expect(banner.getByRole('button', { name: 'Continue checkout' })).toBeEnabled();
      const otherPlan = page.locator('[data-pricing-plan="pro_plus"]');
      await expect(otherPlan).toBeDisabled();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      ).toBe(true);
      await banner.scrollIntoViewIfNeeded();
      if (process.env.BILLING_VISUAL_EVIDENCE === 'true') {
        const image = testInfo.outputPath('pending-checkout-' + width + '.png');
        await page.screenshot({ path: image, animations: 'disabled', timeout: 45000 });
        await testInfo.attach('pending-checkout-' + width, {
          path: image,
          contentType: 'image/png',
        });
      }
      const cancel = banner.getByRole('button', { name: 'Cancel checkout' });
      await cancel.focus();
      await page.keyboard.press('Enter');
      await expect(banner).toBeHidden();
      await expect(otherPlan).toBeEnabled();
      await expect(page.locator('#billing-notice')).toBeFocused();
      expect(posts).toEqual([
        {
          pathname: '/api/v2/subscriptions/checkout-intent/cancel',
          body: { attemptId: 'synthetic-attempt' },
          token: 'synthetic-token',
        },
      ]);
    }
  );
}

test('unverified billing status never makes a paid plan actionable', async ({
  page,
  context,
  baseURL,
}) => {
  const posts = await openAccount(page, context, baseURL, { status: 503 });
  await expect(page.locator('#error-message')).toBeVisible();
  await expect(page.locator('[data-pricing-plan="pro"]')).toBeDisabled();
  await expect(page.getByRole('region', { name: 'Pending checkout' })).toBeHidden();
  expect(posts).toEqual([]);
});

test('ended completed checkout can be rechecked without creating a new purchase', async ({
  page,
  context,
  baseURL,
}) => {
  const posts = await openAccount(page, context, baseURL, { state: 'completed' });
  const banner = page.getByRole('region', { name: 'Pending checkout' });
  const recheck = banner.getByRole('button', { name: 'Check subscription' });
  await expect(recheck).toBeEnabled();
  await expect(page.locator('[data-pricing-plan="pro"]')).toBeDisabled();
  await recheck.click();
  await expect(banner).toBeHidden();
  await expect(page.locator('[data-pricing-plan="pro"]')).not.toBeDisabled();
  expect(posts.map(p => p.pathname)).toEqual(['/api/v2/subscriptions/checkout-intent/recheck']);
});

for (const width of [320, 1440]) {
  test(
    'checkout return directs users to their actual billing status at ' + width + 'px',
    async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height: 900 });
      await context.addCookies([
        { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
      ]);
      await page.route(
        url => url.origin !== new URL(baseURL).origin,
        route => route.abort()
      );
      await page.route('**/api/**', route => route.fulfill({ status: 503, json: {} }));
      const target =
        width === 320 ? '/payment-success?session_id=fixture-return' : '/payment-success';
      await page.goto(target, { waitUntil: 'domcontentloaded' });
      const main = page.locator('main');
      await expect(main.getByRole('heading', { name: 'Check your payment' })).toBeVisible();
      await expect(
        main.getByText('We cannot confirm your payment here.', { exact: false })
      ).toBeVisible();
      await expect(main.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
        'href',
        '/supplier/subscription'
      );
      await expect(main).not.toContainText(/payment successful|transaction has been completed/i);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true
      );
    }
  );
}

for (const status of [200, 503]) {
  test(
    'dashboard checkout notice is truthful when refresh returns ' + status,
    async ({ page, context, baseURL }) => {
      let refreshes = 0;
      await context.addCookies([
        { name: 'test_auth', value: 'owner', url: baseURL },
        { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
      ]);
      await page.route(
        url => url.origin !== new URL(baseURL).origin,
        route => route.abort()
      );
      await page.route('**/api/**', route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname.endsWith('/auth/me')) {
          return route.fulfill({
            json: { user: { id: 'fixture', role: 'supplier', email: 'fixture@example.invalid' } },
          });
        }
        if (pathname.includes('csrf-token')) {
          return route.fulfill({ json: { csrfToken: 'synthetic-token' } });
        }
        if (pathname === '/api/v1/me/subscription/upgrade') {
          refreshes++;
          return route.fulfill({ status, json: status === 200 ? { ok: true, tier: 'free' } : {} });
        }
        return route.fulfill({ json: {} });
      });
      await page.goto('/dashboard-supplier.html?billing=success', {
        waitUntil: 'domcontentloaded',
      });
      const notice = page.locator('#sdh-checkout-return');
      await expect(notice).toBeVisible();
      await expect(notice).toContainText(
        status === 200
          ? 'Check your subscription for the latest status.'
          : 'Could not refresh billing status. Check your subscription before trying again.'
      );
      await expect(notice).not.toContainText(/subscription is now active/i);
      await expect(notice.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
        'href',
        '/supplier/subscription'
      );
      expect(refreshes).toBe(1);
      await expect(page).not.toHaveURL(/billing=success/);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(notice).toBeHidden();
      expect(refreshes).toBe(1);
    }
  );
}

test('failed paid downgrade refreshes the canonical state and does not show a scheduled receipt', async ({
  page,
  context,
  baseURL,
}) => {
  let confirm = false,
    reads = 0,
    pending = null;
  const current = {
    id: 'paid-fixture',
    stripeSubscriptionId: 'sub_fixture',
    plan: 'pro_plus',
    status: 'active',
    billingInterval: 'month',
    currentPeriodEnd: new Date(Date.now() + 86400000).toISOString(),
  };
  const posts = await openAccount(page, context, baseURL, {
    paid: {
      read: () => {
        reads++;
        return {
          plan: 'pro_plus',
          subscription: { ...current, pendingPlan: pending, cancelAtPeriodEnd: Boolean(pending) },
        };
      },
      change: body => {
        expect(body.newPlan).toBe('free');
        if (!confirm)
          return {
            status: 503,
            body: {
              code: 'BILLING_CHANGE_UNCONFIRMED',
              error: 'Billing could not confirm the change.',
            },
          };
        pending = 'free';
        return { status: 200, body: { success: true } };
      },
    },
  });
  const starter = page.getByText('Downgrade to Starter', { exact: true });
  await starter.click();
  await expect(page.locator('#error-message')).toContainText('could not confirm');
  await expect.poll(() => reads).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#current-subscription-status')).not.toContainText('scheduled');
  await expect(page.locator('[data-pricing-plan="pro_plus"]')).toHaveText('Current plan');
  await expect(page.getByRole('button', { name: 'Manage billing', exact: true })).toBeEnabled();
  confirm = true;
  await starter.click();
  await expect(page.locator('#current-subscription-status')).toContainText(
    'Downgrade to Starter scheduled'
  );
  await expect(page.locator('[data-pricing-plan="pro_plus"]')).toHaveText('Current plan');
  await expect(page.getByRole('button', { name: 'Manage billing', exact: true })).toBeEnabled();
  expect(posts.filter(p => p.pathname.endsWith('/downgrade'))).toHaveLength(2);
});

for (const width of [320, 390, 768, 1440]) {
  test(
    'current subscription and billing action are above the plans at ' + width + 'px',
    async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height: 844 });
      const paid = {
        read: () => ({
          plan: 'pro_plus',
          subscription: {
            id: 'paid-fixture',
            plan: 'pro_plus',
            status: 'active',
            stripeSubscriptionId: 'sub_fixture',
            currentPeriodEnd: new Date(Date.now() + 86400000).toISOString(),
            billingInterval: 'month',
          },
        }),
      };
      const posts = await openAccount(page, context, baseURL, { paid });
      const header = page.locator('#account-current-plan');
      await expect(header).toContainText('Current plan: Professional Plus');
      const button = header.getByRole('button', { name: 'Manage billing' });
      await expect(button).toBeEnabled();
      const bounds = await button.boundingBox();
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.y + bounds.height).toBeLessThan(844);
      await page.getByRole('switch').click();
      await expect(header).toContainText('Current plan: Professional Plus');
      await button.focus();
      await page.keyboard.press('Enter');
      await expect
        .poll(() => posts.filter(p => p.pathname.includes('create-portal-session')).length)
        .toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true
      );
    }
  );
}

test('granted access links to support instead of inventing a renewal or billing portal', async ({
  page,
  context,
  baseURL,
}) => {
  const ends = new Date(Date.now() + 86400000).toISOString();
  await openAccount(page, context, baseURL, {
    paid: {
      read: () => ({
        plan: 'pro',
        subscription: { id: 'local-grant', plan: 'pro', status: 'active', currentPeriodEnd: ends },
      }),
    },
  });
  const summary = page.locator('#account-current-plan');
  await expect(summary).toContainText('Current access: Professional');
  await expect(summary.getByRole('link', { name: 'Contact support' })).toHaveAttribute(
    'href',
    '/contact'
  );
  await expect(page.getByRole('button', { name: 'Manage billing' })).toHaveCount(0);
  await expect(page.locator('[data-plan="pro"] [data-pricing-account-notice]')).toContainText(
    'Access ends '
  );
  await expect(page.locator('[data-pricing-plan="pro_plus"]')).toBeDisabled();
});

test('a higher grant keeps the separate lower paid contract reachable by keyboard', async ({
  page,
  context,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const paid = {
    read: () => ({
      plan: 'pro_plus',
      subscription: { id: 'higher-grant', plan: 'pro_plus', status: 'active' },
      billingRecoveryRequired: true,
      billingRecoveryPlan: 'pro',
      billingSubscriptionId: 'billed-pro',
    }),
  };
  const posts = await openAccount(page, context, baseURL, { paid });
  const status = page.locator('#current-subscription-status');
  await expect(status).toContainText('Current access: Professional Plus');
  await expect(status).toContainText('billing contract is for Professional.');
  const manage = status.getByRole('button', { name: 'Manage billing' });
  await expect(manage).toBeEnabled();
  await manage.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(() =>
      posts
        .filter(x => x.pathname.includes('create-portal-session'))
        .map(x => x.body.subscriptionId)
    )
    .toEqual(['billed-pro']);
  await expect(page.locator('[data-pricing-plan="starter"]')).toBeDisabled();
});
