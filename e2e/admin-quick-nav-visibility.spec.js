import { expect, test } from '@playwright/test';

const origin = 'https://admin-quick-nav-visibility.test';
const scripts = ['/assets/js/admin-navbar.js', '/assets/js/admin-shared.js'];
const badges = {
  navBadgeSuppliers: '/admin-suppliers',
  navBadgePackages: '/admin-packages',
  navBadgePublicCalendar: '/admin-public-calendar',
  navBadgeModeration: '/admin-moderation',
  openTicketsBadge: '/admin-tickets',
  navBadgeLocations: '/admin-locations',
};
const empty = {
  suppliers: 0,
  packages: 0,
  publicCalendarRequests: 0,
  reviews: 0,
  photos: 0,
  reports: 0,
  tickets: 0,
  externalContacts: 0,
  locations: 0,
};

async function fixture(page) {
  const state = {
    pending: {
      suppliers: 3,
      packages: 4,
      publicCalendarRequests: 2,
      reviews: 1,
      photos: 2,
      reports: 3,
      tickets: 2,
      externalContacts: 1,
      locations: 5,
    },
    openTickets: 7,
    failed: false,
    requests: 0,
    failures: 0,
    writes: [],
  };
  page.on('console', message => {
    if (message.text().includes('Failed to fetch badge counts')) state.failures++;
  });
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== 'GET') {
      state.writes.push(url.pathname);
      return route.abort();
    }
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
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: { user: { id: 'fixture-admin', role: 'admin', name: 'Fixture Admin' } },
      });
    if (url.pathname.endsWith('/badge-counts')) {
      state.requests++;
      if (state.failed) return route.fulfill({ status: 503, json: { error: 'Fixture outage' } });
      return route.fulfill({ json: { pending: state.pending, openTickets: state.openTickets } });
    }
    return route.fulfill({ json: { counts: {}, items: [], notifications: [] } });
  });
  return state;
}

async function expectCounts(page, values) {
  for (const [id, href] of Object.entries(badges)) {
    const badge = page.locator('#' + id);
    await expect(badge).toHaveCount(1);
    await expect(badge.locator('..')).toHaveAttribute('href', href);
    if (values[id] === 0) {
      await expect(badge).toBeHidden();
      await expect(badge).toHaveJSProperty('hidden', true);
    } else {
      await expect(badge).toBeVisible();
      await expect(badge).toHaveJSProperty('hidden', false);
      await expect(badge).toHaveText(String(values[id]));
      const withinTile = await badge.evaluate(el => {
        const badgeRect = el.getBoundingClientRect();
        const tileRect = el.parentElement.getBoundingClientRect();
        return (
          badgeRect.left >= tileRect.left - 1 &&
          badgeRect.right <= tileRect.right + 1 &&
          badgeRect.top >= tileRect.top - 1 &&
          badgeRect.bottom <= tileRect.bottom + 1
        );
      });
      expect(withinTile).toBe(true);
    }
  }
}

test('positive Quick Nav counters appear on their existing cards at all widths and follow existing count refreshes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  await page.clock.install();
  await page.goto(origin + '/admin');
  await page.locator('#adminQuickNavBtn').click();
  const positive = {
    navBadgeSuppliers: 3,
    navBadgePackages: 4,
    navBadgePublicCalendar: 2,
    navBadgeModeration: 6,
    openTicketsBadge: 3,
    navBadgeLocations: 5,
  };
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCounts(page, positive);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(2);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  state.pending = { ...empty };
  state.openTickets = 0;
  await page.clock.fastForward(61000);
  await expect.poll(() => page.evaluate(() => window.AdminPendingCounts)).toEqual(empty);
  await expectCounts(page, Object.fromEntries(Object.keys(badges).map(id => [id, 0])));

  state.pending = { ...empty, suppliers: 2, photos: 1, externalContacts: 2 };
  state.openTickets = 7;
  await page.clock.fastForward(61000);
  // Preserve the existing endpoint's openTickets fallback and aggregation.
  const restored = {
    navBadgeSuppliers: 2,
    navBadgePackages: 0,
    navBadgePublicCalendar: 0,
    navBadgeModeration: 1,
    openTicketsBadge: 9,
    navBadgeLocations: 0,
  };
  await expect.poll(() => page.evaluate(() => window.AdminPendingCounts)).toEqual(state.pending);
  await expectCounts(page, restored);

  // This visual-only fix intentionally preserves the existing failure behavior.
  const priorRequests = state.requests;
  const priorFailures = state.failures;
  state.failed = true;
  await page.clock.fastForward(61000);
  await expect.poll(() => state.requests).toBeGreaterThan(priorRequests);
  await expect.poll(() => state.failures).toBeGreaterThan(priorFailures);
  await expectCounts(page, restored);
  await expect.poll(() => page.evaluate(() => window.AdminPendingCounts)).toEqual(state.pending);
  // Missing count fields still use the existing fallback (not a new status policy).
  state.failed = false;
  state.pending = {};
  state.openTickets = 0;
  await page.clock.fastForward(61000);
  await expect.poll(() => page.evaluate(() => window.AdminPendingCounts)).toEqual({});
  await expectCounts(page, Object.fromEntries(Object.keys(badges).map(id => [id, 0])));
  expect(state.writes).toEqual([]);
});
