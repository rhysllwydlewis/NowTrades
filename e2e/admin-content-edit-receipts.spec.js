import { test, expect } from '@playwright/test';

const origin = 'https://admin-content-fixture.test';
const allowed = new Set([
  '/assets/js/admin-shared.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-content-receipts.js',
  '/assets/js/pages/admin-content-init.js',
]);
async function fixture(page, kind) {
  const rows = [],
    receipts = new Map(),
    writes = [];
  const plural = kind === 'faq' ? 'faqs' : 'announcements';
  let loseFirst = true,
    stale = false;
  await page.addInitScript(() => {
    window.__EF_DASHBOARD_USER__ = { id: 'fixture-admin' };
    window.__CSRF_TOKEN__ = 'fixture-only';
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()),
      p = url.pathname,
      method = route.request().method();
    if (url.origin !== origin) return route.abort();
    if (p === '/admin-content')
      return route.fulfill({ path: 'public/admin-content.html', contentType: 'text/html' });
    if (allowed.has(p) || (p.startsWith('/assets/css/') && p.endsWith('.css')))
      return route.fulfill({ path: 'public' + p });
    if (p.startsWith('/api/admin/content/edit-receipts/')) {
      const found = receipts.get(p.split('/').pop());
      return route.fulfill({ status: found ? 200 : 404, json: found || { error: 'Not found' } });
    }
    const api = '/api/admin/content/' + plural;
    if (p === api && method === 'GET') return route.fulfill({ json: rows });
    if (p === api + '/fixture-id' && method === 'GET') return route.fulfill({ json: rows[0] });
    if (p.startsWith(api) && ['POST', 'PUT', 'DELETE'].includes(method)) {
      const body = route.request().postDataJSON();
      writes.push({ body, method });
      if (stale)
        return route.fulfill({
          status: 409,
          json: { error: 'This item has changed. Your changes were not applied.' },
        });
      const prior = receipts.get(body.requestId);
      if (prior) return route.fulfill({ json: { ...prior, replayed: true } });
      const row = {
        ...body,
        id: 'fixture-id',
        editRevision: 'fixture-rev',
        publicationUnverified: false,
        ...(kind === 'announcement' ? { visibility: 'public-banner' } : {}),
      };
      if (method === 'POST') rows.push(row);
      const receipt = {
        success: true,
        requestId: body.requestId,
        kind,
        action: method === 'POST' ? 'create' : 'update',
        id: 'fixture-id',
        editRevision: 'fixture-rev',
      };
      receipts.set(body.requestId, receipt);
      if (loseFirst) {
        loseFirst = false;
        return route.abort('failed');
      }
      return route.fulfill({ json: { ...receipt, [kind]: row } });
    }
    return route.fulfill({ json: [] });
  });
  return {
    rows,
    writes,
    setStale: () => {
      stale = true;
    },
  };
}
async function start(page, kind) {
  await page.goto(origin + '/admin-content', { waitUntil: 'domcontentloaded' });
  if (kind === 'faq') await page.locator('[data-tab="faqs"]').click();
  await page.locator(kind === 'faq' ? '#addFAQBtn' : '#addAnnouncementBtn').click();
  if (kind === 'faq') {
    await page.locator('#faqQuestion').fill('Fixture question?');
    await page.locator('#faqAnswer').fill('Synthetic answer.');
  } else await page.locator('#announcementMessage').fill('Synthetic draft notice.');
  return page.locator(kind === 'faq' ? '#faqForm' : '#announcementForm');
}
for (const kind of ['faq', 'announcement']) {
  test(kind + ' checks a lost receipt after reload without sending again', async ({ page }) => {
    const state = await fixture(page, kind);
    const form = await start(page, kind);
    await form.locator('button[type=submit]').click();
    await expect.poll(() => state.writes.length).toBe(1);
    await expect(form).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => Object.keys(sessionStorage).filter(k => k.startsWith('nt-content-edit:')).length
        )
      )
      .toBe(1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    if (kind === 'faq') await page.locator('[data-tab="faqs"]').click();
    await expect
      .poll(() =>
        page.evaluate(
          () => Object.keys(sessionStorage).filter(k => k.startsWith('nt-content-edit:')).length
        )
      )
      .toBe(0);
    expect(state.writes).toHaveLength(1);
    expect(state.rows).toHaveLength(1);
    const queue = page.locator(kind === 'faq' ? '#faqsList' : '#announcementsList');
    await expect(queue).toContainText(
      kind === 'faq' ? 'Fixture question?' : 'Synthetic draft notice.'
    );
  });
  test(
    kind + ' retries the same request; a stale update keeps the edited draft',
    async ({ page }) => {
      const state = await fixture(page, kind);
      const form = await start(page, kind);
      await form.locator('button[type=submit]').click();
      await expect.poll(() => state.writes.length).toBe(1);
      await expect(form.locator('button[type=submit]')).toBeEnabled();
      await form.locator('button[type=submit]').click();
      await expect(form).toBeHidden();
      expect(state.writes).toHaveLength(2);
      expect(state.writes[0].body.requestId).toBe(state.writes[1].body.requestId);
      expect(state.rows).toHaveLength(1);
      state.setStale();
      await page
        .locator(kind === 'faq' ? '#faqsList' : '#announcementsList')
        .getByRole('button', { name: 'Edit', exact: true })
        .click();
      const edited = page.locator(kind === 'faq' ? '#faqAnswer' : '#announcementMessage');
      await edited.fill('My pending edit');
      await form.locator('button[type=submit]').click();
      await expect.poll(() => state.writes.length).toBe(3);
      expect(state.writes.at(-1).body.expectedRevision).toBe('fixture-rev');
      await expect(edited).toHaveValue('My pending edit');
      await expect(form).toBeVisible();
    }
  );
}
