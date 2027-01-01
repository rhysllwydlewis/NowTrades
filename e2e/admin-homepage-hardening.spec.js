import { test, expect } from '@playwright/test';

function versionSettings(overrides = {}) {
  return {
    collageWidget: {
      enabled: true,
      mediaTypes: { photos: true, videos: true },
      intervalSeconds: 2.5,
      heroVideo: { enabled: true, autoplay: true, muted: true, loop: true, quality: 'hd' },
      transition: { effect: 'fade', duration: 1000 },
      pexelsQueries: {},
      pexelsVideoQueries: {},
    },
    mediaLibrary: {
      mode: 'selected_with_fallback',
      mediaTypes: { photos: true, videos: true },
      fallback: { enabled: true, source: 'pexels', minimumItems: 6 },
      selectedPexels: [],
      selectedUploads: [],
      hero: { mode: 'auto', selectedMediaId: null, order: [] },
    },
    ...overrides,
  };
}

function managerFixture() {
  return {
    activeVersion: 'v1',
    versions: {
      v1: {
        id: 'v1',
        tabName: 'Homepage 1',
        previewPath: '/home-v1-preview',
        description: 'Original homepage',
        settings: versionSettings(),
      },
      v2: {
        id: 'v2',
        tabName: 'Homepage 2',
        previewPath: '/home-v2-preview',
        description: 'Photo-led homepage',
        settings: versionSettings(),
      },
      v3: {
        id: 'v3',
        tabName: 'Homepage 3',
        previewPath: '/home-v3-preview',
        description: 'Video-led homepage',
        settings: versionSettings(),
      },
    },
  };
}

async function mockHomepageManager(page) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, route => route.abort());
  let manager = managerFixture();
  const hidden = new Set();
  const renamePayloads = [];
  const authBody = JSON.stringify({
    user: { id: 'admin-1', role: 'admin', name: 'Admin', email: 'admin@example.com' },
  });

  for (const pattern of ['**/api/auth/me*', '**/api/v1/auth/me*']) {
    await page.route(pattern, route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: authBody })
    );
  }

  await page.route('**/api/v1/csrf-token', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ csrfToken: 'test-csrf' }),
    })
  );

  await page.route('**/api/v1/categories', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    })
  );

  await page.route(/\/api\/v1\/admin\/homepage\/manager(?:\/|$)/, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;

    if (request.method() === 'GET' && pathname.endsWith('/media-library')) {
      const versions = Object.fromEntries(
        Object.entries(manager.versions).map(([key, value]) => [key, value.settings.mediaLibrary])
      );
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ activeVersion: manager.activeVersion, versions }),
      });
      return;
    }

    if (request.method() === 'GET' && pathname.endsWith('/manager')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ manager }),
      });
      return;
    }

    const tile = pathname.match(/\/manager\/version\/(v[123])\/category\/([a-z-]+)$/);
    if (tile && request.method() === 'PUT') {
      const [, version, slug] = tile;
      const { visible } = request.postDataJSON();
      if (visible) hidden.delete(slug);
      else hidden.add(slug);
      manager.versions[version].settings.hiddenCategorySlugs = [...hidden];
      return route.fulfill({ json: { success: true, version, slug, visible } });
    }

    const versionMatch = pathname.match(/\/manager\/version\/(v[123])$/);
    if (request.method() === 'PUT' && versionMatch) {
      const version = versionMatch[1];
      const payload = request.postDataJSON();
      renamePayloads.push(payload);
      manager = {
        ...manager,
        versions: {
          ...manager.versions,
          [version]: {
            ...manager.versions[version],
            ...payload,
            settings: payload.settings || manager.versions[version].settings,
          },
        },
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, manager, version: manager.versions[version] }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ manager }),
    });
  });

  return { renamePayloads };
}

test.describe('admin homepage manager hardening', () => {
  test('uses a single-column editing workspace at tablet width', async ({ page }) => {
    await mockHomepageManager(page);
    await page.setViewportSize({ width: 900, height: 1000 });
    await page.goto('/admin-homepage.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#popularTradeTiles')).toBeEnabled();
    await expect(page.locator('#selectedHomepageTitle')).toHaveText('Homepage 1');

    const tracks = await page
      .locator('.homepage-manager-layout')
      .evaluate(
        element => getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).length
      );
    expect(tracks).toBe(1);
  });

  test('marks changes dirty and prevents stale publishing', async ({ page }) => {
    await mockHomepageManager(page);
    await page.goto('/admin-homepage.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#popularTradeTiles')).toBeEnabled();
    await expect(page.locator('#selectedHomepageTitle')).toHaveText('Homepage 1');

    await page.locator('#heroSourceMode').selectOption('uploads');
    await expect(page.locator('body')).toHaveClass(/is-dirty/);
    await expect(page.locator('#publishSelectedHomepage')).toBeDisabled();
    await expect(page.locator('.homepage-dirty-notice')).toBeVisible();
  });

  test('tile saves do not discard another draft; unconfirmed saves retain edits', async ({
    page,
  }) => {
    await mockHomepageManager(page);
    await page.goto('/admin-homepage.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#popularTradeTiles')).toBeEnabled();
    await expect(page.locator('#selectedHomepageTitle')).toHaveText('Homepage 1');
    await expect(page.locator('#selectedHomepagePreview')).toHaveAttribute(
      'href',
      '/home-v1-preview'
    );
    await page.locator('#heroSourceMode').selectOption('uploads');
    await page.locator('[data-tile-slug="plumbing"]').uncheck();
    await expect(page.locator('#popularTradeTiles')).toBeEnabled();
    await expect(page.locator('[data-tile-slug="plumbing"]')).not.toBeChecked();
    await expect(page.locator('body')).toHaveClass(/is-dirty/);
    await expect(page.locator('#heroSourceMode')).toHaveValue('uploads');
    await page.route('**/manager/version/v1', route => route.fulfill({ json: { success: false } }));
    await page.locator('#saveHeroSettings').click();
    await expect(page.locator('#saveHeroSettings')).toBeEnabled();
    await expect(page.locator('body')).toHaveClass(/is-dirty/);
    await expect(page.locator('#heroSourceMode')).toHaveValue('uploads');
    await page.unroute('**/manager/version/v1');
    await page.locator('#saveHeroSettings').click();
    await expect(page.locator('body')).not.toHaveClass(/is-dirty/);
  });

  test('a delayed hero receipt does not restore a tile already confirmed hidden', async ({
    page,
  }) => {
    await mockHomepageManager(page);
    await page.goto('/admin-homepage.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#popularTradeTiles')).toBeEnabled();
    let release, intercepted;
    const pending = new Promise(resolve => {
      intercepted = resolve;
    });
    const hold = new Promise(resolve => {
      release = resolve;
    });
    await page.route('**/manager/version/v1', async route => {
      const manager = managerFixture();
      const slot = manager.versions.v1;
      slot.settings = {
        ...slot.settings,
        ...route.request().postDataJSON().settings,
        hiddenCategorySlugs: [],
      };
      intercepted();
      await hold;
      return route.fulfill({ json: { success: true, manager, version: slot } });
    });
    await page.locator('#heroSourceMode').selectOption('uploads');
    await page.locator('#saveHeroSettings').click();
    await pending;
    try {
      await page.locator('[data-tile-slug="plumbing"]').uncheck();
      await expect(page.locator('#popularTradeTiles')).toBeEnabled();
    } finally {
      release();
    }
    await expect(page.locator('body')).not.toHaveClass(/is-dirty/);
    await expect(page.locator('[data-tile-slug="plumbing"]')).not.toBeChecked();
    await expect(page.locator('#heroSourceMode')).toHaveValue('uploads');
  });

  test('warns before discarding changes when switching versions', async ({ page }) => {
    await mockHomepageManager(page);
    await page.goto('/admin-homepage.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#popularTradeTiles')).toBeEnabled();
    await expect(page.locator('#selectedHomepageTitle')).toHaveText('Homepage 1');
    await page.locator('#heroSourceMode').selectOption('selected_pexels');

    page.once('dialog', async dialog => {
      expect(dialog.message()).toContain('unsaved homepage changes');
      await dialog.dismiss();
    });
    await page.locator('[data-select-version="v2"]').click();
    await expect(page.locator('#selectedHomepageTitle')).toHaveText('Homepage 1');
  });

  test('renames the selected homepage through the version API', async ({ page }) => {
    const state = await mockHomepageManager(page);
    await page.goto('/admin-homepage.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#popularTradeTiles')).toBeEnabled();
    await expect(page.locator('#homepageRenameInput')).toHaveValue('Homepage 1');

    await page.locator('#homepageRenameInput').fill('Main Wedding Homepage');
    await page.locator('#homepageRenameSave').click();

    await expect.poll(() => state.renamePayloads.length).toBe(1);
    expect(state.renamePayloads[0]).toEqual({ tabName: 'Main Wedding Homepage' });
  });

  test('traps focus in the category modal and closes it with Escape', async ({ page }) => {
    await mockHomepageManager(page);
    await page.goto('/admin-homepage.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#popularTradeTiles')).toBeEnabled();
    await page.locator('#addCategoryBtn').click();

    const modal = page.locator('#categoryModal');
    await expect(modal).toBeVisible();
    await expect(modal).toHaveAttribute('aria-modal', 'true');
    await expect(page.locator('#closeCategoryModal')).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
  });
});

test('compact homepage and SEO editors keep primary decisions ahead of secondary controls', async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await mockHomepageManager(page);
  // Never run a real SEO pull. The layout is tested with empty synthetic reads.
  await page.route('**/api/v2/admin/seo/**', route => route.fulfill({ json: { data: {} } }));
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [768, 100],
    [1440, 100],
    [320, 200],
    [390, 200],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/admin-homepage.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#homepageVersionCards .homepage-version-card')).toHaveCount(3);
    await page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
    const firstManage = page.locator('[data-edit-version="v1"]');
    await expect(firstManage).toBeVisible();
    const button = await firstManage.boundingBox();
    expect(button.x).toBeGreaterThanOrEqual(0);
    expect(button.x + button.width).toBeLessThanOrEqual(width);
    expect(button.y + button.height, `width ${width}, text ${text}%`).toBeLessThanOrEqual(844);
    expect(
      await firstManage.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })
    ).toBeTruthy();
    expect(
      await firstManage.evaluate(
        el =>
          el.compareDocumentPosition(
            el.closest('.homepage-version-card').querySelector('.homepage-card-details')
          ) & Node.DOCUMENT_POSITION_FOLLOWING
      )
    ).toBeTruthy();
    expect(
      await page
        .locator('#heroVersionTabs')
        .evaluate(
          el =>
            el.compareDocumentPosition(document.getElementById('homepageSharedLinks')) &
            Node.DOCUMENT_POSITION_FOLLOWING
        )
    ).toBeTruthy();
    expect(
      await page.locator('#homepageVersionCards .homepage-version-card .homepage-pill').count()
    ).toBe(3);
    await firstManage.focus();
    await expect(firstManage).toBeFocused();
    await page.goto('/admin-seo.html', { waitUntil: 'domcontentloaded' });
    await page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
    const pull = page.locator('#seo-runGsc');
    await expect(pull).toBeVisible();
    expect(
      await pull.evaluate(
        el =>
          el.compareDocumentPosition(document.getElementById('seoStatsGrid')) &
          Node.DOCUMENT_POSITION_FOLLOWING
      )
    ).toBeTruthy();
    const pullBounds = await pull.boundingBox();
    expect(pullBounds.x).toBeGreaterThanOrEqual(0);
    expect(pullBounds.x + pullBounds.width).toBeLessThanOrEqual(width);
    expect(pullBounds.y + pullBounds.height, `SEO at ${width}px / ${text}%`).toBeLessThanOrEqual(
      844
    );
    expect(
      await pull.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })
    ).toBeTruthy();
    await expect(
      page.getByRole('navigation', { name: 'SEO reports' }).getByRole('link')
    ).toHaveCount(5);
    await page.locator('#seo-runKeywordPlanner').focus();
    await page.keyboard.press('Tab');
    const csv = page.getByLabel('Import Keyword Planner CSV');
    await expect(csv).toBeFocused();
    const picker = csv.locator('..');
    expect(await picker.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid');
    await page.keyboard.press('Tab');
    await expect(page.locator('#seo-valuePerClick')).toBeFocused();
  }
});
