import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const origin = 'https://community-tabs-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/community/core.js',
  '/assets/js/community/admin.js',
  '/assets/js/community/appeal-review.js',
];

async function fixture(page, textSize) {
  const state = { requests: [], writes: [], releaseCategories: null };
  const pagination = { page: 1, limit: 20, total: 0, totalPages: 1 };
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-community')
      return route.fulfill({
        body: readFileSync('public/admin-community.html', 'utf8').replace(
          '<html lang="en-GB">',
          `<html lang="en-GB" style="font-size:${textSize}% !important">`
        ),
        contentType: 'text/html',
      });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    ) {
      return route.fulfill({ path: `public${url.pathname}` });
    }
    if (!url.pathname.startsWith('/api/')) return route.abort();
    if (request.method() !== 'GET') {
      state.writes.push(url.pathname);
      return route.fulfill({ status: 400, json: { error: 'Read-only fixture' } });
    }
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({ json: { user: { id: 'fixture-moderator', role: 'admin' } } });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-token' } });
    if (!url.pathname.startsWith('/api/v1/admin/community/'))
      return route.fulfill({ json: { items: [] } });
    const tab = url.pathname.split('/').pop();
    state.requests.push(tab);
    if (tab === 'dashboard')
      return route.fulfill({ json: { content: {}, responsiveness: {}, safety: {} } });
    if (tab === 'reports')
      return route.fulfill({ json: { status: 'pending', reports: [], pagination } });
    if (tab === 'content')
      return route.fulfill({ json: { type: 'all', state: 'quarantined', items: [], pagination } });
    if (tab === 'categories') {
      await new Promise(resolve => {
        state.releaseCategories = resolve;
      });
      return route.fulfill({
        json: { categories: [{ name: 'Delayed category fixture', slug: 'fixture', order: 1 }] },
      });
    }
    if (tab === 'appeals')
      return route.fulfill({ json: { appeals: [], pagination: { ...pagination, limit: 50 } } });
    if (tab === 'audit')
      return route.fulfill({ json: { actions: [], pagination: { ...pagination, limit: 50 } } });
    if (tab === 'settings') return route.fulfill({ json: { settings: {} } });
    return route.fulfill({ json: {} });
  });
  return state;
}

for (const [width, textSize] of [
  [320, 100],
  [320, 200],
  [390, 100],
  [768, 100],
  [1440, 100],
]) {
  test(`moderation tabs retain focus and readable labels at ${width}px at ${textSize}% text`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const state = await fixture(page, textSize);
    await page.goto(origin + '/admin-community#reports');
    const navigation = page.getByRole('tablist', { name: 'Community admin sections' });
    const tab = name => navigation.getByRole('tab', { name, exact: true });
    const panel = name => page.getByRole('tabpanel', { name, exact: true });

    async function selected(name, key, focused = true) {
      const chosen = tab(name);
      await expect(chosen).toHaveAttribute('aria-selected', 'true');
      await expect(chosen).toHaveAttribute('tabindex', '0');
      await expect(chosen).toHaveAttribute('aria-controls', 'efc-admin-panel');
      await expect(navigation.locator('[aria-selected="true"]')).toHaveCount(1);
      await expect(navigation.locator('[tabindex="0"]')).toHaveCount(1);
      await expect(panel(name)).toBeVisible();
      expect(new URL(page.url()).hash).toBe('#' + key);
      if (focused) await expect(chosen).toBeFocused();
      await expect
        .poll(() =>
          chosen.evaluate(element => {
            const box = element.getBoundingClientRect();
            const strip = element.parentElement.getBoundingClientRect();
            return box.left >= strip.left - 1 && box.right <= strip.right + 1 && box.height >= 44;
          })
        )
        .toBe(true);
    }

    await selected('Discussion Reports', 'reports', false);
    await expect(panel('Discussion Reports')).toContainText('0 reports');
    // Direct keyboard activation used to remove the focused tab from the document.
    await tab('Content').focus();
    await page.keyboard.press('Enter');
    await selected('Content', 'content');
    await expect(panel('Content')).toContainText('0 held items');
    await page.keyboard.press('ArrowRight');
    await selected('Categories', 'categories');
    await expect.poll(() => Boolean(state.releaseCategories)).toBe(true);
    await page.keyboard.press('ArrowRight');
    await selected('Appeals', 'appeals');
    await expect(panel('Appeals')).toContainText('No appeals');
    const response = page.waitForResponse(res => res.url().endsWith('/categories'));
    state.releaseCategories();
    await response;
    await expect(panel('Appeals')).not.toContainText('Delayed category fixture');
    await expect(tab('Appeals')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await selected('Audit', 'audit');
    await expect(panel('Audit')).toContainText('No moderation actions yet');
    await page.keyboard.press('End');
    await selected('Settings', 'settings');
    await expect(panel('Settings').getByLabel('Auto-archive after (days)')).toBeVisible();
    await page.keyboard.press('Home');
    await selected('Dashboard', 'dashboard');
    await page.keyboard.press('ArrowLeft');
    await selected('Settings', 'settings');
    await page.keyboard.press('ArrowRight');
    await selected('Dashboard', 'dashboard');
    await page.evaluate(() => history.back());
    await selected('Settings', 'settings');
    await page.keyboard.press('Tab');
    await expect(panel('Settings')).toBeFocused();
    expect(state.writes).toEqual([]);
  });
}

test('confirmed senior category forms use reviewed revisions, preserve interrupted drafts and require exact audit receipts', async ({
  page,
}) => {
  const revision = '2026-12-20T10:00:00.000Z';
  const changedRevision = '2026-12-20T10:30:00.000Z';
  const updatedAt = '2026-12-20T11:00:00.000Z';
  const existing = {
    id: 'fixture-category',
    slug: 'existing',
    name: 'Existing fixture',
    description: 'Existing description',
    icon: '💬',
    order: 10,
    visible: true,
    archived: false,
    rules: null,
    updatedAt: revision,
  };
  let categories = [
    existing,
    { id: 'legacy-fixture', slug: 'legacy', name: 'Legacy fixture', order: 20, visible: true },
  ];
  let role = 'moderator';
  let releaseCreate;
  const requests = [];
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-community')
      return route.fulfill({ path: 'public/admin-community.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({ json: { user: { id: 'fixture-senior', role: 'admin' } } });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture-token' } });
    if (url.pathname === '/api/v1/community/me')
      return route.fulfill({ json: { authenticated: true, role } });
    if (url.pathname === '/api/v1/admin/community/categories' && request.method() === 'GET')
      return route.fulfill({ json: { categories } });
    if (url.pathname === '/api/v1/admin/community/categories' && request.method() === 'POST') {
      // No real operation: every request is handled only in this local browser fixture.
      const body = request.postDataJSON();
      requests.push({ method: 'POST', body });
      expect(body).toEqual({
        name: 'Created fixture',
        slug: 'created-fixture',
        description: 'Ordinary description',
        icon: '💬',
        order: 999,
        visible: true,
        rules: '',
      });
      const category = {
        ...body,
        id: 'ccat_1234567890abcdef12',
        rules: null,
        archived: false,
        createdAt: revision,
        updatedAt: revision,
      };
      if (requests.length === 1) {
        await new Promise(resolve => {
          releaseCreate = resolve;
        });
        return route.fulfill({ status: 201, json: { category, auditId: null } });
      }
      categories = [...categories, category];
      return route.fulfill({ status: 201, json: { category, auditId: 'cmod_1234567890abcdef12' } });
    }
    if (
      url.pathname === '/api/v1/admin/community/categories/fixture-category' &&
      request.method() === 'PATCH'
    ) {
      const body = request.postDataJSON();
      requests.push({ method: 'PATCH', body });
      const editCount = requests.filter(row => row.method === 'PATCH').length;
      expect(body).toEqual({
        name: 'Reviewed fixture',
        order: 15,
        visible: false,
        expectedUpdatedAt: editCount === 1 ? revision : changedRevision,
      });
      if (editCount === 1)
        return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
      const category = {
        ...categories.find(row => row.id === existing.id),
        name: body.name,
        order: body.order,
        visible: body.visible,
        updatedAt,
      };
      categories = categories.map(row => (row.id === category.id ? category : row));
      return route.fulfill({ json: { category, auditId: 'cmod_1234567890abcdef13' } });
    }
    if (request.method() !== 'GET') throw Error('Unexpected fixture mutation');
    return route.fulfill({ json: { items: [] } });
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(origin + '/admin-community#categories');
  await expect(page.getByText('Existing fixture', { exact: false })).toBeVisible();
  await expect(
    page.getByText('Category maintenance requires senior moderator access.')
  ).toBeVisible();
  await expect(page.locator('[data-category-maintenance]')).toHaveCount(0);
  role = 'senior_moderator';
  await page.reload();
  const createSummary = page.getByText('Create category', { exact: true }).first();
  await expect(createSummary).toBeVisible();
  await createSummary.focus();
  await page.keyboard.press('Enter');
  const createForm = page.locator('form[data-category-maintenance]:not([data-category-id])');
  await expect(createForm).toBeVisible();
  await expect(page.locator('form[data-category-id="legacy-fixture"]')).toHaveCount(0);
  await createForm.getByLabel('Name', { exact: true }).fill('Created fixture');
  await createForm.getByLabel('Address (slug)').fill('created-fixture');
  await createForm.getByLabel('Description').fill('Ordinary description');
  const existingCard = page.locator('.efc-discussion').filter({ hasText: 'Existing fixture' });
  const editSummary = existingCard.getByText('Edit category', { exact: true });
  await editSummary.focus();
  await page.keyboard.press('Enter');
  const editForm = page.locator('form[data-category-id="fixture-category"]');
  await expect(editForm).toBeVisible();
  await editForm.getByLabel('Name', { exact: true }).fill('Reviewed fixture');
  await editForm.getByLabel('Order', { exact: true }).fill('15');
  await editForm.getByLabel('Visible', { exact: true }).uncheck();
  const createButton = createForm.getByRole('button', { name: 'Create category' });
  await createButton.click();
  await expect.poll(() => requests.length).toBe(1);
  await expect(createButton).toBeDisabled();

  // Both drafts survive a tab transition while the first operation is pending.
  await page.getByRole('tab', { name: 'Dashboard' }).click();
  await page.getByRole('tab', { name: 'Categories' }).click();
  await expect(createForm.getByLabel('Name', { exact: true })).toHaveValue('Created fixture');
  await expect(createButton).toBeDisabled();
  await expect(editForm.getByLabel('Name', { exact: true })).toHaveValue('Reviewed fixture');
  releaseCreate();
  await expect(page.locator('#efc-live')).toHaveText(
    'Category change was not confirmed. Reload and review before retrying.'
  );
  await expect(createForm.getByLabel('Name', { exact: true })).toHaveValue('Created fixture');
  await expect(createButton).toBeDisabled();
  await createForm.getByRole('button', { name: 'Refresh to review' }).click();
  await expect(createForm.getByRole('button', { name: 'Use reviewed draft' })).toBeVisible();
  await expect(createButton).toBeDisabled();
  expect(requests).toHaveLength(1);
  await createForm.getByRole('button', { name: 'Use reviewed draft' }).click();
  await expect(createButton).toBeEnabled();
  await createButton.click();
  await expect(page.locator('#efc-live')).toHaveText('Category created.');
  await expect(page.getByRole('heading', { name: /Created fixture/ })).toBeVisible();

  // A confirmed create clears only its own draft, not the dirty edit.
  await expect(editForm).toBeVisible();
  await expect(editForm.getByLabel('Name', { exact: true })).toHaveValue('Reviewed fixture');
  await expect(editForm.getByLabel('Order', { exact: true })).toHaveValue('15');
  const save = editForm.getByRole('button', { name: 'Save category' });
  await save.click();
  await expect(page.locator('#efc-live')).toContainText('Fixture unavailable');
  await expect(editForm.getByLabel('Name', { exact: true })).toHaveValue('Reviewed fixture');
  await expect(save).toBeDisabled();

  // New current revision: retain the draft but require explicit reviewed rebase;
  // an untouched field changed elsewhere must not be overwritten or submitted.
  categories = categories.map(row =>
    row.id === existing.id
      ? {
          ...row,
          name: 'Concurrent fixture',
          description: 'New current description',
          updatedAt: changedRevision,
        }
      : row
  );
  await editForm.getByRole('button', { name: 'Refresh to review' }).click();
  await expect(editForm.locator('[data-category-draft-note]')).toContainText(
    'name: Concurrent fixture'
  );
  await expect(save).toBeDisabled();
  expect(requests).toHaveLength(3);
  await editForm.getByRole('button', { name: 'Use reviewed draft' }).click();
  await expect(editForm.getByLabel('Description')).toHaveValue('New current description');
  await expect(editForm.getByLabel('Name', { exact: true })).toHaveValue('Reviewed fixture');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator('#efc-live')).toHaveText('Category saved.');
  await expect(page.getByRole('heading', { name: /Reviewed fixture/ })).toBeVisible();
  expect(requests).toHaveLength(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
