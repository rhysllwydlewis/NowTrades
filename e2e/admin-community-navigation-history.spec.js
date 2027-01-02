import { expect, test } from '@playwright/test';

const origin = 'https://community-history.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/community/core.js',
  '/assets/js/community/admin.js',
  '/assets/js/community/appeal-review.js',
];
const pagination = { page: 1, limit: 20, total: 0, totalPages: 1 };
const LABELS = {
  dashboard: 'Dashboard',
  reports: 'Discussion Reports',
  content: 'Content',
  categories: 'Categories',
  appeals: 'Appeals',
  audit: 'Audit',
  settings: 'Settings',
};
async function fixture(page) {
  const reads = [];
  const writes = [];
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === '/admin-community')
      return route.fulfill({ path: 'public/admin-community.html', contentType: 'text/html' });
    if (scripts.includes(path) || (path.startsWith('/assets/css/') && path.endsWith('.css')))
      return route.fulfill({ path: 'public' + path });
    if (!path.startsWith('/api/')) return route.abort();
    if (req.method() !== 'GET') {
      writes.push(path);
      return route.fulfill({ status: 400, json: { error: 'Read-only fixture' } });
    }
    if (path.endsWith('/auth/me'))
      return route.fulfill({ json: { user: { id: 'fixture-admin', role: 'admin' } } });
    if (path.endsWith('/csrf-token')) return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (!path.startsWith('/api/v1/admin/community/')) return route.fulfill({ json: { items: [] } });
    const key = path.split('/').pop();
    reads.push(key);
    const responses = {
      dashboard: { content: {}, responsiveness: {}, safety: {} },
      reports: { status: 'pending', reports: [], pagination },
      content: { type: 'all', state: 'quarantined', items: [], pagination },
      categories: { categories: [] },
      appeals: { appeals: [], pagination: { ...pagination, limit: 50 } },
      audit: { actions: [], pagination: { ...pagination, limit: 50 } },
      settings: { settings: {} },
    };
    return route.fulfill({ json: responses[key] || {} });
  });
  return { reads, writes };
}
const navigation = page => page.getByRole('tablist', { name: 'Community admin sections' });
const tab = (page, key) => navigation(page).getByRole('tab', { name: LABELS[key], exact: true });
const panel = (page, key) => page.getByRole('tabpanel', { name: LABELS[key], exact: true });
async function selected(page, key, focused = false) {
  const chosen = tab(page, key);
  await expect(chosen).toHaveAttribute('aria-selected', 'true');
  await expect(chosen).toHaveAttribute('tabindex', '0');
  await expect(navigation(page).locator('[aria-selected="true"]')).toHaveCount(1);
  await expect(navigation(page).locator('[tabindex="0"]')).toHaveCount(1);
  await expect(panel(page, key)).toBeVisible();
  await expect.poll(() => new URL(page.url()).hash).toBe('#' + key);
  if (focused) await expect(chosen).toBeFocused();
}
const historyLength = page => page.evaluate(() => history.length);
const back = page => page.evaluate(() => history.back());
const forward = page => page.evaluate(() => history.forward());

for (const width of [320, 390, 768, 1440]) {
  test(`Back, Forward and repeated selection restore one visible panel at ${width}px without duplicate reads or history entries`, async ({
    page,
  }) => {
    const state = await fixture(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(origin + '/admin-community#reports');
    await selected(page, 'reports');
    await expect(panel(page, 'reports')).toContainText('0 reports');
    const initialLength = await historyLength(page);
    await tab(page, 'content').click();
    await selected(page, 'content', true);
    await expect(panel(page, 'content')).toContainText('0 held items');
    await tab(page, 'appeals').click();
    await selected(page, 'appeals', true);
    await expect(panel(page, 'appeals')).toContainText('No appeals');
    expect(await historyLength(page)).toBe(initialLength + 2);
    await tab(page, 'appeals').click();
    expect(await historyLength(page)).toBe(initialLength + 2);
    await back(page);
    await selected(page, 'content', true);
    await expect(panel(page, 'content')).toContainText('0 held items');
    await back(page);
    await selected(page, 'reports', true);
    await expect(panel(page, 'reports')).toContainText('0 reports');
    await forward(page);
    await selected(page, 'content', true);
    await expect(panel(page, 'content')).toContainText('0 held items');
    await forward(page);
    await selected(page, 'appeals', true);
    await expect(panel(page, 'appeals')).toContainText('No appeals');
    expect(await historyLength(page)).toBe(initialLength + 2);
    expect(state.reads).toEqual([
      'reports',
      'content',
      'appeals',
      'content',
      'reports',
      'content',
      'appeals',
    ]);
    expect(state.writes).toEqual([]);
  });
}

test('unknown and empty fragments replace to Dashboard and remain canonical on Back and Forward', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto(origin + '/admin-community#unsupported-section');
  await selected(page, 'dashboard');
  await expect.poll(() => state.reads.length).toBe(1);
  expect(state.reads).toEqual(['dashboard']);
  const initialLength = await historyLength(page);
  await tab(page, 'reports').click();
  await selected(page, 'reports', true);
  await expect(panel(page, 'reports')).toContainText('0 reports');
  await page.evaluate(() => {
    location.hash = 'another-unknown';
  });
  await selected(page, 'dashboard', true);
  await expect.poll(() => state.reads.length).toBe(3);
  expect(await historyLength(page)).toBe(initialLength + 2);
  await back(page);
  await selected(page, 'reports', true);
  await expect(panel(page, 'reports')).toContainText('0 reports');
  await forward(page);
  await selected(page, 'dashboard', true);
  await expect.poll(() => state.reads.length).toBe(5);
  expect(await historyLength(page)).toBe(initialLength + 2);
  // Browser navigation to an empty fragment still creates only its own entry.
  await page.evaluate(() => {
    location.hash = '';
  });
  await selected(page, 'dashboard', true);
  expect(await historyLength(page)).toBe(initialLength + 3);
  expect(state.reads).toEqual(['dashboard', 'reports', 'dashboard', 'reports', 'dashboard']);
  expect(state.writes).toEqual([]);
});

test('browser traversal restores a valid history entry and does not steal focus from outside the tab strip', async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto(origin + '/admin-community');
  await selected(page, 'dashboard');
  await expect.poll(() => state.reads.length).toBe(1);
  await tab(page, 'audit').click();
  await selected(page, 'audit', true);
  await expect(panel(page, 'audit')).toContainText('No moderation actions yet');
  // Build a same-document browser entry, then traverse it normally.
  await page.evaluate(() => history.pushState({ fixture: true }, '', '#settings'));
  await back(page);
  await selected(page, 'audit', true);
  const footer = page.locator('footer [data-cookie-prefs]');
  await footer.focus();
  await forward(page);
  await selected(page, 'settings');
  await expect(panel(page, 'settings').getByLabel('Auto-archive after (days)')).toBeVisible();
  await expect(footer).toBeFocused();
  expect(state.reads).toEqual(['dashboard', 'audit', 'settings']);
  expect(state.writes).toEqual([]);
});
