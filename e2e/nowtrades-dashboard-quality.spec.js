import { test, expect } from '@playwright/test';
import path from 'node:path';

test.use({ timezoneId: 'Europe/London' });

test('rejected functional storage preserves genuine shortlist links and committed budget figures; calendar fallback is UK-date correct and retryable', async ({
  page,
  baseURL,
}) => {
  const origin = new URL(baseURL).origin;
  await page.context().addCookies([
    { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    { name: 'test_auth', value: 'owner', url: origin },
  ]);
  await page.clock.install({ time: new Date('2027-06-09T23:30:00Z') });
  await page.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  const owner = {
    id: 'customer-a',
    name: 'Alex Morgan',
    firstName: 'Alex',
    role: 'customer',
    verified: true,
    emailVerified: true,
  };
  const plan = {
    id: 'project-a',
    userId: owner.id,
    name: 'Kitchen project',
    eventType: 'Plumbing',
    eventDate: '2027-06-20',
    location: 'Cardiff',
    budget: '12500',
    packages: [],
    budgetItems: [
      {
        id: 'a',
        category: 'Labour',
        item: 'Installation',
        estimated: 2500,
        actual: 2400,
        paid: 600,
      },
      {
        id: 'b',
        category: 'Materials',
        item: 'Units and worktop',
        estimated: 4800,
        actual: 0,
        paid: 0,
      },
      { id: 'c', category: 'Materials', item: 'Tiles', estimated: 500, actual: '0', paid: 0 },
    ],
  };
  let failCalendar = true;
  let entries = [
    {
      id: 'calendar-a',
      userId: owner.id,
      title: 'Fitter visit',
      type: 'appointment',
      date: '2027-06-11',
      time: '10:30',
      description: 'Bring site drawings',
    },
  ];
  let saving = false;
  let confirmUpdate;
  let writes = 0;
  const gate = new Promise(resolve => {
    confirmUpdate = resolve;
  });
  await page.route('**/dashboard/customer', route =>
    route.fulfill({ path: path.resolve('public/dashboard-customer.html') })
  );
  await page.route('**/api/**', async route => {
    const req = route.request(),
      endpoint = new URL(req.url()).pathname;
    const ok = json => route.fulfill({ json });
    if (endpoint.endsWith('/auth/me')) return ok({ user: owner });
    if (endpoint.includes('/csrf-token')) return ok({ csrfToken: 'synthetic-token' });
    if (endpoint.endsWith('/me/plans')) return ok({ plans: [plan], limit: 3 });
    if (endpoint.endsWith('/customer/milestones'))
      return ok({ milestones: [], completed: 0, total: 0 });
    if (endpoint.endsWith('/shortlist'))
      return ok({
        success: true,
        data: {
          items: [
            {
              supplierId: 'trade-a',
              name: 'Morgan Plumbing',
              type: 'supplier',
              category: 'Plumbing',
              href: '/supplier/morgan-plumbing',
            },
          ],
        },
      });
    if (endpoint.endsWith('/quote-requests')) return ok({ success: true, data: { requests: [] } });
    if (endpoint.endsWith('/public-calendar/events/saved')) return ok({ events: [] });
    if (endpoint.endsWith('/calendar-entries')) {
      expect(req.headers()['x-calendar-account']).toBe(owner.id);
      return failCalendar
        ? route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } })
        : ok({ ok: true, entries });
    }
    if (endpoint.endsWith('/calendar-entries/calendar-a') && req.method() === 'PUT') {
      writes++;
      expect(req.headers()['x-calendar-account']).toBe(owner.id);
      const patch = req.postDataJSON();
      expect(patch.time).toBeNull();
      expect(patch.type).toBe('appointment');
      expect(patch.date).toBe('2027-06-11');
      saving = true;
      await gate;
      entries = [{ ...entries[0], ...patch }];
      return ok({ ok: true, entry: entries[0] });
    }
    if (endpoint.includes('/notifications'))
      return ok({ notifications: [], unreadCount: 0, count: 0 });
    if (endpoint.includes('/tickets')) return ok({ tickets: [], data: [] });
    return ok({ items: [], data: [], results: [], ok: true });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/customer', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#saved-suppliers-status')).toContainText('1 saved trade');
  await expect(page.locator('#openPlanBtn')).toHaveAttribute('href', '/suppliers?filter=saved');
  await expect(page.locator('#openPlanBtn')).toBeVisible();
  await expect(page.locator('#cdh-summary-grid')).toContainText('£7,700');
  await expect(
    page.locator('#cdh-summary-grid').getByRole('link', { name: 'Open budget' })
  ).toHaveAttribute('href', '/budget?plan=project-a');
  await expect(page.locator('#calendar-load-status')).toContainText('personal entries');
  await expect(page.locator('#calendar-load-status')).toContainText('Calendar may be incomplete');
  await expect(page.locator('.cal-fallback-day--today')).toHaveAttribute('data-date', '2027-06-10');
  const modal = page.getByRole('dialog', { name: 'Add Calendar Entry' });
  await page.locator('.cal-fallback-day[data-date="2027-06-10"]').click();
  await expect(modal.locator('#cal-entry-date')).toHaveValue('2027-06-10');
  await modal.getByRole('button', { name: 'Cancel' }).click();
  failCalendar = false;
  await page.locator('#calendar-load-status').getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('#calendar-load-status')).toBeHidden();
  await expect(page.locator('.cal-fallback-item')).toContainText('Fitter visit');
  await page.getByRole('button', { name: 'Delete Fitter visit' }).click();
  await page
    .getByRole('dialog', { name: 'Entry actions' })
    .getByRole('button', { name: 'Edit' })
    .click();
  const edit = page.getByRole('dialog', { name: 'Edit Calendar Entry' });
  await expect(edit.locator('#cal-entry-type')).toHaveValue('appointment');
  await expect(edit.locator('#cal-entry-date')).toHaveValue('2027-06-11');
  await expect(edit.locator('#cal-entry-description')).toHaveValue('Bring site drawings');
  await edit.locator('#cal-entry-time').fill('');
  await edit.getByRole('button', { name: 'Save Changes' }).click();
  await expect.poll(() => saving).toBe(true);
  await expect(edit.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await edit.locator('#cal-entry-title').press('Escape');
  await expect(edit).toBeVisible();
  confirmUpdate();
  await expect(edit).toBeHidden();
  await expect(page.locator('.cal-fallback-item')).not.toContainText('10:30');
  expect(writes).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
