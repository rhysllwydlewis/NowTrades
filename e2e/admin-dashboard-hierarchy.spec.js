import { test, expect } from '@playwright/test';
import { providerReport } from './helpers/stripe-report-fixture';

const origin = 'https://admin-hierarchy-fixture.test';
const actor = { id: 'fixture-admin', role: 'admin', name: 'Fixture Admin' };

async function mount(page, options = {}) {
  let messages = 0;
  let navigations = 0;
  let availability = 0;
  const scripts = [
    '/assets/js/admin-navbar.js',
    '/assets/js/admin-shared.js',
    '/assets/js/pages/admin-init.js',
    '/assets/js/utils/admin-stripe-reporting.js',
    '/assets/js/pages/admin-messages-init.js',
    '/assets/js/pages/admin-exchange-nav.js',
  ];
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin || req.method() !== 'GET') return route.abort();
    if (url.pathname === '/admin')
      return route.fulfill({ path: 'public/admin.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      url.pathname.endsWith('.css') ||
      url.pathname.endsWith('.svg')
    )
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: actor } });
    if (url.pathname.endsWith('/availability')) {
      availability++;
      return route.fulfill({ json: { available: options.available !== false } });
    }
    if (url.pathname.endsWith('/navigation')) {
      navigations++;
      if (options.pending) await options.pending;
      return route.fulfill({ json: options.navigation || { eligible: false } });
    }
    if (url.pathname.endsWith('/admin/users/summary'))
      return route.fulfill({ json: { total: 1, suppliers: { total: 0 }, byRole: {}, health: {} } });
    if (url.pathname.endsWith('/admin/users/list'))
      return route.fulfill({ json: { items: [{ ...actor, email: 'fixture@example.invalid' }] } });
    if (url.pathname.endsWith('/admin/stripe-analytics'))
      return route.fulfill({
        json: options.stripe || { available: false, status: 'not_configured' },
      });
    if (url.pathname.endsWith('/v2/admin/revenue'))
      return route.fulfill({ json: options.revenue || {} });
    if (url.pathname.endsWith('/admin/metrics'))
      return route.fulfill({
        json: {
          counts: { usersTotal: 1, activePackages: 0, suppliersTotal: 0, ...options.counts },
        },
      });
    if (url.pathname.endsWith('/admin/overview/queue-counts')) {
      return route.fulfill({
        status: options.queueReceipt?.status || 200,
        json: options.queueReceipt?.json || {
          counts: { photos: 0, reviews: 0, reports: 0, suppliers: 0 },
        },
      });
    }
    if (url.pathname.endsWith('/admin/conversations')) {
      messages++;
      return route.fulfill({
        json: {
          conversations: options.conversations || [],
          total: options.conversations?.length || 0,
        },
      });
    }
    return route.fulfill({
      json: {
        count: 0,
        photos: [],
        reviews: [],
        items: [],
        notifications: [],
        total: 0,
        csrfToken: 'fixture',
      },
    });
  });
  await page.goto(origin + '/admin');
  return {
    messages: () => messages,
    navigations: () => navigations,
    availability: () => availability,
  };
}

test('dashboard tasks and contextual routes fit phone, tablet and desktop; disclosures retain actions', async ({
  page,
}) => {
  const calls = await mount(page);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      page.getByRole('heading', { name: 'Verification & moderation queues' })
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Workload by area' })).toBeVisible();
    await expect(page.locator('#quick-actions-heading')).toHaveCount(0);
    await expect(page.locator('#reviewReportsBtn')).toHaveAttribute(
      'href',
      '/admin-moderation?tab=reports'
    );
    await expect(page.locator('#packageManagementBtn')).toBeVisible();
    await expect(page.locator('#messageModerationSection')).not.toHaveAttribute('open', '');
    await expect(page.locator('#msgModerationSearch')).toBeHidden();
    await expect(page.locator('#createUserBtn')).toBeHidden();
    await expect(page.locator('#downloadAllJson')).toBeHidden();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(2);
  }
  expect(calls.messages()).toBe(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#messageModerationSection > summary').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#msgModerationSearch')).toBeVisible();
  await expect.poll(calls.messages).toBe(1);
  await page.locator('#messageModerationSection > summary').click();
  await page.locator('#recentUsersSection > summary').click();
  await expect(page.locator('#createUserBtn')).toBeVisible();
  await page.locator('#recentUsersSection > summary').click();
  await page.locator('.adh-exports > summary').click();
  await expect(page.locator('#downloadAllJson')).toBeVisible();
  await page.locator('.adh-exports > summary').click();
  await page.locator('#adminQuickNavBtn').click();
  for (const href of [
    '/admin-homepage',
    '/admin-settings',
    '/admin-content',
    '/admin-media',
    '/admin-search',
    '/admin-analytics',
    '/admin-emails',
  ]) {
    await expect(page.locator('#adminQuickNav a[href="' + href + '"]')).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await page.locator('html').evaluate(el => {
    el.style.fontSize = '200%';
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  ).toBeLessThanOrEqual(2);
});

test('scoped dashboard counts distinguish confirmed zero, malformed and failed receipts', async ({
  page,
}) => {
  const options = {
    counts: { pendingSuppliers: '0', pendingPackages: -1 },
    queueReceipt: { json: { counts: { photos: '1', reviews: 1, reports: null, suppliers: 0 } } },
  };
  await mount(page, options);
  await expect(page.locator('#adhNext')).toContainText('Some counts are unavailable.');
  await expect(page.locator('#adhPendingPhotosCount')).toHaveText('—');
  await expect(page.locator('#pendingReviewsCount')).toHaveText('1');
  await expect(page.locator('#pendingReportsCount')).toHaveText('—');
  await expect(page.locator('#pendingSupplierVerificationCount')).toHaveText('0');
  await expect(page.locator('#pendingSuppliersCount')).toHaveText('—');
  await expect(page.locator('#pendingPackagesCount')).toHaveText('—');
  await expect(page.locator('#totalSuppliersChange')).toHaveText('—');
  await expect(page.locator('#status')).toHaveText('Dashboard loaded with warnings.');
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      page.getByRole('heading', { name: 'Verification & moderation queues' })
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(2);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('html').evaluate(el => {
    el.style.fontSize = '200%';
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  ).toBeLessThanOrEqual(2);
  await page.locator('html').evaluate(el => {
    el.style.fontSize = '';
  });
  await expect(page.locator('#refreshBtn')).not.toHaveAttribute('aria-disabled', 'true');
  options.counts = { pendingSuppliers: 0, pendingPackages: 0 };
  options.queueReceipt = {
    json: { success: false, counts: { photos: 0, reviews: 0, reports: 0, suppliers: 0 } },
  };
  await page.locator('#refreshBtn').click();
  await expect(page.locator('#adhNext')).toContainText('Some queue counts could not be loaded');
  await expect(page.locator('#adhPendingPhotosCount')).toHaveText('—');
  await expect(page.locator('#refreshBtn')).not.toHaveAttribute('aria-disabled', 'true');
  options.queueReceipt = { json: { counts: { photos: 0, reviews: 0, reports: 0, suppliers: 0 } } };
  await page.locator('#refreshBtn').click();
  await expect(page.locator('#adhNext')).toHaveText('No items in the four queues below.');
  await expect(page.locator('#adhPendingPhotosCount')).toHaveText('0');
  await expect(page.locator('#pendingSuppliersCount')).toHaveText('0');
  await expect(page.locator('#totalSuppliersChange')).toHaveText('None awaiting approval');
});

test('only the affirmative staff navigation hint shows a restricted Exchange link', async ({
  page,
}) => {
  await mount(page, {
    navigation: { eligible: true, target: '/exchange-admin', requiresReauth: true },
  });
  const link = page.locator('#adhExchangeLink');
  await expect(link).toBeVisible();
  await expect(link).toHaveText('Verify and open Exchange');
  await expect(link).toHaveAttribute('href', '/exchange-admin');
  await page.evaluate(() => window.dispatchEvent(new Event('eventflow-logout-confirmed')));
  await expect(link).toBeHidden();
  expect(await link.getAttribute('href')).toBeNull();
});

test('a participant hint does not expose an Exchange staff link', async ({ page }) => {
  const calls = await mount(page, { navigation: { eligible: true, target: '/exchange' } });
  await expect.poll(calls.navigations).toBe(1);
  await expect(page.locator('#adhExchangeLink')).toBeHidden();
  expect(await page.locator('#adhExchangeLink').getAttribute('href')).toBeNull();
});

test('a delayed affirmative navigation response cannot restore a signed-out link', async ({
  page,
}) => {
  let complete;
  const pending = new Promise(resolve => {
    complete = resolve;
  });
  const calls = await mount(page, {
    pending,
    navigation: { eligible: true, target: '/exchange-admin' },
  });
  await expect.poll(calls.navigations).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('eventflow-logout-confirmed')));
  complete();
  await expect(page.locator('#adhExchangeLink')).toBeHidden();
  expect(await page.locator('#adhExchangeLink').getAttribute('href')).toBeNull();
});

test('unavailable preview skips navigation and keeps the Exchange link hidden', async ({
  page,
}) => {
  const calls = await mount(page, { available: false });
  await expect.poll(calls.availability).toBe(1);
  await expect(page.locator('#adhExchangeLink')).toBeHidden();
  expect(await page.locator('#adhExchangeLink').getAttribute('href')).toBeNull();
  expect(calls.navigations()).toBe(0);
});

test('dashboard message context labels use current terminology without duplicate chips', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await mount(page, {
    conversations: [
      {
        _id: 'fixture-service-conversation',
        context: { type: 'package', packageId: 'fixture-service', supplierId: 'fixture-trade' },
        participants: [{ displayName: 'Service fixture' }],
        updatedAt: '2026-12-01T10:00:00Z',
      },
      {
        _id: 'fixture-trade-conversation',
        context: { type: 'supplier_profile', supplierId: 'fixture-trade' },
        participants: [{ displayName: 'Trade fixture' }],
        updatedAt: '2026-12-01T10:00:00Z',
      },
      {
        _id: 'fixture-enquiry-conversation',
        context: { type: 'find_a_supplier' },
        participants: [{ displayName: 'Enquiry fixture' }],
        updatedAt: '2026-12-01T10:00:00Z',
      },
    ],
  });
  await page.locator('#messageModerationSection > summary').click();
  const table = page.locator('#msgModerationBody');
  const service = table.getByRole('row').filter({ hasText: 'Service fixture' });
  const trade = table.getByRole('row').filter({ hasText: 'Trade fixture' });
  await expect(service.getByText('Service', { exact: true })).toHaveCount(1);
  await expect(service.getByText('Trade business', { exact: true })).toHaveCount(1);
  await expect(service.locator('.adh-chip')).toHaveCount(2);
  await expect(trade.getByText('Trade business', { exact: true })).toHaveCount(1);
  await expect(trade.locator('.adh-chip')).toHaveCount(1);
  await expect(table.getByText('Find a trade business', { exact: true })).toBeVisible();
  await expect(service.getByRole('link', { name: 'Open', exact: true })).toBeVisible();
});

test('dashboard preserves provider currencies and separately labels local fallback', async ({
  page,
}) => {
  const options = { stripe: providerReport(true), revenue: { revenue: { mrr: 27 } } };
  await mount(page, options);
  await expect(page.locator('#totalRevenueLabel')).toHaveText('Net receipts (30 days)');
  await expect(page.locator('#totalRevenueCount')).toHaveText('£120.00 JPY 800 USD 18.00');
  await expect(page.locator('#totalRevenueChange')).toContainText('Stripe');
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(2);
  }
  options.stripe = { available: false, reportAvailable: false, status: 'incomplete' };
  await page.evaluate(() => window.refreshDashboardData());
  await expect(page.locator('#totalRevenueLabel')).toHaveText('Monthly recurring revenue');
  await expect(page.locator('#totalRevenueCount')).toHaveText('£27.00');
  await expect(page.locator('#totalRevenueChange')).toContainText('Stripe incomplete');
});
