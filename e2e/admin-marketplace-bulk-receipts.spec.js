import { expect, test } from '@playwright/test';

const fixture = (id, title, category = 'tools', status = 'active') => ({
  id,
  title,
  category,
  status,
  approved: status === 'active',
  price: 10,
  createdAt: '2026-12-01T10:00:00Z',
  description: title,
  images: [],
});

async function setup(page, baseURL, rows) {
  const origin = new URL(baseURL).origin;
  const state = {
    rows,
    writes: [],
    refuse: new Set(),
    falselyAccept: new Set(),
    failReads: false,
    holdWrite: null,
    holdRead: null,
    reads: 0,
  };
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({
        json: { user: { id: 'fixture-staff', role: 'admin', name: 'Staff', verified: true } },
      });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname === '/api/admin/marketplace/listings') {
      state.reads++;
      if (state.holdRead) await state.holdRead;
      return state.failReads
        ? route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } })
        : route.fulfill({ json: { listings: state.rows } });
    }
    const match = url.pathname.match(
      /^\/api\/(?:admin\/)?marketplace\/listings\/([^/]+)(?:\/approve)?$/
    );
    if (match) {
      const id = match[1];
      const method = route.request().method();
      state.writes.push({ id, method, path: url.pathname });
      if (state.holdWrite) await state.holdWrite;
      if (state.refuse.has(id))
        return route.fulfill({ status: 409, json: { error: 'Fixture refused' } });
      const row = state.rows.find(item => item.id === id);
      if (!row) return route.fulfill({ status: 404, json: { error: 'Fixture gone' } });
      if (!state.falselyAccept.has(id)) {
        if (method === 'DELETE') state.rows = state.rows.filter(item => item.id !== id);
        if (method === 'PUT') row.status = 'sold';
        if (method === 'POST') {
          row.status = 'active';
          row.approved = true;
        }
      }
      return route.fulfill({ json: { ok: true, listing: row } });
    }
    return route.fulfill({ json: { items: [], notifications: [], counts: {} } });
  });
  await page.goto('/admin-marketplace');
  await expect(page.locator('.listing-card')).toHaveCount(rows.length);
  return state;
}

const card = (page, title) =>
  page
    .locator('.listing-card')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
async function check(page, title) {
  await card(page, title).locator('input[type="checkbox"]').check();
}
async function bulk(page, action, name) {
  await page.locator(`[data-action="${action}"]`).click();
  await page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
}

test('status, text and category filters discard hidden selections; bulk actions never hit hidden rows', async ({
  page,
  baseURL,
}) => {
  const state = await setup(page, baseURL, [
    fixture('alpha', 'Alpha', 'tools', 'pending'),
    fixture('beta', 'Beta', 'plumbing'),
    fixture('gamma', 'Gamma'),
  ]);
  await check(page, 'Alpha');
  await check(page, 'Beta');
  await page.locator('[data-filter="active"]').click();
  await expect(page.locator('#selectedCount')).toHaveText('1 selected');
  await expect(page.locator('#selectAll')).not.toBeChecked();
  await check(page, 'Gamma');
  await page.locator('#searchInput').fill('Beta');
  await expect(page.locator('#selectAll')).toBeChecked();
  await expect(page.locator('#selectedCount')).toHaveText('1 selected');
  await page.locator('#searchInput').clear();
  await expect(card(page, 'Gamma').locator('input')).not.toBeChecked();
  await page.locator('#categoryFilter').selectOption('tools');
  await expect(page.locator('#bulkActionsBar')).toBeHidden();
  await page.locator('#categoryFilter').selectOption('');
  await expect(card(page, 'Beta').locator('input')).not.toBeChecked();
  await check(page, 'Gamma');
  await bulk(page, 'bulk-delete', 'Delete');
  await expect(page.locator('#bulkReceipt')).toContainText('Deleted: 1');
  expect(state.writes).toEqual([
    { id: 'gamma', method: 'DELETE', path: '/api/admin/marketplace/listings/gamma' },
  ]);
});

test('sold batch counts changed, skipped and failed, and retries only failed eligible visible rows', async ({
  page,
  baseURL,
}) => {
  const state = await setup(page, baseURL, [
    fixture('ok', 'Success'),
    fixture('refusal', 'Refused'),
    fixture('unconfirmed', 'Unconfirmed'),
    fixture('sold', 'Already sold', 'tools', 'sold'),
  ]);
  state.refuse.add('refusal');
  state.falselyAccept.add('unconfirmed');
  await check(page, 'Success');
  await page.locator('#selectAll').check();
  await bulk(page, 'bulk-mark-sold', 'Mark Sold');
  await expect(page.locator('#bulkReceipt')).toContainText(
    'Marked sold: 1 · Skipped: 1 · Failed/unconfirmed: 2'
  );
  await expect(card(page, 'Success').locator('input')).not.toBeChecked();
  await expect(card(page, 'Already sold').locator('input')).not.toBeChecked();
  await expect(card(page, 'Refused').locator('input')).toBeChecked();
  await expect(card(page, 'Unconfirmed').locator('input')).toBeChecked();
  expect(state.writes.map(write => write.id).sort()).toEqual(['ok', 'refusal', 'unconfirmed']);
  state.refuse.clear();
  state.falselyAccept.clear();
  await bulk(page, 'bulk-mark-sold', 'Mark Sold');
  await expect(page.locator('#bulkReceipt')).toContainText(
    'Marked sold: 2 · Skipped: 0 · Failed/unconfirmed: 0'
  );
  expect(
    state.writes
      .slice(3)
      .map(write => write.id)
      .sort()
  ).toEqual(['refusal', 'unconfirmed']);
  await expect(page.locator('#bulkActionsBar')).toBeHidden();
});

test('delete checks actual absence and keeps only failed rows; unavailable refresh cannot show successful deletion', async ({
  page,
  baseURL,
}) => {
  const state = await setup(page, baseURL, [
    fixture('one', 'One'),
    fixture('two', 'Two'),
    fixture('three', 'Three'),
  ]);
  state.refuse.add('two');
  state.falselyAccept.add('three');
  await check(page, 'One');
  await page.locator('#selectAll').check();
  await bulk(page, 'bulk-delete', 'Delete');
  await expect(page.locator('#bulkReceipt')).toContainText(
    'Deleted: 1 · Skipped: 0 · Failed/unconfirmed: 2'
  );
  await expect(card(page, 'One')).toHaveCount(0);
  await expect(card(page, 'Two').locator('input')).toBeChecked();
  await expect(card(page, 'Three').locator('input')).toBeChecked();
  expect(
    state.writes.every(write => write.path.startsWith('/api/admin/marketplace/listings/'))
  ).toBe(true);
  state.refuse.clear();
  state.falselyAccept.clear();
  state.failReads = true;
  await bulk(page, 'bulk-delete', 'Delete');
  await expect(page.locator('#bulkReceipt')).toContainText(
    'Deleted: 0 · Skipped: 0 · Failed/unconfirmed: 2'
  );
  await expect(page.locator('#bulkActionsBar')).toBeHidden();
});

test('cannot start a bulk action while a single row write or its refresh is still pending', async ({
  page,
  baseURL,
}) => {
  const state = await setup(page, baseURL, [fixture('alpha', 'Alpha'), fixture('beta', 'Beta')]);
  let releaseWrite, releaseRead;
  state.holdWrite = new Promise(resolve => {
    releaseWrite = resolve;
  });
  state.holdRead = new Promise(resolve => {
    releaseRead = resolve;
  });
  const row = card(page, 'Alpha');
  await row.getByRole('button', { name: 'Mark Sold', exact: true }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  await check(page, 'Alpha');
  await expect(page.locator('[data-action="bulk-mark-sold"]')).toBeDisabled();
  await expect(
    card(page, 'Beta').getByRole('button', { name: 'Mark Sold', exact: true })
  ).toBeDisabled();
  releaseWrite();
  await expect.poll(() => state.reads).toBe(2);
  await expect(page.locator('#refreshListingsBtn')).toBeDisabled();
  expect(state.writes).toHaveLength(1);
  releaseRead();
  await expect(row.getByRole('button', { name: 'Mark Sold', exact: true })).toHaveCount(0);
  await check(page, 'Beta');
  await expect(page.locator('[data-action="bulk-mark-sold"]')).toBeEnabled();
  await bulk(page, 'bulk-mark-sold', 'Mark Sold');
  await expect(page.locator('#bulkReceipt')).toContainText('Marked sold: 1');
  expect(state.writes.map(write => write.id)).toEqual(['alpha', 'beta']);
});
