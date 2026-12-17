import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const origin = 'https://calendar-fixture.test';
const calendarPath = '/api/me/calendar-entries';
const shell = `<!doctype html><html lang="en-GB"><title>Private calendar fixture</title>
<button id="sup-cal-add-entry-btn" disabled>Add private entry</button>
<div id="supplier-events-calendar"></div>
<script src="/focus.js" defer></script><script src="/calendar.js" defer></script></html>`;
const focusScript = readFileSync('public/assets/js/utils/overlay-focus.js', 'utf8');
const calendarScript = readFileSync(
  'public/assets/js/pages/dashboard-supplier-calendar.js',
  'utf8'
);
// Small deterministic adapter for the optional CDN widget. This spec verifies our DOM and request
// behavior in Chromium, not CDN availability or FullCalendar's rendering implementation.
const optionalWidget = `window.FullCalendar = { Calendar: class {
  constructor(container, options) { this.container = container; this.options = options; }
  render() { this.options.events.forEach(event => this.addEvent(event)); }
  getEventById(id) {
    const target = Array.from(this.container.children).find(element => element.dataset.id === id);
    return target && { remove: () => target.remove() };
  }
  addEvent(event) {
    const el = document.createElement('a');
    el.dataset.id = event.id;
    el.textContent = event.title;
    this.container.append(el);
    el.addEventListener('click', jsEvent => this.options.eventClick({ jsEvent, el, event }));
    this.options.eventDidMount({ el, event });
  }
} };`;

test('private entry can be edited in list and optional calendar, without waiting for the CDN or losing a failed draft', async ({
  page,
}) => {
  const calendarRequests = [];
  let releaseOriginal = () => {};
  const originalHeld = new Promise(resolve => {
    releaseOriginal = resolve;
  });
  let rejectEdit = true;
  const saves = [];
  let entry = {
    id: 'mine',
    title: 'Fixture survey',
    type: 'meeting',
    date: '2026-10-20',
    time: '09:30',
    description: 'Fixture notes',
  };
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdn.jsdelivr.net') {
      calendarRequests.push(url.href);
      if (calendarRequests.length === 1) {
        await originalHeld;
        return route.abort();
      }
      return route.fulfill({ contentType: 'application/javascript', body: optionalWidget });
    }
    if (url.origin !== origin) {
      return route.abort();
    }
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: shell });
    }
    if (url.pathname === '/focus.js' || url.pathname === '/calendar.js') {
      return route.fulfill({
        contentType: 'application/javascript',
        body: url.pathname === '/focus.js' ? focusScript : calendarScript,
      });
    }
    if (url.pathname === calendarPath) {
      return route.fulfill({ json: { entries: [entry] } });
    }
    if (url.pathname === `${calendarPath}/mine` && route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      saves.push(body);
      if (rejectEdit) {
        rejectEdit = false;
        return route.fulfill({ status: 503, json: { error: 'Please try again.' } });
      }
      entry = { ...entry, ...body };
      return route.fulfill({ json: { entry } });
    }
    if (url.pathname === '/api/v1/public-calendar/events') {
      return route.fulfill({
        json: {
          events: [
            {
              id: 'public_fixture',
              title: 'Fixture trade show',
              supplierId: 'another_account',
              startDate: '2026-10-20',
            },
          ],
        },
      });
    }
    if (url.pathname === '/api/csrf-token') {
      return route.fulfill({ json: { csrfToken: 'fixture' } });
    }
    return route.fulfill({ json: { suppliers: [], events: [] } });
  });

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const edit = page.getByRole('button', { name: 'Edit entry: Fixture survey' });
  await expect(edit).toBeVisible();
  await expect(page.getByText('Could not load the full calendar.', { exact: false })).toBeVisible({
    timeout: 8000,
  });
  await edit.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit private entry' });
  await expect(dialog.getByLabel('Title')).toBeFocused();
  await expect(dialog.getByLabel('Date')).toHaveValue('2026-10-20');
  await expect(dialog.getByLabel('Time')).toHaveValue('09:30');
  await expect(dialog.getByLabel('Notes')).toHaveValue('Fixture notes');
  await page.keyboard.press('Escape');
  await expect(edit).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog.getByLabel('Title').fill('Updated fixture survey');
  await dialog.getByLabel('Time').fill('');
  await dialog.getByLabel('Notes').fill('');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Please try again.');
  await expect(dialog.getByLabel('Title')).toHaveValue('Updated fixture survey');
  await expect(dialog.getByRole('button', { name: 'Save changes' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole('button', { name: 'Edit entry: Updated fixture survey' })
  ).toBeFocused();
  expect(saves).toEqual([
    {
      title: 'Updated fixture survey',
      type: 'meeting',
      date: '2026-10-20',
      time: '',
      description: '',
    },
    {
      title: 'Updated fixture survey',
      type: 'meeting',
      date: '2026-10-20',
      time: '',
      description: '',
    },
  ]);

  await page.getByRole('button', { name: 'Load full calendar' }).click();
  const calendarEntry = page.getByRole('button', {
    name: 'Manage private entry: Updated fixture survey',
  });
  await expect(calendarEntry).toBeVisible();
  const pinnedAsset = 'https://cdn.jsdelivr.net/npm/fullcalendar@6.1.10/index.global.min.js';
  expect(calendarRequests).toEqual([pinnedAsset, `${pinnedAsset}?retry=1`]);
  releaseOriginal();
  await calendarEntry.focus();
  await page.keyboard.press('Space');
  await page
    .getByRole('dialog', { name: 'Private entry: Updated fixture survey' })
    .getByRole('button', { name: 'Edit', exact: true })
    .click();
  await expect(dialog.getByLabel('Time')).toHaveValue('');
  await dialog.getByLabel('Title').fill('Final fixture survey');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(
    page.getByRole('button', { name: 'Manage private entry: Final fixture survey' })
  ).toBeVisible();
  expect(saves.at(-1).title).toBe('Final fixture survey');
  const publicEvent = page.getByRole('button', {
    name: 'Public event options: Fixture trade show',
  });
  await expect(publicEvent).toHaveAttribute('tabindex', '0');
  await page.evaluate(() => {
    window.fixturePublicDialogsOpened = 0;
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element && node.matches('.sup-cal-event-popover')) {
            window.fixturePublicDialogsOpened += 1;
          }
        }
      }
    }).observe(document.body, { childList: true });
  });
  await publicEvent.focus();
  await page.keyboard.press('Enter');
  const publicOptions = page.getByRole('dialog', { name: 'Event: Fixture trade show' });
  await expect(publicOptions.getByRole('button', { name: 'Close' })).toBeFocused();
  expect(await page.evaluate(() => window.fixturePublicDialogsOpened)).toBe(1);
  await expect(publicOptions.getByRole('button', { name: 'Save to calendar' })).toBeVisible();
  await expect(publicOptions.getByRole('button', { name: /^(edit|delete)$/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(publicOptions).toBeHidden();
  await expect(publicEvent).toBeFocused();
  await page.keyboard.press('Space');
  await expect(publicOptions).toBeVisible();
  expect(await page.evaluate(() => window.fixturePublicDialogsOpened)).toBe(2);
  await publicOptions.getByRole('button', { name: 'Close' }).click();
  await expect(publicEvent).toBeFocused();
  await publicEvent.click();
  await expect(publicOptions).toBeVisible();
  expect(await page.evaluate(() => window.fixturePublicDialogsOpened)).toBe(3);
});
