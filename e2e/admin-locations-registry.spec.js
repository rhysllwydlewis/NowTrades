import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';

const publicDir = path.resolve(__dirname, '../public');
const html = fs.readFileSync(path.join(publicDir, 'admin-locations.html'), 'utf8');
const locations = Array.from({ length: 180 }, (_, index) => ({
  slug: `fixture-${index + 1}`,
  name: `Location ${String(index + 1).padStart(3, '0')}`,
  alternateNames: index === 179 ? ['Final fixture'] : [],
  nation: 'Wales',
  status: index < 15 ? 'published' : 'draft',
  indexed: false,
  indexable: index < 15,
  indexingRequested: index < 15,
  updatedAt: null,
  supplierCount: 4,
  categoryCount: 2,
  gate: { score: 50, passMark: 65, blockers: ['Fixture editorial review'] },
  warnings: ['Fixture description needs checking'],
  seo: { title: 'Fixture editorial title' },
  content: { intro: 'Synthetic introduction', planningSections: [], faqs: [] },
}));

async function openRegistry(
  page,
  baseURL,
  delayDraft = null,
  onPatch = null,
  categoryHandler = null
) {
  const origin = new URL(baseURL).origin;
  await page.context().route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/location-registry-fixture') {
      return route.fulfill({
        contentType: 'text/html',
        body: html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''),
      });
    }
    if (url.pathname === '/api/v1/admin/locations') {
      const status = url.searchParams.get('status');
      if (status === 'draft' && delayDraft) await delayDraft;
      return route.fulfill({
        json: {
          success: true,
          data: {
            items: locations.filter(item => !status || item.status === status),
            summary: { total: locations.length, published: 15, pilot: 0, indexable: 15 },
          },
        },
      });
    }
    if (url.pathname.includes('/categories') && categoryHandler) {
      return categoryHandler(route, url);
    }
    if (url.pathname.startsWith('/api/v1/admin/locations/')) {
      const record = locations.find(item => url.pathname.endsWith(`/${item.slug}`));
      if (route.request().method() === 'PATCH' && onPatch) {
        return onPatch(route, record);
      }
      return route.fulfill({ json: { success: true, data: record } });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
    return route.continue();
  });
  await page.goto('/location-registry-fixture');
  await page.addScriptTag({ path: path.join(publicDir, 'assets/js/pages/admin-locations.js') });
  await expect(page.locator('#efl-admin-list .efl-card')).toHaveCount(12);
}

for (const width of [320, 390, 768, 1440]) {
  test(`large location register remains paginated and compact at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openRegistry(page, baseURL);
    const summary = page.locator('#efl-admin-summary');
    const topPager = page.getByRole('navigation', { name: 'Location results pages' });
    await expect(summary).toContainText('Showing 1–12 of 180');
    await expect(topPager.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await expect(page.locator('#efl-admin-list details.efl-admin-workflow[open]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(5500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width + 1
    );
    await topPager.getByRole('button', { name: 'Next' }).click();
    await expect(summary).toContainText('Showing 13–24 of 180');
    await expect(topPager).toContainText('Page 2 of 15');
    await expect(page.locator('#efl-admin-list .efl-card').first()).toHaveAttribute(
      'data-slug',
      'fixture-13'
    );
    await page.locator('#efl-admin-search').fill('Final fixture');
    await expect(summary).toContainText('Showing 1–1 of 1');
    const card = page.locator('#efl-admin-list .efl-card');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('Location 180');
    await expect(topPager).toBeHidden();
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Edit Location 180' });
    await expect(editor).toBeVisible();
    await expect(editor.locator('#efl-intro')).toHaveValue('Synthetic introduction');
    if (width === 390) {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      const editorBox = await editor.boundingBox();
      expect(editorBox.x).toBeGreaterThanOrEqual(0);
      expect(editorBox.x + editorBox.width).toBeLessThanOrEqual(width + 1);
    }
    await editor.getByRole('button', { name: 'Close editor' }).click();
    await expect(editor).not.toBeVisible();
    await expect(card.getByRole('button', { name: 'Edit', exact: true })).toBeFocused();
  });
}

test('a slower prior filter response cannot replace the current location page', async ({
  page,
  baseURL,
}) => {
  let releaseDraft;
  const delayDraft = new Promise(resolve => {
    releaseDraft = resolve;
  });
  await openRegistry(page, baseURL, delayDraft);
  const requestedDraft = page.waitForRequest(request => request.url().includes('status=draft'));
  await page.locator('#efl-admin-filter').selectOption('draft');
  await requestedDraft;
  await page.locator('#efl-admin-filter').selectOption('published');
  await expect(page.locator('#efl-admin-summary')).toContainText('Showing 1–12 of 15');
  const draftResponse = page.waitForResponse(response => response.url().includes('status=draft'));
  releaseDraft();
  await draftResponse;
  await expect(page.locator('#efl-admin-list .efl-card').first()).toHaveAttribute(
    'data-slug',
    'fixture-1'
  );
  const topPager = page.getByRole('navigation', { name: 'Location results pages' });
  await topPager.getByRole('button', { name: 'Next' }).click();
  await expect(page.locator('#efl-admin-summary')).toContainText('Showing 13–15 of 15');
  await expect(topPager.getByRole('button', { name: 'Next' })).toBeDisabled();
  await page.locator('#efl-admin-search').fill('no such fixture');
  await expect(page.locator('#efl-admin-list')).toContainText('No location matches these filters');
});

test('a stale city save retains the reviewed draft and cannot close while awaiting confirmation', async ({
  page,
  baseURL,
}) => {
  let signalPatch;
  const patchStarted = new Promise(resolve => {
    signalPatch = resolve;
  });
  let releasePatch;
  const gate = new Promise(resolve => {
    releasePatch = resolve;
  });
  let payload;
  await openRegistry(page, baseURL, null, async route => {
    payload = route.request().postDataJSON();
    signalPatch();
    await gate;
    return route.fulfill({
      status: 409,
      json: {
        success: false,
        error: 'This location changed since you reviewed it. Your draft is still here.',
      },
    });
  });
  await page.locator('[data-slug="fixture-1"] [data-action="edit"]').click();
  const editor = page.getByRole('dialog', { name: 'Edit Location 001' });
  await editor.locator('#efl-intro').fill('My unsaved location draft');
  await editor.getByRole('button', { name: 'Save content' }).click();
  await patchStarted;
  try {
    expect(payload.expectedUpdatedAt).toBeNull();
    expect(payload.content.intro).toBe('My unsaved location draft');
    await expect(editor.locator('#efl-intro')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(editor).toBeVisible();
  } finally {
    releasePatch();
  }
  await expect(editor.locator('#efl-editor-errors')).toContainText('Your draft is still here');
  await expect(editor.locator('#efl-intro')).toBeEnabled();
  await expect(editor.locator('#efl-intro')).toHaveValue('My unsaved location draft');
  await expect(editor.locator('#efl-editor-dirty')).toHaveText('Unsaved changes');
});

test('a confirmed city save updates the baseline for the next ordinary save', async ({
  page,
  baseURL,
}) => {
  const sent = [];
  await openRegistry(page, baseURL, null, async (route, record) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    return route.fulfill({
      json: {
        success: true,
        data: {
          ...record,
          content: body.content,
          seo: body.seo,
          updatedAt: `2027-01-01T00:00:0${sent.length}.000Z`,
        },
      },
    });
  });
  await page.locator('[data-slug="fixture-1"] [data-action="edit"]').click();
  const editor = page.getByRole('dialog', { name: 'Edit Location 001' });
  for (const value of ['First saved draft', 'Second saved draft']) {
    await editor.locator('#efl-intro').fill(value);
    await editor.getByRole('button', { name: 'Save content' }).click();
    await expect(editor.locator('#efl-editor-dirty')).toBeEmpty();
    await expect(editor.locator('#efl-intro')).toBeEnabled();
  }
  expect(sent).toHaveLength(2);
  expect(sent[0].expectedUpdatedAt).toBeNull();
  expect(sent[1].expectedUpdatedAt).toBe('2027-01-01T00:00:01.000Z');
  expect(sent[1].content.intro).toBe('Second saved draft');
});

test('trade pages link to the actual category editorial workflow without editing the city hero', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let record = {
    citySlug: 'fixture-1',
    categorySlug: 'plumbing',
    categoryName: 'Plumbing',
    status: 'draft',
    updatedAt: null,
    parentVisible: true,
    publicReachable: false,
    indexable: false,
    indexingRequested: false,
    supplierCount: 3,
    gate: { score: 45, passMark: 65, blockers: ['page has never been reviewed by a human'] },
    seo: { title: 'Plumbing in fixture' },
    content: { intro: 'Trade intro', planningSections: [], faqs: [] },
  };
  const writes = [];
  let unconfirmedReceipt = false;
  const endpoint = '/api/v1/admin/locations/fixture-1/categories/plumbing';
  await openRegistry(page, baseURL, null, null, async (route, url) => {
    if (url.pathname.endsWith('/categories')) {
      return route.fulfill({
        json: {
          success: true,
          data: {
            items: url.pathname.includes('/fixture-16/')
              ? [
                  {
                    ...record,
                    citySlug: 'fixture-16',
                    categorySlug: 'electrical',
                    categoryName: 'Electrical',
                    parentVisible: false,
                  },
                ]
              : [record],
          },
        },
      });
    }
    if (url.pathname.endsWith('/preview')) {
      return route.fulfill({ contentType: 'text/html', body: '<h1>Trade preview fixture</h1>' });
    }
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      writes.push({ path: url.pathname, ...body });
      if (unconfirmedReceipt) {
        return route.fulfill({ json: { success: true, data: record } });
      }
      record = {
        ...record,
        ...body,
        status: body.status || record.status,
        updatedAt: `2027-01-01T00:00:0${writes.length}.000Z`,
        publicReachable: body.status === 'published' || record.publicReachable,
      };
    }
    return route.fulfill({ json: { success: true, data: record } });
  });
  await page.locator('#efl-admin-search').fill('Location 016');
  await page.locator('[data-slug="fixture-16"] [data-action="trade-pages"]').click();
  const unavailableRegister = page.getByRole('dialog', { name: 'Trade pages in Location 016' });
  const hiddenParent = unavailableRegister.locator('[data-slug="electrical"]');
  await hiddenParent.locator('summary', { hasText: 'Publication actions' }).click();
  await expect(hiddenParent.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
  await expect(hiddenParent).toContainText('parent location is not public');
  await unavailableRegister.getByRole('button', { name: 'Back to locations' }).click();
  await page.locator('#efl-admin-search').fill('Location 001');
  await page.locator('[data-slug="fixture-1"] [data-action="trade-pages"]').click();
  const register = page.getByRole('dialog', { name: 'Trade pages in Location 001' });
  await expect(register).toBeVisible();
  const trade = register.locator('[data-slug="plumbing"]');
  await expect(trade).toContainText('Plumbing in Location 001');
  for (const [width, text] of [
    [320, 100],
    [320, 200],
    [768, 100],
    [1440, 100],
    [390, 100],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(size => {
      document.documentElement.style.fontSize = `${size}%`;
    }, text);
    const box = await register.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    expect(await register.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }

  await trade.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit Plumbing in Location 001' });
  await expect(editor).toBeVisible();
  await expect(editor.locator('#efl-city-hero-fields')).toBeHidden();
  await editor.locator('#efl-intro').fill('Updated trade-only intro');
  await editor.getByRole('button', { name: 'Save content' }).click();
  await expect(editor.locator('#efl-editor-dirty')).toBeEmpty();
  await expect(editor.locator('#efl-intro')).toBeEnabled();
  expect(writes[0].path).toBe(endpoint);
  expect(writes[0].expectedUpdatedAt).toBeNull();
  expect(writes[0].content).not.toHaveProperty('heroSource');
  expect(writes[0].content.intro).toBe('Updated trade-only intro');
  await editor.getByRole('button', { name: 'Close editor' }).click();
  await expect(register).toBeVisible();
  await expect(trade.getByRole('button', { name: 'Edit', exact: true })).toBeFocused();
  const popupPromise = page.waitForEvent('popup');
  await trade.getByRole('button', { name: 'Preview', exact: true }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL(new RegExp(`${endpoint}/preview$`));
  await expect(popup.getByRole('heading', { name: 'Trade preview fixture' })).toBeVisible();
  await popup.close();
  await trade.locator('summary', { hasText: 'Publication actions' }).click();
  await trade.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.locator('#efl-confirm-yes').click();
  await expect(trade.getByRole('link', { name: 'Public page' })).toHaveAttribute(
    'href',
    '/locations/fixture-1/plumbing'
  );
  await expect(trade.locator('summary', { hasText: 'Publication actions' })).toBeFocused();
  await expect(trade.locator('details.efl-admin-workflow')).toHaveAttribute('open', '');
  expect(writes[1]).toMatchObject({
    path: endpoint,
    status: 'published',
    expectedUpdatedAt: '2027-01-01T00:00:01.000Z',
  });
  // A successful HTTP status without a newer revision is not an applied action.
  unconfirmedReceipt = true;
  const markReviewed = trade.getByRole('button', { name: 'Mark reviewed' });
  await markReviewed.click();
  await expect(register.locator('#efl-category-status')).toContainText('could not be confirmed');
  await expect(markReviewed).toBeFocused();
  expect(writes[2]).toMatchObject({
    markReviewed: true,
    expectedUpdatedAt: '2027-01-01T00:00:02.000Z',
  });
});
