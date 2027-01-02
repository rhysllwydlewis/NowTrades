import { test, expect } from '@playwright/test';

const MOCK_SUPPLIERS = {
  success: true,
  data: {
    results: [
      {
        id: 'supplier-mobile-polish-1',
        ownerUserId: 'owner-mobile-polish-1',
        name: 'Willow & Stone Photography',
        category: 'Photography',
        location: 'Cardiff, South Wales',
        description_short:
          'Natural wedding photography for couples who want relaxed, candid coverage across South Wales, the West and beyond without awkward posing or a rushed timeline.',
        approved: true,
        verified: true,
        subscriptionTier: 'pro',
        averageRating: 4.9,
        reviewCount: 28,
        topPackages: [
          {
            id: 'package-mobile-polish-1',
            title: 'Full-day wedding photography',
            price: '300',
            gallery: [],
          },
          {
            id: 'package-mobile-polish-2',
            title: 'Ceremony and portraits',
            price: '495.00',
            image: '/assets/images/eventflow-og-image.png',
            gallery: [],
          },
          {
            id: 'package-mobile-polish-3',
            title: 'Evening celebration coverage',
            price: 'From £650',
            image: '/assets/images/placeholders/package-event.svg',
            gallery: [],
          },
        ],
      },
      {
        id: 'supplier-mobile-polish-2',
        ownerUserId: 'owner-mobile-polish-2',
        name: 'Celyn Event Styling',
        category: 'Decor',
        location: 'Pontypridd, South Wales',
        description_short:
          'Modern event styling, table design and venue dressing for weddings, parties and corporate celebrations.',
        approved: true,
        verified: true,
        subscriptionTier: 'free',
        topPackages: [
          {
            id: 'package-mobile-polish-4',
            title: 'Venue styling collection',
            price: '850',
            image: '/assets/images/placeholders/package-event.svg',
            gallery: [],
          },
        ],
      },
    ],
    pagination: {
      total: 2,
      page: 1,
      pages: 1,
      totalPages: 1,
      limit: 20,
    },
    appliedSort: 'relevance',
  },
};

function controlCenterSpread(carousel) {
  return carousel.locator('.sp-pkg-arrow, [data-pkg-position]').evaluateAll(controls => {
    const centres = controls.map(control => {
      const rect = control.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    return Math.max(...centres) - Math.min(...centres);
  });
}

async function dismissCookieConsent(page) {
  const rejectButton = page.locator('#cookie-consent-reject');
  const isVisible = await rejectButton.isVisible({ timeout: 3000 }).catch(() => false);

  if (!isVisible) {
    return;
  }

  await rejectButton.click();
  await expect(page.locator('#cookie-consent-banner')).toHaveCount(0, { timeout: 3000 });
}

test.describe('Suppliers page mobile polish', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/v2/search/suppliers**', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MOCK_SUPPLIERS),
      })
    );

    await page.goto('/suppliers', { waitUntil: 'domcontentloaded' });
    await dismissCookieConsent(page);
    await expect(page.locator('.sp-card')).toHaveCount(2, { timeout: 15000 });
    await expect(page.locator('#suppliers-mobile-polish-styles')).toHaveCount(1);
  });

  test('uses the polished hero, native select shell and correct stacking order', async ({
    page,
  }) => {
    const heroStyles = await page.locator('.suppliers-hero').evaluate(element => {
      const styles = window.getComputedStyle(element);
      return {
        backgroundImage: styles.backgroundImage,
        borderRadius: styles.borderRadius,
        boxShadow: styles.boxShadow,
        paddingLeft: styles.paddingLeft,
      };
    });

    expect(heroStyles.backgroundImage).toContain('linear-gradient');
    expect(heroStyles.borderRadius).toBe('12px');
    expect(parseFloat(heroStyles.paddingLeft)).toBeGreaterThanOrEqual(16);
    expect(heroStyles.boxShadow).not.toContain('rgba(0, 0, 0, 0.5)');

    const selectStyles = await page.locator('#filterCategory').evaluate(element => {
      const styles = window.getComputedStyle(element);
      return {
        appearance: styles.appearance,
        backgroundImage: styles.backgroundImage,
        borderRadius: styles.borderRadius,
        paddingRight: styles.paddingRight,
      };
    });

    expect(selectStyles.appearance).toBe('none');
    expect(selectStyles.backgroundImage).toContain('svg');
    expect(parseFloat(selectStyles.borderRadius)).toBeGreaterThanOrEqual(8);
    expect(parseFloat(selectStyles.paddingRight)).toBeGreaterThanOrEqual(30);

    const layers = await page.evaluate(() => ({
      filters: Number.parseInt(
        getComputedStyle(document.querySelector('.sp-filter-panel')).zIndex,
        10
      ),
      results: Number.parseInt(getComputedStyle(document.querySelector('#results')).zIndex, 10),
    }));
    expect(layers.filters).toBeGreaterThan(layers.results);
  });

  test('stacks supplier information with a balanced two-by-two quote action grid', async ({
    page,
  }) => {
    const card = page.locator('.sp-card').first();
    const cardBox = await card.boundingBox();
    const profileBox = await card.locator('.sp-card-profile').boundingBox();
    const actionsBox = await card.locator('.sp-card-actions').boundingBox();
    const actionBoxes = await card.locator('.sp-card-actions .sp-btn').evaluateAll(elements =>
      elements.map(element => {
        const rect = element.getBoundingClientRect();
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        };
      })
    );

    expect(cardBox).not.toBeNull();
    expect(profileBox).not.toBeNull();
    expect(actionsBox).not.toBeNull();
    expect(profileBox.width).toBeGreaterThan(cardBox.width * 0.94);
    expect(actionsBox.width).toBeGreaterThan(cardBox.width * 0.94);
    expect(actionBoxes).toHaveLength(4);
    const [quote, save, profile, message] = actionBoxes;
    await expect(card.getByRole('button', { name: 'Request a quote' })).toBeVisible();
    expect(Math.abs(quote.y - save.y)).toBeLessThan(3);
    expect(Math.abs(profile.y - message.y)).toBeLessThan(3);
    expect(profile.y).toBeGreaterThanOrEqual(quote.y + quote.height);
    expect(Math.abs(quote.x - profile.x)).toBeLessThan(3);
    expect(actionBoxes.every(box => box.width > 80 && box.height >= 44)).toBe(true);
  });

  test('formats GBP prices and keeps mobile carousel controls aligned as package media changes', async ({
    page,
  }) => {
    const firstPrice = page.locator('.sp-pkg-mini-price').first();
    await expect(firstPrice).toHaveText('£300');
    await expect(page.locator('.sp-pkg-mini-price').nth(1)).toHaveText('£495');
    await expect(page.locator('.sp-pkg-mini-price').nth(2)).toHaveText('From £650');

    const fallbackThumb = page.locator('.sp-pkg-mini-thumb--fallback').first();
    await expect(fallbackThumb).toBeVisible();
    const fallbackHeight = await fallbackThumb.evaluate(
      element => element.getBoundingClientRect().height
    );
    expect(fallbackHeight).toBeLessThanOrEqual(66);

    const realImage = page.locator('.sp-pkg-mini-img:not(.sp-pkg-mini-img--placeholder)').first();
    await expect(realImage).toBeVisible();
    await expect
      .poll(() => realImage.evaluate(image => image.complete && image.naturalWidth > 0))
      .toBe(true);

    const carousel = page.locator('.sp-pkg-carousel').first();
    const position = carousel.locator('[data-pkg-position]');
    await expect(position).toHaveText('1 of 3');
    expect(await controlCenterSpread(carousel)).toBeLessThan(5);

    await carousel.locator('.sp-pkg-arrow--next').click();
    await expect(position).toHaveText('2 of 3');
    expect(await controlCenterSpread(carousel)).toBeLessThan(5);
  });

  test('offers a touch-friendly description expansion control', async ({ page }) => {
    const description = page.locator('.sp-card-description').first();
    const toggle = page.locator('.sp-description-toggle').first();

    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveText('Show more');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    const toggleBox = await toggle.boundingBox();
    expect(toggleBox).not.toBeNull();
    expect(toggleBox.height).toBeGreaterThanOrEqual(36);

    await toggle.click();
    await expect(toggle).toHaveText('Show less');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(description).toHaveClass(/is-expanded/);

    await toggle.click();
    await expect(toggle).toHaveText('Show more');
    await expect(description).not.toHaveClass(/is-expanded/);
  });

  test('keeps desktop quick filters wrapping instead of forcing a mobile scroller', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 900 });

    const desktopShortcuts = await page.locator('.sp-quick-shortcuts').evaluate(element => {
      const styles = window.getComputedStyle(element);
      return {
        flexWrap: styles.flexWrap,
        overflowX: styles.overflowX,
      };
    });

    expect(desktopShortcuts.flexWrap).toBe('wrap');
    expect(desktopShortcuts.overflowX).toBe('visible');
  });

  test('keeps quick filters swipeable, Clear pinned and FAB clearance available', async ({
    page,
  }, testInfo) => {
    const footerMetrics = await page.locator('.sp-filter-footer').evaluate(footer => {
      const shortcuts = footer.querySelector('.sp-quick-shortcuts');
      const clear = footer.querySelector('.sp-clear-btn');
      const footerRect = footer.getBoundingClientRect();
      const clearRect = clear.getBoundingClientRect();
      return {
        shortcutsClientWidth: shortcuts.clientWidth,
        shortcutsScrollWidth: shortcuts.scrollWidth,
        clearRight: clearRect.right,
        footerRight: footerRect.right,
      };
    });

    expect(footerMetrics.shortcutsScrollWidth).toBeGreaterThan(footerMetrics.shortcutsClientWidth);
    expect(footerMetrics.clearRight).toBeLessThanOrEqual(footerMetrics.footerRight + 1);

    const layoutMetrics = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      resultsPaddingBottom: Number.parseFloat(
        getComputedStyle(document.querySelector('#results')).paddingBottom
      ),
    }));
    expect(layoutMetrics.documentWidth).toBeLessThanOrEqual(layoutMetrics.viewportWidth + 1);
    expect(layoutMetrics.resultsPaddingBottom).toBeGreaterThanOrEqual(96);

    await page.screenshot({
      path: testInfo.outputPath('suppliers-mobile-polish-390.png'),
      fullPage: true,
    });
  });
});

async function shortlistAnalyticsFixture(
  page,
  baseURL,
  { analytics = true, authenticated = true } = {}
) {
  const origin = new URL(baseURL).origin;
  const consent = encodeURIComponent(
    JSON.stringify({
      v: 2,
      essential: true,
      functional: false,
      analytics,
      marketing: false,
    })
  );
  await page.context().addCookies([
    { name: 'eventflow_cookie_consent', value: consent, url: origin },
    { name: 'csrf', value: 'fixture', url: origin },
  ]);
  const item = {
    type: 'supplier',
    id: MOCK_SUPPLIERS.data.results[0].id,
    name: 'Fixture business',
  };
  const fixture = { item, items: [], writes: [], events: [], response: null, gate: null };
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname.endsWith('/auth/me')) {
      return route.fulfill(
        authenticated
          ? {
              json: {
                user: {
                  id: 'fixture-account',
                  role: 'customer',
                  name: 'Fixture Account',
                  verified: true,
                },
              },
            }
          : { status: 401, json: { error: 'Fixture signed out' } }
      );
    }
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname === '/api/v2/search/suppliers') return route.fulfill({ json: MOCK_SUPPLIERS });
    if (url.pathname.endsWith('/analytics/behaviour/config'))
      return route.fulfill({
        json: { enabled: true, heartbeatSeconds: 60, posthog: { enabled: false } },
      });
    if (url.pathname.endsWith('/analytics/behaviour/collect')) {
      fixture.events.push(...req.postDataJSON().events);
      return route.fulfill({ json: { success: true } });
    }
    if (url.pathname === '/api/v1/shortlist' && req.method() === 'GET')
      return route.fulfill({ json: { success: true, data: { items: fixture.items } } });
    if (url.pathname.startsWith('/api/v1/shortlist') && req.method() !== 'GET') {
      fixture.writes.push(req.method());
      if (fixture.gate) await fixture.gate;
      // No shortlist operation reaches a server; only this local response fixture is used.
      return route.fulfill(fixture.response ?? { status: 503, json: { error: 'Fixture refusal' } });
    }
    if (req.method() !== 'GET')
      return route.fulfill({ status: 400, json: { error: 'Fixture blocks writes' } });
    return route.fulfill({ json: { data: [], items: [], counts: {} } });
  });
  await page.goto('/suppliers');
  await expect(page.locator('.sp-card')).toHaveCount(2);
  await page.evaluate(async () => window.shortlistManager.ready);
  if (analytics) {
    await expect
      .poll(async () => {
        await page.evaluate(() => window.EFAnalytics?.flush());
        return fixture.events.some(event => event.event === 'page_view');
      })
      .toBe(true);
  }
  return fixture;
}

function shortlistEvents(fixture) {
  return fixture.events.filter(event => /^shortlist_(add|remove)$/.test(event.event));
}

test('directory shortlist analytics records only confirmed consented transitions', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await shortlistAnalyticsFixture(page, baseURL);
  const toggle = page.locator('.sp-card .btn-shortlist').first();
  const flush = () => page.evaluate(() => window.EFAnalytics.flush());
  const expected = {
    itemType: 'supplier',
    itemId: fixture.item.id,
    supplierId: fixture.item.id,
    source: 'suppliers',
  };
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  let resume;
  fixture.gate = new Promise(resolve => {
    resume = resolve;
  });
  fixture.response = { json: { success: true, data: { item: fixture.item } } };
  await toggle.click();
  await expect.poll(() => fixture.writes.length).toBe(1);
  await expect(toggle).toBeDisabled();
  await flush();
  expect(shortlistEvents(fixture)).toHaveLength(0);
  fixture.items = [fixture.item];
  resume();
  fixture.gate = null;
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toBeEnabled();
  await flush();
  await expect
    .poll(() => shortlistEvents(fixture).map(event => [event.event, event.properties]))
    .toEqual([['shortlist_add', expected]]);

  fixture.response = { json: { success: true, message: 'Item removed from shortlist' } };
  fixture.items = [];
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toBeEnabled();
  await flush();
  await expect
    .poll(() => shortlistEvents(fixture).map(event => [event.event, event.properties]))
    .toEqual([
      ['shortlist_add', expected],
      ['shortlist_remove', expected],
    ]);

  fixture.response = { status: 409, json: { success: false, error: 'Item already in shortlist' } };
  fixture.items = [fixture.item];
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toBeEnabled();
  fixture.response = {
    status: 404,
    json: { success: false, error: 'Item not found in shortlist' },
  };
  fixture.items = [];
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toBeEnabled();

  fixture.response = { status: 503, json: { success: false, error: 'Fixture refusal' } };
  await toggle.click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  // A legacy success without an exact item or removal receipt is not
  // confirmed transition evidence, even if the existing local UI changes.
  fixture.response = { json: { success: true } };
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toBeEnabled();
  await page.locator('#shortlist-float-btn').click();
  await expect(page.getByRole('dialog', { name: 'Shortlist' })).toBeVisible();
  await page.getByRole('button', { name: 'Close shortlist' }).click();
  await flush();
  await expect.poll(() => fixture.writes.length).toBe(7);
  expect(shortlistEvents(fixture)).toHaveLength(2);
});

for (const variant of [
  'no consent',
  'signed out',
  'revoked before confirmation',
  'revoked and regranted before confirmation',
]) {
  test(`directory shortlist analytics emits no event with ${variant}`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await shortlistAnalyticsFixture(page, baseURL, {
      analytics: variant !== 'no consent',
      authenticated: variant !== 'signed out',
    });
    const toggle = page.locator('.sp-card .btn-shortlist').first();
    fixture.response = { json: { success: true, data: { item: fixture.item } } };
    if (variant.startsWith('revoked')) {
      let resume;
      fixture.gate = new Promise(resolve => {
        resume = resolve;
      });
      await toggle.click();
      await expect.poll(() => fixture.writes.length).toBe(1);
      await page.evaluate(() => window.CookieConsent.revokeConsent());
      if (variant === 'revoked and regranted before confirmation') {
        // Synthetic consent renewal; all collection and external requests are intercepted.
        await page.context().addCookies([
          {
            name: 'eventflow_cookie_consent',
            value: encodeURIComponent(
              JSON.stringify({
                v: 2,
                essential: true,
                functional: false,
                analytics: true,
                marketing: false,
              })
            ),
            url: new URL(baseURL).origin,
          },
        ]);
        await page.evaluate(() =>
          window.dispatchEvent(
            new CustomEvent('cookieConsentChanged', {
              detail: { analytics: true },
            })
          )
        );
        await expect
          .poll(async () => {
            await page.evaluate(() => window.EFAnalytics.flush());
            return fixture.events.filter(event => event.event === 'page_view').length;
          })
          .toBe(2);
      }
      resume();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(toggle).toBeEnabled();
      if (variant === 'revoked and regranted before confirmation') {
        // Wait for a later synthetic event; the earlier event, if present, must
        // have drained in the same or a preceding batch.
        await page.evaluate(() => {
          window.EFAnalytics.trackFirstParty('page_view', {});
          window.EFAnalytics.flush();
        });
        await expect
          .poll(() => fixture.events.filter(event => event.event === 'page_view').length)
          .toBe(3);
      }
    } else {
      await toggle.click();
      if (variant === 'signed out') {
        await expect(page).toHaveURL(/\/auth\?.*intent=save/);
        expect(fixture.writes).toEqual([]);
      } else {
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        expect(fixture.writes).toEqual(['POST']);
      }
    }
    await page.evaluate(() => window.EFAnalytics?.flush());
    expect(shortlistEvents(fixture)).toEqual([]);
    if (variant === 'revoked and regranted before confirmation') {
      // The newly consented session can still measure a new confirmed action.
      fixture.gate = null;
      fixture.response = { json: { success: true, message: 'Item removed from shortlist' } };
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expect(toggle).toBeEnabled();
      await page.evaluate(() => window.EFAnalytics.flush());
      await expect
        .poll(() => shortlistEvents(fixture).map(event => event.event))
        .toEqual(['shortlist_remove']);
    }
  });
}
