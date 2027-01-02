import { test, expect } from '@playwright/test';

const origin = 'https://admin-enquiry-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-external-contacts-init.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-tickets-init.js',
];

async function setup(page, respond) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-tickets')
      return route.fulfill({ path: 'public/admin-tickets.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (
      url.pathname.startsWith('/api/admin/contact-enquiries') ||
      url.pathname.startsWith('/api/admin/external-contacts')
    )
      return respond(route, url.pathname);
    return route.fulfill({ json: { items: [] } });
  });
}

function externalReceipt(rows, request) {
  const query = new URL(request.url()).searchParams;
  const source = query.get('source') || '';
  const status = query.get('status') || '';
  const search = (query.get('search') || '').toLowerCase();
  const filtered = rows.filter(
    row =>
      (!source || row.source === source) &&
      (!status || row.status === status) &&
      (!search ||
        [row.name, row.email, row.subject, row.message].some(value =>
          (value || '').toLowerCase().includes(search)
        ))
  );
  const skip = Number(query.get('skip') || 0);
  const limit = Math.min(100, Number(query.get('limit') || 50));
  const count = (field, value) => filtered.filter(row => row[field] === value).length;
  return {
    ok: true,
    items: filtered.slice(skip, skip + limit),
    total: filtered.length,
    summary: {
      total: filtered.length,
      new: count('status', 'new'),
      in_review: count('status', 'in_review'),
      replied: count('status', 'replied'),
      archived: count('status', 'archived'),
      vexi: count('source', 'vexi'),
      chlo: count('source', 'chlo'),
    },
  };
}

test('contact status conflict preserves selection and unsent reply, then retries on current revision', async ({
  page,
}) => {
  let row = {
    id: 'fixture',
    senderName: 'Fixture',
    senderEmail: 'fixture@example.test',
    subject: 'Fixture question',
    message: 'Hello',
    status: 'new',
    responses: [],
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const writes = [];
  await setup(page, async route => {
    if (route.request().method() === 'PUT') {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      if (writes.length === 1) {
        row = { ...row, status: 'in_progress', updatedAt: '2026-01-02T00:00:00Z' };
        return route.fulfill({ status: 409, json: { error: 'Enquiry changed.' } });
      }
      row = { ...row, status: payload.status, updatedAt: '2026-01-03T00:00:00Z' };
      return route.fulfill({ json: { enquiry: row, changed: true } });
    }
    return route.fulfill({ json: { items: [row] } });
  });
  await page.goto(`${origin}/admin-tickets?tab=contacts`);
  await page.getByRole('button', { name: 'Manage', exact: true }).click();
  await page.locator('#contactStatusUpdate').selectOption('resolved');
  await page.locator('#contactReplyMessage').fill('Unsent fixture draft');
  await page.getByRole('button', { name: 'Save Status', exact: true }).click();
  await expect(page.locator('#contactStatusFeedback')).toContainText('Current status: In Progress');
  await expect(page.locator('#contactStatusUpdate')).toHaveValue('resolved');
  await expect(page.locator('#contactReplyMessage')).toHaveValue('Unsent fixture draft');
  await page.getByRole('button', { name: 'Save Status', exact: true }).click();
  await expect(page.locator('#contactStatusFeedback')).toContainText('Status updated.');
  await expect(page.locator('#contactReplyMessage')).toHaveValue('Unsent fixture draft');
  expect(writes).toEqual([
    { status: 'resolved', expectedUpdatedAt: '2026-01-01T00:00:00Z' },
    { status: 'resolved', expectedUpdatedAt: '2026-01-02T00:00:00Z' },
  ]);
});

test('external failure clears stale counts and cannot be transformed into an empty queue by filtering', async ({
  page,
}) => {
  let failed = false;
  await setup(page, route =>
    route.fulfill(
      failed
        ? { status: 503, json: { error: 'Unavailable' } }
        : {
            json: externalReceipt(
              [{ id: 'fixture', name: 'Fixture', status: 'new', source: 'vexi' }],
              route.request()
            ),
          }
    )
  );
  await page.goto(`${origin}/admin-tickets?tab=external`);
  await expect(page.locator('#ecTableBody')).toContainText('Fixture');
  failed = true;
  await page.locator('#ecRefreshBtn').click();
  await expect(page.locator('#ecSummaryGrid')).toContainText('unavailable');
  await expect(page.locator('#ecTableBody')).toContainText('Failed to load');
  await page.locator('#ecSearch').fill('fixture');
  await expect(page.locator('#ecFilterStatus')).toHaveText('Unavailable');
  await expect(page.locator('#ecTableBody')).toContainText('Failed to load');
});

for (const width of [320, 390, 480, 768, 1440]) {
  test(`external enquiries retain status and one keyboard action at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const fixtures = [
      ['one', 'Fixture "One"', 'new', 'New'],
      ['two', 'Fixture Two', 'in_review', 'In review'],
      ['three', 'Fixture Three', 'replied', 'Replied'],
      ['four', 'Fixture Four', 'archived', 'Archived'],
    ].map(([id, name, status, label]) => ({
      id,
      name,
      status,
      label,
      subject: 'Fixture enquiry',
      source: 'vexi',
      email: `${id}@example.test`,
      updatedAt: '2026-01-01T00:00:00Z',
    }));
    const detailReads = [];
    await setup(page, (route, pathname) => {
      const id = pathname.split('/').at(-1);
      const row = fixtures.find(item => item.id === id);
      if (row) {
        detailReads.push(id);
        return route.fulfill({ json: { contact: row } });
      }
      return route.fulfill({ json: externalReceipt(fixtures, route.request()) });
    });
    await page.goto(`${origin}/admin-tickets?tab=external`);
    const table = page.getByRole('table', { name: 'External enquiries list' });
    await expect(table.getByRole('row')).toHaveCount(fixtures.length + 1);
    for (const fixture of fixtures) {
      const row = table.getByRole('row').filter({ hasText: fixture.name });
      const view = row.getByRole('button', {
        name: `View enquiry from ${fixture.name}: Fixture enquiry`,
      });
      await expect(row.getByRole('button')).toHaveCount(1);
      await expect(row).not.toHaveAttribute('tabindex', '0');
      const status =
        width <= 480
          ? row.getByText(`Status: ${fixture.label}`, { exact: true })
          : row.getByRole('cell', { name: fixture.label, exact: true });
      await expect(status).toBeVisible();
      const box = await status.boundingBox();
      // The status is reachable from the identity cell at the initial scroll position.
      if (width <= 480) expect(box.x + Math.min(box.width, 45)).toBeLessThanOrEqual(width);
      await expect(view).toBeVisible();
      const buttonBox = await view.boundingBox();
      expect(buttonBox.height).toBeGreaterThanOrEqual(44);
    }
    const first = table.getByRole('button', { name: /View enquiry from Fixture "One"/ });
    const second = table.getByRole('button', { name: /View enquiry from Fixture Two/ });
    await first.focus();
    await page.keyboard.press('Tab');
    await expect(second).toBeFocused();
    await first.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Enquiry Detail' })).toBeVisible();
    await expect(page.locator('#ecStatusSelect')).toHaveValue('new');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(first).toBeFocused();
    expect(detailReads).toEqual(['one']);
    await table
      .getByRole('row')
      .filter({ hasText: 'Fixture Two' })
      .getByText('Fixture Two', { exact: true })
      .click();
    await expect(page.locator('#ecStatusSelect')).toHaveValue('in_review');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(second).toBeFocused();
    expect(detailReads).toEqual(['one', 'two']);
    await page.locator('#ecStatusFilter').selectOption('replied');
    await expect(table.getByRole('row')).toHaveCount(2);
    await expect(table.getByRole('button', { name: /Fixture Three/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
  });
}

test('contact reply and status save are separate operations and preserve the other draft', async ({
  page,
}) => {
  const records = ['a', 'b'].map(id => ({
    id,
    senderName: 'Fixture ' + id,
    senderEmail: id + '@example.invalid',
    subject: 'Synthetic ' + id,
    message: 'Synthetic message',
    status: 'new',
    responses: [],
    updatedAt: '2026-01-01T00:00:00Z',
  }));
  const writes = [],
    replies = [];
  let failReply = false;
  let releaseReply;
  const heldReply = new Promise(resolve => {
    releaseReply = resolve;
  });
  await setup(page, async (route, pathname) => {
    const match = pathname.match(/^\/api\/admin\/contact-enquiries\/([ab])(\/reply)?$/);
    if (!match) return route.fulfill({ json: { items: records } });
    const record = records.find(row => row.id === match[1]);
    const payload = route.request().postDataJSON();
    if (route.request().method() === 'PUT') {
      writes.push({ id: record.id, ...payload });
      expect(payload.expectedUpdatedAt).toBe(record.updatedAt);
      Object.assign(record, { status: payload.status, updatedAt: '2026-01-03T00:00:00Z' });
      return route.fulfill({ json: { enquiry: record, changed: true } });
    }
    if (match[2]) {
      replies.push({ id: record.id, ...payload });
      if (failReply) {
        failReply = false;
        await heldReply;
        return route.abort();
      }
      const reply = {
        id: 'fixture-reply-' + record.id,
        message: payload.message,
        userRole: 'admin',
        createdAt: '2026-01-02T00:00:00Z',
      };
      record.responses.push(reply);
      Object.assign(record, {
        status: record.status === 'new' ? 'in_progress' : record.status,
        updatedAt: '2026-01-02T00:00:00Z',
      });
      return route.fulfill({ json: { enquiry: record, reply, emailStatus: 'accepted' } });
    }
    return route.fulfill({ json: { enquiry: record } });
  });
  await page.goto(origin + '/admin-tickets?tab=contacts');
  const manage = id =>
    page
      .getByRole('row')
      .filter({ hasText: 'Synthetic ' + id })
      .getByRole('button', { name: 'Manage' });
  const reply = page.locator('#contactReplyMessage');
  const choice = page.locator('#contactStatusUpdate');
  const feedback = page.locator('#contactStatusFeedback');
  // Saving a decision never sends a typed reply.
  await manage('a').click();
  await choice.selectOption('resolved');
  await reply.fill('Synthetic draft A');
  await page.locator('#saveContactStatusBtn').click();
  await expect(feedback).toHaveText('Status updated.');
  await expect(reply).toHaveValue('Synthetic draft A');
  expect(replies).toEqual([]);
  await page.locator('#sendContactReplyBtn').click();
  await expect(page.locator('#contactManageModal')).toHaveCount(0);
  expect(replies[0]).toMatchObject({ id: 'a', message: 'Synthetic draft A' });
  // Reply to a second enquiry while a status draft is unsaved. A failed attempt
  // must retain both fields and the operation ID, and a confirmed reply must not
  // automatically apply the selected status.
  await manage('b').click();
  await expect(reply).toHaveValue('');
  await expect(choice).toHaveValue('new');
  await choice.selectOption('closed');
  await reply.fill('Synthetic draft B');
  failReply = true;
  await page.locator('#sendContactReplyBtn').click();
  await expect(page.locator('#saveContactStatusBtn')).toBeDisabled();
  await expect(choice).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('#contactManageModal')).toBeVisible();
  releaseReply();
  await expect(feedback).toContainText('Your reply and status drafts are retained');
  await expect(reply).toHaveValue('Synthetic draft B');
  await expect(choice).toHaveValue('closed');
  await page.locator('#sendContactReplyBtn').click();
  await expect(feedback).toContainText('Your unsaved status selection is retained');
  await expect(page.locator('#contactManageModal .ticket-modal__responses')).toContainText(
    'Synthetic draft B'
  );
  await expect(reply).toHaveValue('');
  await expect(choice).toHaveValue('closed');
  expect(writes).toHaveLength(1);
  expect(replies[1].requestId).toBe(replies[2].requestId);
  expect(replies[1]).toMatchObject({ id: 'b', message: 'Synthetic draft B' });
  await page.locator('#saveContactStatusBtn').click();
  await expect(feedback).toHaveText('Status updated.');
  expect(writes[1]).toEqual({
    id: 'b',
    status: 'closed',
    expectedUpdatedAt: '2026-01-02T00:00:00Z',
  });
});

test('external enquiry list queries one current page; filters reach beyond former 5000 cap', async ({
  page,
}) => {
  const fixtures = Array.from({ length: 5201 }, (_, index) => ({
    id: `fixture-${index}`,
    name: `Fixture ${index}`,
    source: index === 5200 ? 'chlo' : 'vexi',
    status: index === 5200 ? 'archived' : 'new',
    subject: index === 5200 ? 'Older target' : 'Ordinary fixture',
    message: index === 5200 ? 'Deep matching message' : '',
  }));
  const queries = [];
  let release;
  let delayed = false;
  const hold = new Promise(resolve => {
    release = resolve;
  });
  let summaryUnavailable = false;
  let malformedPage = false;
  await setup(page, async (route, pathname) => {
    expect(pathname).toBe('/api/admin/external-contacts');
    expect(route.request().method()).toBe('GET');
    const params = new URL(route.request().url()).searchParams;
    const query = Object.fromEntries(params);
    queries.push(query);
    expect([1, 50]).toContain(Number(query.limit));
    if (query.search === 'Ordinary') {
      delayed = true;
      await hold;
    }
    if (summaryUnavailable && query.limit === '1') {
      return route.fulfill({ status: 503, json: { error: 'Synthetic summary unavailable' } });
    }
    const data = externalReceipt(fixtures, route.request());
    if (malformedPage && query.limit === '50') data.total += 1;
    return route.fulfill({ json: data });
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`${origin}/admin-tickets?tab=external`);
  const table = page.getByRole('table', { name: 'External enquiries list' });
  await expect(table.getByRole('row')).toHaveCount(51);
  await expect(page.locator('#ecSummaryGrid')).toContainText('5200');
  await expect(page.getByText('Showing 1–50 of 5201 enquiries')).toBeVisible();
  expect(queries).toEqual([{ limit: '50', skip: '0' }]);
  await page.getByRole('button', { name: 'Next →' }).click();
  await expect(page.getByText('Showing 51–100 of 5201 enquiries')).toBeVisible();
  await expect(table.getByRole('button', { name: /View enquiry from Fixture 50:/ })).toBeVisible();
  expect(queries.at(-1)).toEqual({ limit: '50', skip: '50' });

  // Earlier in-flight search must not overwrite newer result, even during the debounce.
  await page.locator('#ecSearch').fill('Ordinary');
  await expect.poll(() => delayed).toBe(true);
  await page.locator('#ecSearch').fill('Deep matching message');
  await expect(
    table.getByRole('button', { name: /View enquiry from Fixture 5200:/ })
  ).toBeVisible();
  await expect(page.locator('#ecFilterStatus')).toHaveText('1 of 5201');
  await expect(page.locator('#ecSummaryGrid')).toContainText('5200');
  const oldResponse = page.waitForResponse(
    response => new URL(response.url()).searchParams.get('search') === 'Ordinary'
  );
  release();
  await oldResponse;
  await page.evaluate(
    () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(
    table.getByRole('button', { name: /View enquiry from Fixture 5200:/ })
  ).toBeVisible();
  expect(queries.at(-1)).toEqual({ limit: '50', skip: '0', search: 'Deep matching message' });

  await page.locator('#ecSourceFilter').selectOption('chlo');
  await page.locator('#ecStatusFilter').selectOption('archived');
  await expect
    .poll(() => queries.at(-1))
    .toEqual({
      limit: '50',
      skip: '0',
      search: 'Deep matching message',
      source: 'chlo',
      status: 'archived',
    });
  await expect(table.getByRole('row')).toHaveCount(2);

  // A failed independent global receipt must not manufacture zero or conceal the valid filtered page.
  summaryUnavailable = true;
  await page.locator('#ecRefreshBtn').click();
  await expect(page.locator('#ecSummaryGrid')).toContainText('Enquiry totals unavailable');
  await expect(page.locator('#ecFilterStatus')).toHaveText('1 matching enquiry');
  await expect(table.getByRole('row')).toHaveCount(2);

  malformedPage = true;
  await page.locator('#ecRefreshBtn').click();
  await expect(page.locator('#ecTableBody')).toContainText('Failed to load');
  await expect(page.locator('#ecFilterStatus')).toHaveText('Unavailable');
  expect(queries.every(query => ['1', '50'].includes(query.limit))).toBe(true);
  expect(queries.length).toBeLessThan(15);
});
