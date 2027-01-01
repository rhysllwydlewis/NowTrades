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
