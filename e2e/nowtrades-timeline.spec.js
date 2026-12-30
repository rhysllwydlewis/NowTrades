import { test, expect } from '@playwright/test';
import path from 'node:path';

test('project schedule saves only to the requested project and exposes failed writes', async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  let timeline = [];
  let writes = 0;
  await page.route('**/timeline?plan=second', route =>
    route.fulfill({ path: path.resolve('public/timeline.html') })
  );
  await page.route('**/api/**', route => {
    const req = route.request();
    const endpoint = new URL(req.url()).pathname;
    const ok = json => route.fulfill({ json });
    if (endpoint.endsWith('/me/plans')) {
      return ok({ plans: [{ id: 'first' }, { id: 'second', timeline }] });
    }
    if (endpoint.endsWith('/me/plans/second') && req.method() === 'PATCH') {
      if (++writes === 1) {
        return route.fulfill({ status: 503, json: {} });
      }
      timeline = req.postDataJSON().timeline;
      return ok({ success: true, plan: { id: 'second', timeline } });
    }
    if (endpoint.endsWith('/csrf-token')) {
      return ok({ csrfToken: 'synthetic-token' });
    }
    return ok({ user: { id: 'buyer', role: 'customer' } });
  });
  await page.setViewportSize({ width: 320, height: 600 });
  await page.goto('/timeline?plan=second', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#schedule-project')).toHaveValue('second');
  await page.locator('#add-timeline-event').click();
  const editor = page.locator('.schedule-editor');
  const close = editor.getByRole('button', { name: 'Close', exact: true });
  const closeRect = await close.boundingBox();
  expect(closeRect.width).toBeGreaterThanOrEqual(44);
  expect(closeRect.width).toBeLessThanOrEqual(48);
  expect(closeRect.height).toBeGreaterThanOrEqual(44);
  expect(
    await editor.locator('.modal-header h2').evaluate(el => el.getBoundingClientRect().height)
  ).toBeLessThanOrEqual(40);
  await page.locator('#event-title').fill('Check "A" unit');
  await page.locator('#event-time').fill('2027-01-21T13:00');
  await page.locator('#event-category').selectOption('inspection');
  await page.locator('#event-form [type=submit]').click();
  await expect(page.locator('#schedule-status')).toContainText('Not saved');
  await page.locator('#schedule-retry').click();
  await expect(page.locator('#schedule-status')).toContainText('Schedule saved to project.');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('[data-action="edit"]').click();
  await expect(page.locator('#event-title')).toHaveValue('Check "A" unit');
  await page.locator('#event-title').fill('Final inspection');
  await page.locator('#event-form [type=submit]').click();
  await expect(page.locator('#schedule-status')).toContainText('Schedule saved to project.');
  const deleteButton = page.locator('[data-action="delete"]');
  const confirmation = page.getByRole('dialog', { name: 'Delete activity?' });
  await deleteButton.click();
  const cancel = confirmation.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  await cancel.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(deleteButton).toBeFocused();
  expect(writes).toBe(3);
  expect(timeline).toHaveLength(1);

  await deleteButton.click();
  await confirmation.getByRole('button', { name: 'Delete activity' }).click();
  await expect(deleteButton).toHaveCount(0);
  await expect(page.locator('#add-timeline-event')).toBeFocused();
  await expect(page.locator('#schedule-status')).toContainText('Schedule saved to project.');
  expect(timeline).toEqual([]);
  expect(writes).toBe(4);
});

test('a stale project schedule preserves unsaved edits and never retries over another tab', async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  let writes = 0;
  let current = { id: 'second', userId: 'buyer', timelineVersion: 'v1', timeline: [] };
  await page.route('**/timeline?plan=second', route =>
    route.fulfill({ path: path.resolve('public/timeline.html') })
  );
  await page.route('**/api/**', route => {
    const req = route.request();
    const endpoint = new URL(req.url()).pathname;
    if (endpoint.endsWith('/me/plans')) {
      return route.fulfill({ json: { plans: [{ id: 'first' }, current] } });
    }
    if (endpoint.endsWith('/me/plans/second') && req.method() === 'PATCH') {
      writes++;
      expect(req.headers()['x-project-account']).toBe('buyer');
      expect(req.postDataJSON().timelineBaseVersion).toBe('v1');
      current = {
        ...current,
        timelineVersion: 'v2',
        timeline: [
          {
            id: 'external',
            title: 'Another tab',
            date: '2027-01-21T13:00',
            category: 'inspection',
          },
        ],
      };
      return route.fulfill({ status: 409, json: { code: 'SCHEDULE_CHANGED' } });
    }
    if (endpoint.endsWith('/csrf-token')) {
      return route.fulfill({ json: { csrfToken: 'synthetic-token' } });
    }
    return route.fulfill({ json: { user: { id: 'buyer', role: 'customer' } } });
  });
  await page.goto('/timeline?plan=second', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#schedule-project')).toHaveValue('second');
  await expect(page.locator('#schedule-retry')).toBeHidden();
  await page.locator('#add-timeline-event').click();
  await page.locator('#event-title').fill('Unsaved local inspection');
  await page.locator('#event-time').fill('2027-01-21T13:00');
  await page.locator('#event-form [type=submit]').click();
  await expect(page.locator('#schedule-status')).toContainText('Schedule changed elsewhere');
  await expect(page.getByText('Unsaved local inspection')).toBeVisible();
  await expect(page.locator('#schedule-retry')).toBeHidden();
  await expect(page.locator('#schedule-reload')).toBeVisible();
  await page.locator('[data-action="edit"]').click();
  await page.locator('#event-title').fill('Still unsaved');
  await page.locator('#event-form [type=submit]').click();
  await expect(page.getByText('Still unsaved')).toBeVisible();
  expect(writes).toBe(1);
  await page.locator('#schedule-reload').click();
  await expect(page.getByText('Another tab')).toBeVisible();
  await expect(page.getByText('Still unsaved')).toHaveCount(0);
  expect(writes).toBe(1);
});
