import { test, expect } from '@playwright/test';
const origin = 'https://calendar-admin-fixture.test';
const api = '/api/v1/public-calendar';
const scripts = ['/assets/js/admin-shared.js', '/assets/js/pages/admin-public-calendar-init.js'];

for (const width of [320, 1440]) {
  test(`calendar actions carry visible revision and retain stale drafts at ${width}px`, async ({
    page,
  }) => {
    let row = null;
    let revision = 0;
    const writes = [];
    const stamp = () => new Date(Date.UTC(2027, 0, 1, 0, 0, ++revision)).toISOString();
    const requested = {
      id: 'request-fixture',
      supplierName: 'Trade fixture',
      status: 'pending',
      updatedAt: stamp(),
      reason: 'Fixture',
      createdAt: stamp(),
    };
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/admin-public-calendar')
        return route.fulfill({
          path: 'public/admin-public-calendar.html',
          contentType: 'text/html',
        });
      if (
        scripts.includes(url.pathname) ||
        (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
      )
        return route.fulfill({ path: `public${url.pathname}` });
      if (url.pathname.endsWith('.js'))
        return route.fulfill({ body: '', contentType: 'application/javascript' });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'fixture' } });
      if (url.pathname === '/api/admin/settings/features')
        return route.fulfill({ json: { requirePublicCalendarApproval: true } });
      if (url.pathname === api + '/publisher-requests') {
        const pending = requested.status === 'pending' ? [requested] : [];
        return route.fulfill({ json: { ok: true, requests: pending, total: pending.length } });
      }
      if (url.pathname === api + '/publisher-requests/request-fixture/approve') {
        const body = req.postDataJSON();
        expect(body.expectedUpdatedAt).toBe(requested.updatedAt);
        requested.status = 'approved';
        return route.fulfill({
          json: { ok: true, request: requested, changed: true, canPublish: true },
        });
      }
      if (url.pathname === api + '/events' && req.method() === 'GET') {
        const status = url.searchParams.get('status');
        const rows = row && (status === 'all' || status === row.status) ? [row] : [];
        return route.fulfill({ json: { ok: true, events: rows, total: rows.length } });
      }
      if (url.pathname === api + '/events' && req.method() === 'POST') {
        const body = req.postDataJSON();
        row = { ...body, id: 'event-fixture', updatedAt: stamp() };
        writes.push('create');
        return route.fulfill({ status: 201, json: { ok: true, event: row } });
      }
      if (url.pathname === api + '/events/event-fixture') {
        if (req.method() === 'GET') return route.fulfill({ json: { ok: true, event: row } });
        const body = req.postDataJSON();
        if (body.expectedUpdatedAt !== row.updatedAt)
          return route.fulfill({
            status: 409,
            json: { error: 'Calendar event changed. Refresh before editing.' },
          });
        if (req.method() === 'DELETE') {
          row = null;
          writes.push('delete');
          return route.fulfill({ json: { ok: true, message: 'Event deleted' } });
        }
        row = { ...row, ...body, updatedAt: stamp() };
        writes.push(body.title ? 'edit' : body.status);
        return route.fulfill({ json: { ok: true, event: row } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(origin + '/admin-public-calendar');
    await page.locator('#adminCalendarCreateBtn').click();
    await page.locator('#eventFormTitle').fill('Fixture open day');
    await page.locator('#eventFormStart').fill('2027-05-01T10:00');
    await page.locator('#eventFormStatus').selectOption('pending_review');
    await page.locator('#adminCalendarEventSave').click();
    await expect(page.locator('#adminCalendarEventModal')).toBeHidden();
    const edit = page.locator('[data-event-action="edit"]');
    await edit.click();
    await page.locator('#eventFormTitle').fill('My preserved draft');
    row = { ...row, title: 'Other editor changed title', updatedAt: stamp() };
    await page.locator('#adminCalendarEventSave').click();
    await expect(page.locator('#adminCalendarEventFormError')).toContainText('Your draft is kept');
    await expect(page.locator('#eventFormTitle')).toHaveValue('My preserved draft');
    expect(writes).toEqual(['create']);
    await page.locator('#adminCalendarReviewLatest').click();
    await expect(page.locator('#adminCalendarLatestSummary')).toContainText(
      'Other editor changed title'
    );
    await page.locator('#adminCalendarKeepDraft').click();
    await expect(page.locator('#eventFormTitle')).toHaveValue('My preserved draft');
    await page.locator('#adminCalendarEventSave').click();
    await expect(page.locator('#adminCalendarEventModal')).toBeHidden();
    await page.locator('[data-status="published"]').click();
    await page.locator('[data-status="draft"]').click();
    await page.locator('[data-status="published"]').click();
    await page.locator('[data-status="cancelled"]').click();
    await page.locator('.admin-modal-dialog textarea').fill('Synthetic cancellation');
    await page.locator('.admin-modal-confirm').click();
    await expect(page.locator('[data-status="cancelled"]')).toHaveCount(0);
    await page.locator('[data-event-action="delete"]').click();
    await page.getByRole('button', { name: 'Delete event', exact: true }).click();
    await expect(edit).toHaveCount(0);
    await page.locator('[data-request-action="approve"]').click();
    await expect(page.locator('[data-request-action="approve"]')).toHaveCount(0);
    expect(writes).toEqual([
      'create',
      'edit',
      'published',
      'draft',
      'published',
      'cancelled',
      'delete',
    ]);
  });
}

test('trade permission control displays confirmed state and preserves truthful failure receipts', async ({
  page,
}) => {
  const id = 'trade-fixture';
  const base = '/api/admin/suppliers/' + id;
  let stored = {
    override: null,
    defaultCanPublish: false,
    canPublish: false,
    updatedAt: '2027-01-01T00:00:00.000Z',
  };
  let count = 0;
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-supplier-detail')
      return route.fulfill({ path: 'public/admin-supplier-detail.html', contentType: 'text/html' });
    if (
      ['/assets/js/admin-shared.js', '/assets/js/pages/admin-supplier-detail-init.js'].includes(
        url.pathname
      ) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname === base)
      return route.fulfill({
        json: {
          supplier: { id, name: 'Trade fixture', category: 'Building', calendarPublishing: stored },
        },
      });
    if (url.pathname === base + '/calendar-override') {
      count++;
      const body = req.postDataJSON();
      expect(body.expectedOverride).toBe(stored.override);
      expect(body.expectedUpdatedAt).toBe(stored.updatedAt);
      if (count === 1) return route.fulfill({ json: { ok: true } });
      stored = {
        override: body.override,
        canPublish: body.override === true,
        defaultCanPublish: false,
        updatedAt: new Date(Date.UTC(2027, 0, 1, 0, 0, count)).toISOString(),
      };
      return route.fulfill({
        json: {
          ok: true,
          changed: true,
          supplierId: id,
          publicCalendarPublisherOverride: stored.override,
          canPublish: stored.canPublish,
          defaultCanPublish: stored.defaultCanPublish,
          updatedAt: stored.updatedAt,
        },
      });
    }
    return route.fulfill({ json: { items: [], packages: [], photos: [], reviews: [] } });
  });
  await page.goto(origin + '/admin-supplier-detail?id=' + id);
  const permission = page.locator('#calendarOverrideInfo');
  await expect(permission).toContainText('Read-only');
  await page.locator('#calOverrideTrue').click();
  await expect(page.locator('.admin-toast-error').last()).toContainText(
    'Calendar override could not be confirmed'
  );
  await expect(permission).toContainText('Read-only');
  await page.locator('#calOverrideTrue').click();
  await expect(permission).toContainText('Can publish');
  await page.locator('#calOverrideFalse').click();
  await expect(permission).toContainText('Forced OFF');
  await page.locator('#calOverrideNull').click();
  await expect(permission).toContainText('Auto (from category)');
  expect(count).toBe(4);
});

test('trade overview prioritises status and management actions while preserving long record details', async ({
  page,
}) => {
  const id = 'trade-compact-fixture';
  const name = 'Fixture-' + 'LongTradeName'.repeat(10);
  const email = 'fixture@example.test';
  const description = 'Long secondary description '.repeat(16);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-supplier-detail')
      return route.fulfill({ path: 'public/admin-supplier-detail.html', contentType: 'text/html' });
    if (
      ['/assets/js/admin-shared.js', '/assets/js/pages/admin-supplier-detail-init.js'].includes(
        url.pathname
      ) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname === '/api/admin/suppliers/' + id)
      return route.fulfill({
        json: {
          supplier: {
            id,
            name,
            email,
            description,
            description_short: description,
            location: 'Cardiff',
            category: 'Building',
            website: 'https://example.test/' + 'long'.repeat(20),
            verificationStatus: 'approved',
            approved: true,
            verified: true,
            calendarPublishing: {
              override: null,
              defaultCanPublish: false,
              canPublish: false,
              updatedAt: null,
            },
          },
        },
      });
    return route.fulfill({ json: { items: [], packages: [], photos: [], reviews: [] } });
  });
  await page.goto(origin + '/admin-supplier-detail?id=' + id);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await expect(page.locator('#supplierStatus')).toContainText('Listing approved');
  await expect(page.locator('#supplierStatus')).toContainText('Verification: Approved');
  await expect(page.locator('#supplierStatus')).not.toContainText('Listing Active');
  await expect(page.locator('#editSupplierBtn')).toBeVisible();
  await expect(page.locator('#approveBtn')).toBeDisabled();
  await expect(page.locator('#suspendBtn')).toBeEnabled();
  await expect(page.locator('#proPlanInfo')).toContainText('No active subscription');
  await expect(page.locator('#calendarOverrideInfo')).toContainText('Read-only');
  await expect(page.locator('#businessInfo')).toBeHidden();
  await expect(page.locator('#supplierMeta')).toBeHidden();
  await page.getByText('Record details', { exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#supplierMeta')).toContainText(id);
  await page.getByText('Business and contact information', { exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#businessInfo')).toContainText('Cardiff');
  await expect(page.locator('#contactInfo')).toContainText(email);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const scale of ['100%', '200%']) {
      await page.evaluate(scale => {
        document.documentElement.style.fontSize = scale;
      }, scale);
      const dimensions = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        window.innerWidth,
      ]);
      expect(dimensions[0]).toBeLessThanOrEqual(dimensions[1] + 2);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('#businessInfo')).toBeVisible();
      const edit = await page.locator('#editSupplierBtn').boundingBox();
      expect(edit.height).toBeGreaterThanOrEqual(44);
    }
  }
});
