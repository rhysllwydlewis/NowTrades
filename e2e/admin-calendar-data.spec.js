import { test, expect } from '@playwright/test';

const origin = 'https://calendar-data-fixture.test';
const api = '/api/v1/public-calendar';
const scripts = ['/assets/js/admin-shared.js', '/assets/js/pages/admin-public-calendar-init.js'];

function row(overrides = {}) {
  return {
    id: 'fixture-event',
    title: 'Fixture event',
    status: 'published',
    eventType: 'Other',
    startDate: '2027-07-12T09:30:00.000Z',
    endDate: '2027-07-12T11:15:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

async function openCalendar(page, initial = null, onWrite = null) {
  let stored = initial;
  const writes = [];
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-public-calendar') {
      return route.fulfill({ path: 'public/admin-public-calendar.html', contentType: 'text/html' });
    }
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    ) {
      return route.fulfill({ path: `public${url.pathname}` });
    }
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname === '/api/admin/settings/features')
      return route.fulfill({ json: { requirePublicCalendarApproval: false } });
    if (url.pathname === api + '/publisher-requests')
      return route.fulfill({ json: { requests: [], total: 0 } });
    if (url.pathname === api + '/events' && request.method() === 'GET') {
      const filter = url.searchParams.get('status');
      const events = stored && (filter === 'all' || filter === stored.status) ? [stored] : [];
      return route.fulfill({ json: { ok: true, events, total: events.length } });
    }
    if (url.pathname.startsWith(api + '/events') && ['POST', 'PUT'].includes(request.method())) {
      const body = request.postDataJSON();
      writes.push(body);
      if (onWrite) return onWrite(route, body);
      stored = row({
        ...body,
        startDate:
          body.startDate === '2027-07-12T10:30' ? '2027-07-12T09:30:00.000Z' : body.startDate,
        endDate: body.endDate === '2027-07-12T12:15' ? '2027-07-12T11:15:00.000Z' : body.endDate,
        updatedAt: '2027-01-01T00:00:01.000Z',
      });
      return route.fulfill({ json: { ok: true, event: stored } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-public-calendar');
  return writes;
}

for (const timezoneId of ['America/Los_Angeles', 'Asia/Tokyo']) {
  test.describe(`calendar entry from ${timezoneId}`, () => {
    test.use({ timezoneId });
    test('new wall time is UK local and reopening shows the same local time', async ({ page }) => {
      const writes = await openCalendar(page);
      await page.locator('#adminCalendarCreateBtn').click();
      await page.locator('#eventFormTitle').fill('UK-time fixture');
      await page.locator('#eventFormStart').fill('2027-07-12T10:30');
      await page.locator('#eventFormEnd').fill('2027-07-12T12:15');
      await expect(page.getByLabel('Start (UK time) *', { exact: true })).toBeVisible();
      await page.locator('#adminCalendarEventSave').click();
      await expect(page.locator('#adminCalendarEventModal')).toBeHidden();
      expect(writes[0]).toMatchObject({
        startDate: '2027-07-12T10:30',
        endDate: '2027-07-12T12:15',
      });
      await page.locator('[data-event-action="edit"]').click();
      await expect(page.locator('#eventFormStart')).toHaveValue('2027-07-12T10:30');
      await expect(page.locator('#eventFormEnd')).toHaveValue('2027-07-12T12:15');
      await page.locator('#adminCalendarEventSave').click();
      await expect(page.locator('#adminCalendarEventModal')).toBeHidden();
      expect(writes[1]).toMatchObject({
        startDate: '2027-07-12T09:30:00.000Z',
        endDate: '2027-07-12T11:15:00.000Z',
      });
    });
  });
}

test('a new skipped/repeated UK hour is refused while an existing explicit fold is preserved', async ({
  page,
}) => {
  const writes = await openCalendar(
    page,
    row({
      startDate: '2027-10-31T00:30:00.000Z',
      endDate: '2027-10-31T02:00:00.000Z',
    })
  );
  await page.locator('[data-event-action="edit"]').click();
  await expect(page.locator('#eventFormStart')).toHaveValue('2027-10-31T01:30');
  await page.locator('#eventFormTitle').fill('Retain exact prior instant');
  await page.locator('#adminCalendarEventSave').click();
  await expect(page.locator('#adminCalendarEventModal')).toBeHidden();
  expect(writes[0].startDate).toBe('2027-10-31T00:30:00.000Z');
  await page.locator('#adminCalendarCreateBtn').click();
  await page.locator('#eventFormTitle').fill('Ambiguous time fixture');
  for (const value of ['2027-03-28T01:30', '2027-10-31T01:30']) {
    await page.locator('#eventFormStart').fill(value);
    await page.locator('#adminCalendarEventSave').click();
    await expect(page.locator('#adminCalendarEventFormError')).toContainText('clock-change hour');
    await expect(page.locator('#adminCalendarEventModal')).toBeVisible();
  }
  expect(writes).toHaveLength(1);
});

test('unchanged editor closes directly; Escape and backdrop protect a dirty draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await openCalendar(page);
  const create = page.locator('#adminCalendarCreateBtn');
  const modal = page.locator('#adminCalendarEventModal');
  await create.click();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(create).toBeFocused();
  await create.click();
  await page.locator('#eventFormTitle').fill('Unfinished title');
  await page.locator('#eventFormStart').fill('2027-07-12T10:30');
  await page.locator('#eventFormDescription').fill('Retain my notes');
  await page.keyboard.press('Escape');
  const prompt = page.getByRole('dialog', { name: 'Discard unsaved event?' });
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: 'Keep editing' }).click();
  await expect(modal).toBeVisible();
  await expect(page.locator('#eventFormTitle')).toHaveValue('Unfinished title');
  await expect(page.locator('#eventFormStart')).toHaveValue('2027-07-12T10:30');
  await expect(page.locator('#eventFormDescription')).toHaveValue('Retain my notes');
  await modal.evaluate(el => el.click());
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(create).toBeFocused();
  expect(writes).toHaveLength(0);
});

test('a pending failed save cannot close or discard the current event draft', async ({ page }) => {
  let signal;
  const started = new Promise(resolve => {
    signal = resolve;
  });
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const writes = await openCalendar(page, null, async route => {
    signal();
    await gate;
    await route.fulfill({ status: 503, json: { error: 'Fixture save unavailable' } });
  });
  await page.locator('#adminCalendarCreateBtn').click();
  await page.locator('#eventFormTitle').fill('Pending local draft');
  await page.locator('#eventFormStart').fill('2027-07-12T10:30');
  await page.locator('#adminCalendarEventSave').click();
  await started;
  try {
    await page.keyboard.press('Escape');
    await expect(page.locator('#adminCalendarEventModal')).toBeVisible();
    await expect(page.locator('#eventFormTitle')).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.locator('#adminCalendarEventFormError')).toContainText(
    'Fixture save unavailable'
  );
  await expect(page.locator('#eventFormTitle')).toBeEnabled();
  await expect(page.locator('#eventFormTitle')).toHaveValue('Pending local draft');
  expect(writes).toHaveLength(1);
});

test('venue edits, address clearing and free ticket pricing survive reopening', async ({
  page,
}) => {
  const writes = await openCalendar(
    page,
    row({
      venueName: 'Fixture hall',
      addressLine1: '1 Fixture Road',
      addressLine2: 'Unit B',
      townCity: 'Cardiff',
      location: 'Old free-text location',
      priceType: 'paid',
      ticketPrice: 38,
    })
  );
  const edit = page.locator('[data-event-action="edit"]');
  const save = page.locator('#adminCalendarEventSave');
  await edit.click();
  await expect(page.locator('#eventFormAddress1')).toHaveValue('1 Fixture Road');
  await expect(page.locator('#eventFormAddress2')).toHaveValue('Unit B');
  await expect(page.locator('#eventFormLocation')).toBeDisabled();
  await expect(page.locator('#eventFormTicketPrice')).toHaveValue('38');
  await page.locator('#eventFormTown').fill('Swansea');
  await page.locator('#eventFormAddress1').fill('2 Fixture Road');
  await page.locator('#eventFormPriceType').selectOption('free');
  await expect(page.locator('#eventFormTicketPrice')).toBeDisabled();
  await expect(page.locator('#eventFormTicketPrice')).toHaveValue('');
  await save.click();
  await expect(page.locator('#adminCalendarEventModal')).toBeHidden();
  expect(writes[0]).toMatchObject({
    townCity: 'Swansea',
    addressLine1: '2 Fixture Road',
    priceType: 'free',
    ticketPrice: null,
  });
  await edit.click();
  await expect(page.locator('#eventFormTown')).toHaveValue('Swansea');
  await expect(page.locator('#eventFormTicketPrice')).toHaveValue('');
  await page.locator('#eventFormPriceType').selectOption('paid');
  await page.locator('#eventFormTicketPrice').fill('0');
  for (const id of ['Venue', 'Address1', 'Address2', 'Town', 'County', 'Postcode']) {
    await page.locator('#eventForm' + id).fill('');
  }
  await expect(page.locator('#eventFormLocation')).toBeEnabled();
  await page.locator('#eventFormLocation').fill('Fixture legacy venue');
  await save.click();
  await expect(page.locator('#adminCalendarEventModal')).toBeHidden();
  expect(writes[1]).toMatchObject({
    location: 'Fixture legacy venue',
    venueName: '',
    townCity: '',
    ticketPrice: '0',
  });
  await edit.click();
  await expect(page.locator('#eventFormLocation')).toHaveValue('Fixture legacy venue');
  await expect(page.locator('#eventFormTicketPrice')).toHaveValue('0');
});

test('public detail uses structured location and hides obsolete free or unknown ticket prices', async ({
  page,
}) => {
  const fixtures = [
    row({
      id: 'free',
      location: 'Stale Cardiff',
      townCity: 'Swansea',
      venueName: 'Fixture Hall',
      priceType: 'free',
      ticketPrice: 38,
    }),
    row({ id: 'unknown', priceType: 'unknown', ticketPrice: 38 }),
    row({ id: 'cancelled', status: 'cancelled' }),
    row({ id: 'zero', priceType: 'paid', ticketPrice: 0 }),
    row({ id: 'decimal', priceType: 'donation', ticketPrice: 12.34 }),
  ];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/event/'))
      return route.fulfill({ path: 'public/event-detail.html', contentType: 'text/html' });
    if (url.pathname === '/assets/js/pages/event-detail-init.js')
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: null } });
    if (url.pathname.startsWith(api + '/events/'))
      return route.fulfill({
        json: { ok: true, event: fixtures.find(e => e.id === url.pathname.split('/').pop()) },
      });
    return route.fulfill({ json: {} });
  });
  for (const fixture of fixtures) {
    await page.goto(origin + '/event/' + fixture.id);
    await expect(page.locator('#event-panel')).toContainText('When:');
    const side = page.locator('.event-side');
    if (fixture.id === 'free') {
      await expect(page.locator('#event-panel')).toContainText('Fixture Hall, Swansea');
      await expect(page.locator('#event-panel')).not.toContainText('Stale Cardiff');
    }
    if (fixture.id === 'cancelled') {
      await expect(page.getByRole('link', { name: 'Download calendar file (.ics)' })).toBeVisible();
      await expect(page.locator('#event-panel')).toContainText('one-off calendar file');
      await expect(page.getByRole('button', { name: 'Add to calendar' })).toHaveCount(0);
    } else if (['free', 'unknown'].includes(fixture.id))
      await expect(side).not.toContainText('£38');
    else await expect(side).toContainText(fixture.id === 'zero' ? '£0.00' : '£12.34');
  }
});

test('the calendar staff rejection reason dialog sends only a confirmed optional reason', async ({
  page,
}) => {
  const requests = [
    { id: 'blank-request', supplierName: 'Fixture one', status: 'pending' },
    { id: 'noted-request', supplierName: 'Fixture two', status: 'pending' },
  ];
  const writes = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/public-calendar')
      return route.fulfill({ path: 'public/public-calendar.html', contentType: 'text/html' });
    if (url.pathname === '/assets/js/pages/public-calendar-init.js')
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname.endsWith('.css')) return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname.endsWith('/auth/me'))
      return route.fulfill({ json: { user: { id: 'fixture-admin', role: 'admin' } } });
    if (url.pathname.endsWith('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (url.pathname === api + '/publisher-requests') return route.fulfill({ json: { requests } });
    if (url.pathname.startsWith(api + '/publisher-requests/') && request.method() === 'POST') {
      const id = url.pathname.split('/').at(-2);
      writes.push({ id, body: request.postDataJSON() });
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { events: [], total: 0 } });
  });
  await page.goto(origin + '/public-calendar');
  const blank = page.locator(
    '[data-request-id="blank-request"][data-admin-request-action="reject"]'
  );
  const noted = page.locator(
    '[data-request-id="noted-request"][data-admin-request-action="reject"]'
  );
  const dialog = page.getByRole('dialog', { name: 'Reject publishing request' });
  const reason = dialog.getByLabel('Optional rejection reason for the supplier');
  await blank.click();
  await expect(dialog).toBeVisible();
  await expect(reason).toBeFocused();
  await reason.fill('Unsaved local draft');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(blank).toBeFocused();
  await blank.click();
  await expect(reason).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(blank).toBeFocused();
  expect(writes).toHaveLength(0);
  await blank.click();
  await dialog.getByRole('button', { name: 'Reject request' }).click();
  await expect.poll(() => writes.length).toBe(1);
  await expect(blank).toBeEnabled();
  await noted.click();
  await reason.fill('Fixture reason');
  await dialog.getByRole('button', { name: 'Reject request' }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes).toEqual([
    { id: 'blank-request', body: { reason: '' } },
    { id: 'noted-request', body: { reason: 'Fixture reason' } },
  ]);
});
