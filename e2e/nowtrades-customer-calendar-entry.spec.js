import { test, expect } from '@playwright/test';
import path from 'node:path';

test('personal calendar validates, prevents duplicate submits and checks the saved record', async ({
  page,
}) => {
  const requests = [];
  const records = [];
  let release;
  const pending = new Promise(resolve => {
    release = resolve;
  });
  await page.route('**/customer-calendar-fixture', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<button id="cal-add-entry-btn">Add entry</button><div id="events-calendar"></div><script>window.__EF_DASHBOARD_USER__={id:"calendar-owner",role:"customer"};window.__CSRF_TOKEN__="fixture-token";</script>',
    })
  );
  await page.route('**/api/**', async route => {
    const request = route.request();
    const endpoint = new URL(request.url()).pathname;
    if (endpoint.endsWith('/me/plans')) {
      return route.fulfill({ json: { plans: [] } });
    }
    if (endpoint.endsWith('/events/saved')) {
      return route.fulfill({ json: { events: [] } });
    }
    if (request.method() === 'GET') {
      return route.fulfill({ json: { entries: records } });
    }
    const payload = request.postDataJSON();
    requests.push({
      method: request.method(),
      endpoint,
      account: request.headers()['x-calendar-account'],
      token: request.headers()['x-csrf-token'],
      payload,
    });
    if (requests.length === 1) {
      await pending;
      return route.fulfill({ status: 503, json: { error: 'Save unavailable.' } });
    }
    if (requests.length === 3) {
      return route.fulfill({ json: { ok: true, entry: { ...payload, id: 'wrong-entry' } } });
    }
    const entry = { ...payload, id: 'entry-owner' };
    records.splice(0, records.length, entry);
    return route.fulfill({ json: { ok: true, entry } });
  });
  await page.goto('/customer-calendar-fixture');
  await page.addScriptTag({ path: path.resolve('public/assets/js/calendar-view.js') });
  await page.evaluate(() => window.CalendarView.init('events-calendar'));
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Add Entry' });
  await save.click();
  await expect(dialog.getByRole('alert')).toHaveText('Please enter a title.');
  await expect(dialog.locator('#cal-entry-title')).toBeFocused();
  await dialog.locator('#cal-entry-title').fill('Heating inspection');
  await save.click();
  await expect(dialog.locator('#cal-entry-type')).toBeFocused();
  await dialog.locator('#cal-entry-type').selectOption('meeting');
  await dialog.locator('#cal-entry-date').fill('2027-03-03');
  expect(requests).toHaveLength(0);
  await save.click();
  await expect(dialog.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await dialog.locator('form').evaluate(form => form.requestSubmit());
  await expect.poll(() => requests.length).toBe(1);
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  release();
  await expect(dialog.getByRole('alert')).toHaveText('Save unavailable.');
  await expect(dialog.locator('#cal-entry-title')).toHaveValue('Heating inspection');
  await save.click();
  await expect(dialog).not.toBeVisible();
  const edit = page.getByRole('button', { name: 'Edit Heating inspection', exact: true });
  await edit.click();
  await dialog.locator('#cal-entry-title').fill('Revised inspection');
  const update = dialog.getByRole('button', { name: 'Save Changes' });
  await update.click();
  await expect(dialog.getByRole('alert')).toHaveText('Failed to update entry');
  await expect(edit).toHaveCount(1);
  await update.click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Revised inspection' })).toBeVisible();
  expect(requests.map(row => row.method)).toEqual(['POST', 'POST', 'PUT', 'PUT']);
  expect(requests[3]).toMatchObject({
    endpoint: '/api/me/calendar-entries/entry-owner',
    account: 'calendar-owner',
    token: 'fixture-token',
    payload: { title: 'Revised inspection', time: null, date: '2027-03-03', type: 'meeting' },
  });
});

async function openEditor(page) {
  await page.route('**/calendar-editor-fixture', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<button id="cal-add-entry-btn">Add entry</button><div id="events-calendar"></div>',
    })
  );
  await page.route('**/api/**', route =>
    route.fulfill({ json: { plans: [], events: [], entries: [] } })
  );
  await page.goto('/calendar-editor-fixture');
  await page.evaluate(() => {
    window.__EF_DASHBOARD_USER__ = { id: 'owner', role: 'customer' };
  });
  await page.addScriptTag({ path: path.resolve('public/assets/js/calendar-view.js') });
  await page.evaluate(() => window.CalendarView.init('events-calendar'));
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#cal-entry-title').fill('Annual inspection');
  await dialog.locator('#cal-entry-type').selectOption('meeting');
  await dialog.locator('#cal-entry-date').fill('2027-03-03');
  return dialog;
}

test('the editor refuses to post an existing draft after the dashboard account changes', async ({
  page,
}) => {
  const dialog = await openEditor(page);
  const writes = [];
  page.on('request', request => {
    if (request.method() === 'POST') {
      writes.push(request.url());
    }
  });
  await page.evaluate(() => {
    window.__EF_DASHBOARD_USER__ = { id: 'different-owner', role: 'customer' };
  });
  await dialog.getByRole('button', { name: 'Add Entry' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('Your signed-in account changed.', { exact: false })).toBeVisible();
  expect(writes).toEqual([]);
});

test('confirmed writes cannot be retried when the calendar cannot redraw', async ({ page }) => {
  const dialog = await openEditor(page);
  let writes = 0;
  await page.route('**/api/me/calendar-entries', async route => {
    if (route.request().method() !== 'POST') {
      return route.fulfill({ json: { entries: [] } });
    }
    writes++;
    await page.evaluate(() => {
      document.getElementById('events-calendar').replaceChildren = () => {
        throw Error('Synthetic renderer failure');
      };
    });
    return route.fulfill({
      json: { ok: true, entry: { ...route.request().postDataJSON(), id: 'acknowledged' } },
    });
  });
  await dialog.getByRole('button', { name: 'Add Entry' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByText('Entry saved. Refresh your calendar to see the change.')
  ).toBeVisible();
  await page.locator('#cal-entry-form').evaluate(form => form.requestSubmit());
  expect(writes).toBe(1);
});
