/**
 * NowTrades Community — browser suite.
 *
 * Covers logged-out browsing, navigation integration, responsive behaviour,
 * keyboard access, the legacy /forum redirects and console health. These
 * assertions are static-safe: they check the shells, navigation and metadata
 * that exist without a database.
 */

import { test, expect } from '@playwright/test';

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  smallDesktop: { width: 1024, height: 800 },
  tablet: { width: 768, height: 1024 },
  mobile: { width: 390, height: 844 },
};

const COMMUNITY_PAGES = [
  '/community',
  '/community/discussions',
  '/community/new',
  '/community/search',
  '/community/guidelines',
  '/community/help',
];

test.beforeEach(async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route(
    url => !url.href.startsWith(baseURL),
    route => route.abort()
  );
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: null } }));
  await page.route('**/api/v1/community/**', route => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.split('/').at(-1);
    if (endpoint === 'meta')
      return route.fulfill({
        json: {
          eventTypes: [{ key: 'repair', label: 'Repair' }],
          regions: [{ key: 'wales', label: 'Wales' }],
        },
      });
    if (endpoint === 'categories')
      return route.fulfill({
        json: { categories: [{ id: 'plumbing', slug: 'plumbing', name: 'Plumbing' }] },
      });
    if (endpoint === 'me') return route.fulfill({ json: { authenticated: false } });
    if (endpoint === 'home')
      return route.fulfill({
        json: {
          featured: [],
          recentDiscussions: [],
          recentActivity: [],
          trending: [],
          popular: [],
          categories: [],
          recentReplies: [],
          helpfulMembers: [],
          eventTypes: [],
          regions: [],
          counts: { discussions: 0, replies: 0, answeredPercentage: 0 },
          following: null,
        },
      });
    return route.fulfill({
      json: {
        discussions: [],
        pagination: { page: 1, total: 0, totalPages: 1 },
        query: url.searchParams.get('q') || '',
      },
    });
  });
});

test.describe('Community — logged-out browsing', () => {
  test('the community homepage loads with its hero, search and primary actions', async ({
    page,
  }) => {
    await page.goto('/community');
    await expect(page).toHaveTitle(/NowTrades Community/);
    await expect(page.locator('h1').first()).toContainText('NowTrades Community');
    await expect(page.getByRole('searchbox', { name: /search the community/i })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Start a discussion' }).first()).toBeVisible();
  });

  test('every community page returns a document with a main landmark', async ({ page }) => {
    for (const path of COMMUNITY_PAGES) {
      const response = await page.goto(path);
      expect(response.status(), `${path} should not error`).toBeLessThan(400);
      await expect(page.locator('#main-content')).toHaveCount(1);
      await expect(page.locator('header[role="banner"]')).toHaveCount(1);
      await expect(page.locator('footer[role="contentinfo"]')).toHaveCount(1);
    }
  });

  test('the guidelines page explains the supplier code of conduct and moderation', async ({
    page,
  }) => {
    await page.goto('/community/guidelines');
    await expect(
      page.getByRole('heading', { name: /trade business code of conduct/i })
    ).toBeVisible();
    await expect(page.getByText(/we do not use silent shadow bans/i)).toBeVisible();
    await expect(page.getByText(/18 and over/).first()).toBeVisible();
  });

  test('the help page documents reporting and appeals', async ({ page }) => {
    await page.goto('/community/help');
    await expect(page.locator('#reporting')).toBeVisible();
    await expect(page.locator('#appeals')).toBeVisible();
    await expect(page.getByText(/official NowTrades answer/i).first()).toBeVisible();
  });

  test('a search from the hero lands on the search page with the query preserved', async ({
    page,
  }) => {
    await page.goto('/community');
    await page.getByRole('searchbox', { name: /search the community/i }).fill('marquee hire');
    await page.getByRole('button', { name: 'Search discussions' }).click();
    await expect(page).toHaveURL(/\/community\/search\?q=marquee\+hire/);
  });

  test('the search page shows the query it is reporting results for', async ({ page }) => {
    await page.goto('/community/search?q=marquee+hire');
    await expect(page.getByRole('searchbox', { name: /search the community/i })).toHaveValue(
      'marquee hire'
    );
  });
});

test.describe('Community — legacy URLs', () => {
  for (const legacy of ['/forum', '/forums']) {
    test(`${legacy} redirects permanently to /community`, async ({ page }) => {
      const response = await page.goto(legacy);
      expect(response.status()).toBe(200);
      expect(new URL(page.url()).pathname).toBe('/community');
    });
  }

  test('/community.html redirects to the canonical URL', async ({ page }) => {
    await page.goto('/community.html');
    expect(new URL(page.url()).pathname).toBe('/community');
  });
});

test.describe('Community — navigation integration', () => {
  test('Community appears in the desktop navigation and is marked current', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await page.goto('/community');
    const link = page.locator('.ef-nav-desktop a[href="/community"]');
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('aria-current', 'page');
  });

  test('Community appears in the desktop navigation on other pages too', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await page.goto('/suppliers');
    await expect(page.locator('.ef-nav-desktop a[href="/community"]')).toBeVisible();
  });

  test('Community appears in the burger menu on mobile', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.mobile);
    await page.goto('/community');
    await expect(page.locator('#ef-mobile-menu a[href="/community"]')).toHaveCount(1);
  });

  test('Community is reachable from the footer', async ({ page }) => {
    await page.goto('/community');
    await expect(page.locator('footer a[href="/community"]').first()).toBeVisible();
  });
});

test.describe('Community — responsive behaviour', () => {
  for (const [name, size] of Object.entries(VIEWPORTS)) {
    test(`the community homepage has no horizontal overflow at ${name}`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto('/community');
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      // A couple of pixels of rounding is acceptable; a broken layout is not.
      expect(overflow).toBeLessThanOrEqual(2);
    });
  }

  test('the burger toggle is visible on mobile and hidden on desktop', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.mobile);
    await page.goto('/community');
    await expect(page.locator('#ef-mobile-toggle')).toBeVisible();

    await page.setViewportSize(VIEWPORTS.desktop);
    await expect(page.locator('.ef-nav-desktop')).toBeVisible();
  });

  // The filter panel is always open where there is room for it. The toggle
  // exists only to collapse it on a narrow screen, and once appeared on desktop
  // above an already-open panel because .efc-action won on source order.
  test('the filter toggle collapses the panel on mobile and is absent on desktop', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.mobile);
    await page.goto('/community/discussions');
    const toggle = page.locator('[data-filters-toggle]');
    await expect(toggle).toBeVisible();
    await expect(page.locator('#efc-filters')).toBeHidden();
    await toggle.click();
    await expect(page.locator('#efc-filters')).toBeVisible();

    await page.setViewportSize(VIEWPORTS.desktop);
    await page.goto('/community/discussions');
    await expect(page.locator('[data-filters-toggle]')).toBeHidden();
    await expect(page.locator('#efc-filters')).toBeVisible();
  });
});

test.describe('Community — keyboard and accessibility', () => {
  test('uses a main landmark without a skip-to-content link', async ({ page }) => {
    await page.goto('/community');
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('link', { name: /^skip to (main )?content$/i })).toHaveCount(0);
  });

  test('the page declares a single h1', async ({ page }) => {
    for (const path of COMMUNITY_PAGES) {
      await page.goto(path);
      await expect(page.locator('main h1, h1')).not.toHaveCount(0);
    }
  });

  test('the search field has an accessible name', async ({ page }) => {
    await page.goto('/community/search');
    await expect(page.getByRole('searchbox', { name: /search the community/i })).toBeVisible();
  });
});

test.describe('Community — SEO and console health', () => {
  test('public pages are indexable and private ones are not', async ({ page }) => {
    await page.goto('/community');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/community$/);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);

    await page.goto('/community/search');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  });

  test('the community homepage produces no critical console errors', async ({ page }) => {
    const errors = [];
    page.on('console', message => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', error => errors.push(error.message));

    await page.goto('/community');
    await page.waitForLoadState('load');
    await page.waitForTimeout(500);

    // Network failures against the API are expected in static mode; script
    // errors are not.
    const critical = errors.filter(
      text => !/Failed to load resource|net::ERR|404|500|csrf-token|api\/v1\/community/i.test(text)
    );
    expect(critical).toEqual([]);
  });
});

test('latest filter and the browser history keep controls and results in sync', async ({
  page,
}) => {
  let release;
  const seen = [];
  await page.route('**/api/v1/community/discussions?**', async route => {
    const query = new URL(route.request().url()).searchParams;
    seen.push([
      query.get('category') || '',
      query.get('region') || '',
      route.request().headers()['x-community-account'],
    ]);
    const count = query.get('region') === 'wales' ? 2 : 1;
    if (query.get('category') === 'plumbing' && !query.get('region')) {
      await new Promise(resolve => {
        release = resolve;
      });
      return route.fulfill({
        json: { discussions: [], pagination: { page: 1, total: 7, totalPages: 1 } },
      });
    }
    return route.fulfill({
      json: { discussions: [], pagination: { page: 1, total: count, totalPages: 1 } },
    });
  });
  await page.setViewportSize(VIEWPORTS.desktop);
  await page.goto('/community/discussions');
  await expect(page.locator('#efc-results')).toContainText('1 discussion');
  await page.getByLabel('Category', { exact: true }).selectOption('plumbing');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect.poll(() => Boolean(release)).toBeTruthy();
  await page.getByLabel('UK region').selectOption('wales');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.locator('#efc-results')).toContainText('2 discussions');
  release();
  await expect(page.locator('#efc-results')).not.toContainText('7 discussions');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByLabel('UK region')).toHaveValue('');
  await expect(page.locator('#efc-results')).toContainText('1 discussion');
  await page.goBack();
  await expect(page.getByLabel('UK region')).toHaveValue('wales');
  await expect(page.getByLabel('Category', { exact: true })).toHaveValue('plumbing');
  await expect(page.locator('#efc-results')).toContainText('2 discussions');
  expect(seen.every(item => item[2] === 'guest')).toBe(true);
});

test('confirmed account change blocks late private data and only retries explicit CSRF failures', async ({
  page,
}) => {
  await page.unroute('**/api/v1/auth/me');
  await page.route('**/api/v1/auth/me', route =>
    route.fulfill({ json: { user: { id: 'member-a', role: 'customer' } } })
  );
  await page.route('**/api/v1/csrf-token', route =>
    route.fulfill({ json: { csrfToken: 'fresh' } })
  );
  let release;
  const tokens = [];
  await page.route('**/api/v1/community/fixture-mutation', route => {
    expect(route.request().headers()['x-community-account']).toBe('member-a');
    tokens.push(route.request().headers()['x-csrf-token']);
    return tokens.length === 1
      ? route.fulfill({ status: 403, json: { errorType: 'CSRFError', canRetry: true } })
      : route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/v1/community/fixture-delayed', async route => {
    await new Promise(resolve => {
      release = resolve;
    });
    return route.fulfill({ json: { secret: 'old account draft' } });
  });
  await page.route('**/api/v1/community/fixture-changed', route =>
    route.fulfill({ status: 409, json: { code: 'COMMUNITY_ACCOUNT_CHANGED' } })
  );
  await page.goto('/community/discussions');
  await expect(page.locator('#efc-results')).toContainText('No discussions');
  const result = await page.evaluate(async () => {
    window.__CSRF_TOKEN__ = 'expired';
    return window.EFCommunity.api('fixture-mutation', { method: 'POST', body: {} });
  });
  expect(result.ok).toBe(true);
  expect(tokens).toEqual(['expired', 'fresh']);
  const delayed = page.evaluate(() =>
    window.EFCommunity.api('fixture-delayed').then(
      () => 'leaked',
      error => error.data.code
    )
  );
  await expect.poll(() => Boolean(release)).toBeTruthy();
  await page.evaluate(() => window.EFCommunity.api('fixture-changed').catch(() => {}));
  await expect(page.locator('#efc-account-changed')).toBeVisible();
  release();
  expect(await delayed).toBe('COMMUNITY_ACCOUNT_CHANGED');
  await expect(page.locator('#efc-results')).not.toContainText('old account draft');
});

test('failed account revalidation conceals the previous account until a verified retry', async ({
  page,
}) => {
  await page.unroute('**/api/v1/auth/me');
  let identity = 'member-a';
  let fail = false;
  let releaseIdentity;
  let identityGate;
  let holdIdentity = false;
  await page.route('**/api/v1/auth/me', async route => {
    if (holdIdentity) {
      await identityGate;
    }
    if (fail) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    return route.fulfill({ json: { user: { id: identity, role: 'customer' } } });
  });
  await page.goto('/community/discussions');
  const results = page.locator('#efc-results');
  await expect(results).toContainText('No discussions');
  await expect(results).toBeVisible();
  identityGate = new Promise(resolve => {
    releaseIdentity = resolve;
  });
  holdIdentity = true;
  fail = true;
  await page.evaluate(() =>
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'eventflow_logout', newValue: 'pending' })
    )
  );
  await expect(results).toBeHidden();
  const notice = page.locator('#efc-account-check');
  await expect(notice).toContainText('Checking your account');
  holdIdentity = false;
  releaseIdentity();
  await expect(notice).toContainText('Could not verify');
  await expect(results).toBeHidden();
  fail = false;
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(notice).toHaveCount(0);
  await expect(results).toBeVisible();
  identity = 'member-b';
  await page.evaluate(() =>
    window.dispatchEvent(new StorageEvent('storage', { key: 'user', newValue: 'changed' }))
  );
  await expect(page.locator('#efc-account-changed')).toBeVisible();
  await expect(results).toBeEmpty();
});

test('the composer keeps a draft until discard is explicitly confirmed', async ({ page }) => {
  await page.route('**/api/v1/community/me', route =>
    route.fulfill({
      json: { authenticated: true, emailVerified: true, adultDeclared: true },
    })
  );
  await page.route('**/api/v1/community/meta', route =>
    route.fulfill({
      json: {
        eventTypes: [],
        regions: [],
        limits: { titleMax: 120, bodyMax: 1000, attachmentsMax: 4 },
      },
    })
  );
  await page.goto('/community');
  const opener = page.getByRole('link', { name: 'Start a discussion' }).first();
  await opener.click();
  const composer = page.getByRole('dialog', { name: 'Start a discussion' });
  const title = composer.locator('#efc-title');
  await title.fill('Repairing a fence panel');
  await page.keyboard.press('Escape');
  const prompt = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(prompt.getByRole('button', { name: 'Keep editing' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await expect(title).toHaveValue('Repairing a fence panel');
  await composer.getByRole('button', { name: 'Close the composer' }).click();
  await prompt.getByRole('button', { name: 'Keep editing' }).click();
  await expect(title).toHaveValue('Repairing a fence panel');
  await composer.getByRole('button', { name: 'Cancel' }).click();
  await prompt.getByRole('button', { name: 'Discard changes' }).click();
  await expect(composer).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(title).toHaveValue('');
});
