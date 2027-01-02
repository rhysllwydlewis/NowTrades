import { test, expect } from '@playwright/test';

const origin = 'https://community-queue-fixture.test';
const scripts = ['/assets/js/community/core.js', '/assets/js/community/admin.js'];

function paginate(rows, url) {
  const limit = Number(url.searchParams.get('limit'));
  const requested = Number(url.searchParams.get('page'));
  expect(limit).toBe(20);
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(requested, totalPages);
  return {
    rows: rows.slice((page - 1) * limit, page * limit),
    pagination: { page, limit, total, totalPages },
  };
}

async function fixture(page) {
  let reports = Array.from({ length: 27 }, (_, index) => ({
    id: `report-${index + 1}`,
    priority: 'normal',
    status: index < 21 ? 'open' : index < 25 ? 'in_review' : 'escalated',
    reasonLabel: `Synthetic report ${index + 1}`,
    snapshot: { body: 'Inert discussion fixture.' },
    createdAt: '2026-12-01T00:00:00Z',
  }));
  const held = Array.from({ length: 45 }, (_, index) => ({
    id: `held-${index + 1}`,
    kind: index < 23 ? 'discussion' : 'reply',
    title: `Synthetic held ${index + 1}`,
    excerpt: 'Inert held fixture.',
    author: { displayName: 'Fixture author' },
    riskScore: 0,
    riskSignals: [],
    state: 'quarantined',
    createdAt: '2026-12-01T00:00:00Z',
  }));
  const requests = [];
  const evidenceReads = [];
  const writes = [];
  const pendingEvidence = new Map();
  let delayEvidence = false;
  let evidenceFailure = false;
  let delayOpen = false;
  let openFulfilled = false;
  let failEscalated = true;
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== 'GET') writes.push(url.pathname);
    if (url.pathname === '/admin-community')
      return route.fulfill({ path: 'public/admin-community.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    ) {
      return route.fulfill({ path: `public${url.pathname}` });
    }
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({ json: { user: { id: 'synthetic-moderator', role: 'admin' } } });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'synthetic-csrf' } });
    if (url.pathname === '/api/v1/admin/community/reports') {
      const status = url.searchParams.get('status');
      requests.push({ tab: 'reports', status, page: url.searchParams.get('page') });
      if (status === 'escalated' && failEscalated) {
        failEscalated = false;
        return route.fulfill({ status: 500, json: { error: 'Synthetic outage' } });
      }
      const filtered =
        status === 'pending' ? reports : reports.filter(row => row.status === status);
      const result = paginate(filtered, url);
      if (status === 'open' && delayOpen) {
        await new Promise(resolve => setTimeout(resolve, 250));
        openFulfilled = true;
      }
      return route.fulfill({
        json: { status, reports: result.rows, pagination: result.pagination },
      });
    }
    if (url.pathname === '/api/v1/admin/community/reports/report-21' && req.method() === 'PATCH') {
      // No external action: this request changes only the inert browser fixture.
      expect(req.postDataJSON()).toEqual({ status: 'dismissed', expectedUpdatedAt: null });
      reports = reports.filter(row => row.id !== 'report-21');
      return route.fulfill({
        json: { report: { id: 'report-21', status: 'dismissed' }, changed: true },
      });
    }
    if (url.pathname.endsWith('/evidence')) {
      expect(req.method()).toBe('GET');
      const [, kind, id] = url.pathname.match(/\/content\/(discussion|reply)\/(held-\d+)\/evidence$/);
      evidenceReads.push(id);
      expect(url.searchParams.get('revision')).toBe('');
      if (delayEvidence && id === 'held-24') {
        await new Promise(resolve => pendingEvidence.set(id, resolve));
      }
      if (evidenceFailure) {
        evidenceFailure = false;
        return route.fulfill({ status: 503, json: { error: 'Synthetic held-text outage' } });
      }
      return route.fulfill({ json: { id, kind, state: 'quarantined', updatedAt: null,
        title: kind === 'discussion' ? `Full ${id} <literal title>` : null,
        text: 'Fixture body. '.repeat(25) + `Decision sentence for ${id} <literal text>`,
        parent: kind === 'reply' ? { title: `Synthetic parent of ${id}`, text: 'Fixture context. '.repeat(25) + `Decision parent for ${id}` } : null,
      } });
    }
    if (url.pathname === '/api/v1/admin/community/content') {
      const type = url.searchParams.get('type');
      const state = url.searchParams.get('state');
      expect(state).toBe('quarantined');
      requests.push({ tab: 'content', type, page: url.searchParams.get('page') });
      const result = paginate(type === 'all' ? held : held.filter(row => row.kind === type), url);
      return route.fulfill({
        json: { type, state, items: result.rows, pagination: result.pagination },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  return {
    requests,
    evidenceReads,
    writes,
    delayEvidence: () => { delayEvidence = true; },
    pendingEvidence,
    failEvidence: () => { evidenceFailure = true; },
    delayOpen: () => {
      delayOpen = true;
    },
    openFulfilled: () => openFulfilled,
  };
}

test('mobile discussion queue reaches older reports, resets filters, recovers from shrink and errors', async ({
  page,
}) => {
  const data = await fixture(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`${origin}/admin-community#reports`);
  const summary = page.locator('[data-queue-summary]');
  await expect(summary).toHaveText('Showing 1–20 of 27 reports');
  const pager = page.getByRole('navigation', { name: 'reports pagination' });
  const next = pager.getByRole('button', { name: 'Next →' });
  const prev = pager.getByRole('button', { name: '← Previous' });
  await expect(prev).toBeDisabled();
  expect(
    await next.evaluate(button => button.getBoundingClientRect().height)
  ).toBeGreaterThanOrEqual(44);
  expect(await pager.evaluate(nav => nav.scrollWidth <= nav.clientWidth + 1)).toBe(true);
  await next.click();
  await expect(summary).toHaveText('Showing 21–27 of 27 reports');
  await expect(summary).toBeFocused();
  await expect(page.getByText('Synthetic report 21 · Open', { exact: false })).toBeVisible();
  await expect(next).toBeDisabled();

  const filter = page.getByLabel('Report status');
  await filter.selectOption('open');
  await expect(summary).toHaveText('Showing 1–20 of 21 reports');
  await next.click();
  await expect(summary).toHaveText('Showing 21–21 of 21 reports');
  // A mocked successful decision removes the last item, and the server clamps page 2.
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(summary).toHaveText('Showing all 20 reports');
  await expect(page.getByText('Synthetic report 20 · Open', { exact: false })).toBeVisible();

  await filter.selectOption('escalated');
  await expect(page.getByText('We could not load this queue.')).toBeVisible();
  await expect(summary).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(summary).toHaveText('Showing all 2 reports');
  await expect(summary).toBeFocused();
  data.delayOpen();
  await filter.selectOption('open');
  await filter.selectOption('in_review');
  await expect(summary).toHaveText('Showing all 4 reports');
  await expect.poll(data.openFulfilled).toBe(true);
  await expect(summary).toHaveText('Showing all 4 reports');
  await expect(page.getByText('Synthetic report 22 · In review', { exact: false })).toBeVisible();
  expect(data.requests).toContainEqual({ tab: 'reports', status: 'pending', page: '2' });
});

test('desktop held-content queue reaches later discussions and replies with true filtered ranges', async ({
  page,
}) => {
  const data = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/admin-community#content`);
  const summary = page.locator('[data-queue-summary]');
  const next = page.getByRole('button', { name: 'Next →' });
  const prev = page.getByRole('button', { name: '← Previous' });
  await expect(summary).toHaveText('Showing 1–20 of 45 held items');
  await next.click();
  await expect(summary).toHaveText('Showing 21–40 of 45 held items');
  await expect(page.getByRole('heading', { name: 'Synthetic held 21', exact: true })).toBeVisible();
  await next.click();
  await expect(summary).toHaveText('Showing 41–45 of 45 held items');
  await expect(next).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Synthetic held 45', exact: true })).toBeVisible();
  const filter = page.getByLabel('Content type');
  await filter.selectOption('reply');
  await expect(summary).toHaveText('Showing 1–20 of 22 held items');
  await expect(prev).toBeDisabled();
  await next.click();
  await expect(summary).toHaveText('Showing 21–22 of 22 held items');
  await expect(page.getByRole('heading', { name: 'Synthetic held 45', exact: true })).toBeVisible();
  await filter.selectOption('discussion');
  await expect(summary).toHaveText('Showing 1–20 of 23 held items');
  await next.click();
  await expect(summary).toHaveText('Showing 21–23 of 23 held items');
  expect(data.requests).toContainEqual({ tab: 'content', type: 'all', page: '3' });
  expect(data.requests).toContainEqual({ tab: 'content', type: 'reply', page: '2' });
});


test('one selected held text shows the full reply and parent, ignores late selection and reports unavailable evidence', async ({ page }) => {
  const data = await fixture(page);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(`${origin}/admin-community#content`);
  await expect(page.locator('[data-queue-summary]')).toContainText('held items');
  expect(data.evidenceReads).toEqual([]);
  await page.getByLabel('Content type').selectOption('reply');
  const first = page.locator('li.efc-discussion').filter({ has: page.getByRole('heading', { name: 'Synthetic held 24', exact: true }) });
  const second = page.locator('li.efc-discussion').filter({ has: page.getByRole('heading', { name: 'Synthetic held 25', exact: true }) });
  const firstButton = first.getByRole('button', { name: 'View full text' });
  const secondButton = second.getByRole('button', { name: 'View full text' });
  data.delayEvidence();
  await firstButton.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => data.pendingEvidence.has('held-24')).toBe(true);
  await secondButton.click();
  const detail = second.locator('[data-held-detail]');
  await expect(detail).toContainText('Decision sentence for held-25 <literal text>');
  await expect(detail).toContainText('Decision parent for held-25');
  await expect(detail.locator('literal')).toHaveCount(0);
  await expect(second.getByRole('button', { name: 'Hide full text' })).toHaveAttribute('aria-expanded', 'true');
  expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  data.pendingEvidence.get('held-24')();
  await expect(first.locator('[data-held-detail]')).toBeHidden();
  await expect(first.locator('[data-held-detail]')).toHaveText('');
  await expect(page.locator('[data-held-detail]:visible')).toHaveCount(1);
  await second.getByRole('button', { name: 'Hide full text' }).click();
  data.failEvidence();
  await secondButton.click();
  await expect(detail).toContainText('Complete selected text unavailable');
  await expect(detail).not.toContainText('Decision sentence');
  await second.getByRole('button', { name: 'Hide full text' }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel('Content type').selectOption('discussion');
  const discussion = page.locator('li.efc-discussion').filter({ has: page.getByRole('heading', { name: 'Synthetic held 1', exact: true }) });
  await discussion.getByRole('button', { name: 'View full text' }).click();
  await expect(discussion.locator('[data-held-detail]')).toContainText('Decision sentence for held-1');
  await expect(discussion.locator('[data-held-detail]').getByRole('heading')).toHaveText('Full discussion: Full held-1 <literal title>');
  await expect(discussion.locator('[data-held-detail] literal')).toHaveCount(0);
  await expect(discussion.locator('[data-held-detail]')).not.toContainText('Parent discussion');
  expect(data.evidenceReads).toEqual(['held-24', 'held-25', 'held-25', 'held-1']);
  expect(data.writes).toEqual([]);
});
