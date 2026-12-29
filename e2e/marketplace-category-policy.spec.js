'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { ACTIVE_MARKETPLACE_CATEGORIES } = require('../utils/marketplaceCategories');
const root = path.resolve(__dirname, '../public');
const origin = 'https://marketplace-categories.fixture.test';
const labels = [
  'Tools & equipment',
  'Building materials',
  'Plumbing & heating',
  'Electrical supplies',
  'Garden & landscaping',
  'Fixtures & fittings',
  'Workwear & accessories',
];
const legacy = {
  id: 'legacy-fixture',
  userId: 'fixture-owner',
  title: 'Retired listing fixture',
  description: 'Retained historical listing',
  price: 10,
  category: 'attire',
  condition: 'good',
  status: 'active',
  approved: true,
  createdAt: '2026-01-01T00:00:00Z',
  images: [],
};
const mime = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};
async function serveFixture(page, role = 'customer') {
  const writes = [];
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', async route => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    if (u.pathname.startsWith('/api/')) {
      if (u.pathname.includes('/auth/me'))
        return route.fulfill({
          json: {
            user: {
              id: 'fixture-owner',
              name: 'Test owner',
              email: 'fixture@example.invalid',
              role,
              verified: true,
            },
          },
        });
      if (u.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'synthetic' } });
      if (u.pathname.endsWith('/my-listings/legacy-fixture'))
        return route.fulfill({ json: { listing: legacy } });
      if (u.pathname === '/api/admin/marketplace/listings')
        return route.fulfill({
          json: { listings: [{ ...legacy, status: 'pending', approved: false }] },
        });
      if (u.pathname.endsWith('/my-listings'))
        return route.fulfill({ json: { listings: [legacy] } });
      if (u.pathname.endsWith('/saved'))
        return route.fulfill({
          json: { savedItems: [{ id: legacy.id, savedAt: legacy.createdAt, listing: null }] },
        });
      if (u.pathname.endsWith('/listings/legacy-fixture')) {
        if (route.request().method() === 'PUT') {
          writes.push(route.request().postDataJSON());
          return route.fulfill({ json: { ok: true, listing: { ...legacy, ...writes.at(-1) } } });
        }
        return route.fulfill({ status: 404, json: { error: 'Listing not available' } });
      }
      return route.fulfill({ json: { listings: [] } });
    }
    const htmlPages = {
      '/marketplace': 'marketplace.html',
      '/supplier/marketplace-new-listing': 'supplier/marketplace-new-listing.html',
      '/my-marketplace-listings': 'my-marketplace-listings.html',
      '/admin-marketplace': 'admin-marketplace.html',
    };
    const file = path.resolve(root, htmlPages[u.pathname] || u.pathname.slice(1));
    if (!file.startsWith(root + path.sep)) return route.abort();
    try {
      return route.fulfill({
        status: 200,
        contentType: mime[path.extname(file)] || 'application/octet-stream',
        body: await fs.readFile(file),
      });
    } catch {
      return route.fulfill({ status: 404, body: '' });
    }
  });
  return writes;
}
async function options(selector) {
  return selector
    .locator('option')
    .evaluateAll(nodes =>
      nodes
        .filter(node => node.value)
        .map(node => ({ value: node.value, label: node.textContent.trim() }))
    );
}
const expected = ACTIVE_MARKETPLACE_CATEGORIES.map((value, i) => ({ value, label: labels[i] }));

test('public and new listing selectors contain exactly the seven trade categories; prior direct link is unavailable', async ({
  page,
}) => {
  await serveFixture(page);
  await page.goto(`${origin}/marketplace?listing=legacy-fixture`);
  expect(await options(page.locator('#marketplace-filter-category'))).toEqual(expected);
  await expect(page.getByText('That listing is no longer available')).toBeVisible();
  await expect(page.getByRole('dialog', { name: legacy.title })).toHaveCount(0);
  await page.goto(`${origin}/supplier/marketplace-new-listing`);
  await expect(page.locator('#new-listing-form button[type="submit"]')).toBeEnabled();
  expect(await options(page.locator('#listing-category'))).toEqual(expected);
  await expect(page.locator('#legacy-category-note')).toBeHidden();
});

test('owner can retain or recategorize archived listing without exposing other retired choices, and deactivate without deleting', async ({
  page,
}) => {
  const writes = await serveFixture(page);
  await page.goto(`${origin}/supplier/marketplace-new-listing?edit=legacy-fixture`);
  await expect(page.locator('#listing-category')).toHaveValue('attire');
  expect(await options(page.locator('#listing-category'))).toEqual([
    ...expected,
    { value: 'attire', label: 'Retain existing category (attire)' },
  ]);
  await expect(page.locator('#legacy-category-note')).toBeVisible();
  await page.locator('#listing-category').selectOption('tools');
  await expect(page.locator('#listing-category')).toHaveValue('tools');
  await page.goto(`${origin}/my-marketplace-listings`);
  await expect(page.getByText('Archived category · hidden publicly')).toBeVisible();
  const card = page.locator('.listing-card').filter({ hasText: legacy.title });
  await expect(card.getByRole('button', { name: 'Edit' })).toBeVisible();
  const deactivate = card.getByRole('button', { name: 'Deactivate' });
  await deactivate.click();
  const confirmation = page.getByRole('dialog', { name: 'Deactivate' });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  await expect(deactivate).toBeFocused();
  expect(writes).toHaveLength(0);
  await deactivate.click();
  await confirmation.getByRole('button', { name: 'Deactivate' }).click();
  await expect.poll(() => writes.at(-1)).toEqual({ status: 'removed' });
  await page.getByRole('button', { name: 'Saved Items' }).click();
  await expect(page.getByText('Listing unavailable')).toBeVisible();
  await expect(page.getByText(legacy.title)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove Saved' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'View in Marketplace' })).toHaveCount(0);
});

test('staff management lists trade filters and permits only current archived category or active categories to edit', async ({
  page,
}) => {
  await serveFixture(page, 'admin');
  await page.goto(`${origin}/admin-marketplace`);
  await expect(page.locator('#listings-container')).toContainText(legacy.title);
  expect((await options(page.locator('#categoryFilter'))).slice(0, 7)).toEqual(expected);
  await expect(page.getByText('Hidden from public marketplace')).toBeVisible();
  await expect(page.locator('[data-listing-action="approve"]')).toHaveCount(0);
  await page.locator('[data-listing-action="edit"]').click();
  await expect(page.locator('#editStatus')).toHaveValue('pending');
  await expect(page.locator('#editCategory')).toHaveValue('attire');
  expect(await options(page.locator('#editCategory'))).toEqual([
    ...expected,
    { value: 'attire', label: 'Retain existing category (attire)' },
  ]);
});

test('pending photo previews reserve their slots and a late cancelled read cannot add a sixth image', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.fixtureReaders = [];
    window.FileReader = class {
      readAsDataURL(file) {
        this.file = file;
        window.fixtureReaders.push(this);
      }
    };
  });
  await serveFixture(page);
  await page.goto(`${origin}/supplier/marketplace-new-listing`);
  await expect(page.locator('#new-listing-form button[type="submit"]')).toBeEnabled();
  const input = page.locator('#listing-images');
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO3fOJUAAAAASUVORK5CYII=',
    'base64'
  );
  const files = prefix =>
    Array.from({ length: 4 }, (_, i) => ({
      name: `${prefix}-${i}.png`,
      mimeType: 'image/png',
      buffer: png,
    }));
  await input.setInputFiles(files('first'));
  await input.setInputFiles(files('second'));
  await expect.poll(() => page.evaluate(() => window.fixtureReaders.length)).toBe(5);
  await page
    .locator('#new-listing-form')
    .evaluate(form => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await expect(
    page.getByText('Wait for the selected photos to finish processing before submitting.')
  ).toBeVisible();
  await expect(page.locator('#new-listing-form button[type="submit"]')).toBeEnabled();
  await page.evaluate(() => window.fixtureReaders[0].onabort());
  await input.setInputFiles(files('replacement'));
  await expect.poll(() => page.evaluate(() => window.fixtureReaders.length)).toBe(6);
  await page.evaluate(
    dataUrl => {
      // The first reader was cancelled. Even if an old callback arrives, it
      // must not occupy a slot or change the current selection.
      for (const reader of window.fixtureReaders) {
        reader.onload({ target: { result: dataUrl } });
      }
    },
    `data:image/png;base64,${png.toString('base64')}`
  );
  await expect(page.locator('#image-preview-grid .image-preview-item')).toHaveCount(5);
  await expect(page.locator('#listing-images-status')).toHaveText('5 of 5 photos selected.');
  await page.locator('[data-remove-image="0"]').click();
  await expect(page.locator('#listing-images-status')).toHaveText('4 of 5 photos selected.');
  await input.setInputFiles(files('last'));
  await expect.poll(() => page.evaluate(() => window.fixtureReaders.length)).toBe(7);
  await page.evaluate(
    dataUrl => window.fixtureReaders.at(-1).onload({ target: { result: dataUrl } }),
    `data:image/png;base64,${png.toString('base64')}`
  );
  await expect(page.locator('#listing-images-status')).toHaveText('5 of 5 photos selected.');
});
