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
  page.once('dialog', dialog => dialog.accept());
  await page.locator('[data-action="delete"]').click();
  await expect(page.locator('#schedule-status')).toContainText('Schedule saved to project.');
  expect(timeline).toEqual([]);
  expect(writes).toBe(4);
});
