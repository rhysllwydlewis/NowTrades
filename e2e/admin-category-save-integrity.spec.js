import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const assets = path.resolve(__dirname, '../public');
const html = fs.readFileSync(path.join(assets, 'admin-homepage.html'), 'utf8');
const script = fs.readFileSync(
  path.join(assets, 'assets/js/pages/admin-homepage-rebuild.js'),
  'utf8'
);
const records = () =>
  ['A', 'B'].map(id => ({
    id,
    name: id,
    slug: id.toLowerCase(),
    heroImage: '/old.png',
    pexelsAttribution: 'Old credit',
  }));
const deferred = () => {
  let resolve;
  const promise = new Promise(r => {
    resolve = r;
  });
  return { promise, resolve };
};

async function editor(page, store, handler) {
  // Execute the shipped category controls against entirely synthetic in-memory receipts.
  await page.route('**/*', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: html
          .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<link\b[^>]*>/gi, ''),
      });
    if (!pathname.startsWith('/api/')) return route.abort();
    if (await handler(route, pathname)) return;
    if (pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: { role: 'admin' } } });
    if (pathname.endsWith('/csrf-token')) return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (pathname.endsWith('/manager'))
      return route.fulfill({ json: { manager: { activeVersion: 'v1', versions: {} } } });
    if (pathname === '/api/v1/categories') return route.fulfill({ json: { items: store } });
    return route.fulfill({ json: {} });
  });
  await page.goto('http://category.test/');
  await page.addScriptTag({ content: script });
  await expect(page.locator('[data-edit-category="A"]')).toHaveCount(1);
}
const edit = (p, id) => p.locator('[data-edit-category="' + id + '"]').evaluate(e => e.click());
const click = (p, id) => p.locator('#' + id).evaluate(e => e.click());

test('cancelling while waiting for the token never writes to the reopened record', async ({
  page,
}) => {
  const blocked = deferred(),
    release = deferred(),
    writes = [];
  await editor(page, records(), async (route, path) => {
    if (path.endsWith('/csrf-token')) {
      blocked.resolve();
      await release.promise;
      await route.fulfill({ json: { csrfToken: 'fixture' } });
      return true;
    }
    if (route.request().method() !== 'GET') writes.push(path);
  });
  await edit(page, 'A');
  await click(page, 'saveCategoryBtn');
  await blocked.promise;
  await click(page, 'cancelCategoryBtn');
  await edit(page, 'B');
  await page.locator('#categoryName').fill('B draft');
  const token = page.waitForResponse(r => r.url().endsWith('/csrf-token'));
  release.resolve();
  await token;
  await page.evaluate(
    () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
  );
  expect(writes).toEqual([]);
  await expect(page.locator('#categoryName')).toHaveValue('B draft');
});

test('an in-flight A receipt cannot close B, replace its draft or duplicate the save', async ({
  page,
}) => {
  const recordsA = records(),
    blocked = deferred(),
    release = deferred(),
    writes = [];
  await editor(page, recordsA, async (route, path) => {
    if (route.request().method() === 'PUT') {
      writes.push(path);
      blocked.resolve();
      await release.promise;
      await route.fulfill({ json: { ok: true, category: recordsA[0] } });
      return true;
    }
  });
  await edit(page, 'A');
  await click(page, 'saveCategoryBtn');
  await blocked.promise;
  await page.locator('#saveCategoryBtn').dispatchEvent('click');
  await click(page, 'cancelCategoryBtn');
  await edit(page, 'B');
  await page.locator('#categoryName').fill('B draft');
  const refresh = page.waitForResponse(r => r.url().endsWith('/api/v1/categories'));
  release.resolve();
  await refresh;
  expect(writes).toEqual(['/api/v1/admin/categories/A']);
  await expect(page.locator('#categoryModal')).toBeVisible();
  await expect(page.locator('#categoryName')).toHaveValue('B draft');
});

test('an invalid photo blocks all edits; a failed replacement preserves the saved image and credit', async ({
  page,
}) => {
  const store = records(),
    writes = [];
  await editor(page, store, async (route, path) => {
    if (route.request().method() === 'PUT') {
      const update = route.request().postDataJSON();
      writes.push(update);
      Object.assign(store[0], update);
      await route.fulfill({ json: { ok: true, category: store[0] } });
      return true;
    }
    if (path.endsWith('hero-image')) {
      await route.fulfill({ status: 422, json: { error: 'Fixture rejected' } });
      return true;
    }
  });
  await edit(page, 'A');
  await page.locator('#categoryName').fill('New A');
  await click(page, 'imgTabUpload');
  const photo = page.locator('#categoryCustomImage');
  await photo.setInputFiles({
    name: 'bad.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('fixture'),
  });
  await click(page, 'saveCategoryBtn');
  expect(writes).toHaveLength(0);
  await photo.setInputFiles({
    name: 'valid.png',
    mimeType: 'image/png',
    buffer: Buffer.from('fixture'),
  });
  await click(page, 'saveCategoryBtn');
  await expect(page.locator('#homepageStatus')).toContainText(
    'New A saved. Image replacement not confirmed'
  );
  expect(writes).toHaveLength(1);
  expect(writes[0]).not.toHaveProperty('heroImage');
  expect(writes[0]).not.toHaveProperty('pexelsAttribution');
  expect(store[0]).toMatchObject({
    name: 'New A',
    heroImage: '/old.png',
    pexelsAttribution: 'Old credit',
  });
  await expect(page.locator('#categoryModal')).toBeVisible();
});

test('retrying a failed new-category image updates the created ID, not a second POST', async ({
  page,
}) => {
  const store = records(),
    writes = [];
  let attempts = 0;
  await editor(page, store, async (route, path) => {
    if (route.request().method() === 'GET') return;
    writes.push([route.request().method(), path]);
    if (path.endsWith('hero-image')) {
      attempts++;
      await route.fulfill(
        attempts === 1
          ? { status: 503, json: { error: 'Upload failed' } }
          : { json: { ok: true, category: { id: 'C' }, imageUrl: '/fixture.png' } }
      );
    } else {
      const category = { ...route.request().postDataJSON(), id: 'C' };
      await route.fulfill({ json: { ok: true, category } });
    }
    return true;
  });
  await click(page, 'addCategoryBtn');
  await page.locator('#categoryName').fill('New C');
  await click(page, 'imgTabUpload');
  await page
    .locator('#categoryCustomImage')
    .setInputFiles({ name: 'valid.png', mimeType: 'image/png', buffer: Buffer.from('fixture') });
  await click(page, 'saveCategoryBtn');
  await expect(page.locator('#homepageStatus')).toContainText('Image replacement not confirmed');
  await click(page, 'saveCategoryBtn');
  await expect(page.locator('#categoryModal')).toBeHidden();
  expect(writes).toEqual([
    ['POST', '/api/v1/admin/categories'],
    ['POST', '/api/v1/admin/categories/C/hero-image'],
    ['PUT', '/api/v1/admin/categories/C'],
    ['POST', '/api/v1/admin/categories/C/hero-image'],
  ]);
});

test('category URL is permanent and hiding a card keeps the record available to restore', async ({
  page,
}) => {
  const store = records();
  const writes = [];
  await editor(page, store, async (route, pathname) => {
    if (pathname === '/api/v1/admin/categories/A/visibility') {
      const body = route.request().postDataJSON();
      writes.push({ method: route.request().method(), body });
      store[0].visible = body.visible;
      await route.fulfill({ json: { ok: true, category: store[0] } });
      return true;
    }
  });
  await page.evaluate(() => {
    window.AdminShared = { showConfirmModal: async () => true };
  });
  await edit(page, 'A');
  await expect(page.locator('#categorySlug')).toHaveJSProperty('readOnly', true);
  await expect(page.locator('#categorySlug')).toHaveValue('a');
  await click(page, 'cancelCategoryBtn');
  const visibility = page.locator('[data-category-visibility="A"]');
  await expect(visibility).toHaveText('Hide');
  await visibility.evaluate(button => button.click());
  await expect(visibility).toHaveText('Show');
  await expect(page.locator('[data-edit-category="A"]')).toHaveCount(1);
  await expect(page.locator('#homepageStatus')).toContainText('Existing links are unchanged');
  await visibility.evaluate(button => button.click());
  await expect(visibility).toHaveText('Hide');
  expect(writes).toEqual([
    { method: 'PUT', body: { visible: false } },
    { method: 'PUT', body: { visible: true } },
  ]);
});
