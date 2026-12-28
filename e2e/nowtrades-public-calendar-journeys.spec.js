import { expect, test } from '@playwright/test';

function event(id, title, extra = {}) {
  return {
    id,
    slug: id,
    title,
    status: 'published',
    eventType: 'Trade Show',
    startDate: '2027-07-12T09:00:00.000Z',
    ...extra,
  };
}

test.beforeEach(async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route(
    url => !url.href.startsWith(baseURL),
    route => route.abort()
  );
  await page.route('**/api/v1/auth/me', route =>
    route.fulfill({ json: { user: { id: 'customer', role: 'customer' } } })
  );
});

test('latest filter wins, and an API failure clears stale pagination and permits retry', async ({
  page,
}) => {
  let release;
  let fail = true;
  await page.route('**/api/v1/public-calendar/events?**', async route => {
    const query = new URL(route.request().url()).searchParams.get('q');
    if (query === 'slow') {
      await new Promise(resolve => {
        release = resolve;
      });
      return route.fulfill({ json: { events: [event('old', 'Old result')], total: 1 } });
    }
    if (query === 'fail' && fail) {
      return route.fulfill({ status: 503, json: {} });
    }
    const id = query || 'initial';
    return route.fulfill({
      json: { events: [event(id, query === 'fail' ? 'Recovered' : 'Latest result')], total: 41 },
    });
  });
  await page.goto('/public-calendar');
  await expect(page.getByText('Latest result', { exact: true })).toBeVisible();
  await page.locator('#pc-filter-q').fill('slow');
  await page.locator('#pc-filter-btn').click();
  await expect.poll(() => Boolean(release)).toBeTruthy();
  await page.locator('#pc-filter-q').fill('new');
  await page.locator('#pc-filter-btn').click();
  await expect(page.getByText('Latest result', { exact: true })).toBeVisible();
  release();
  await expect(page.getByText('Old result', { exact: true })).toHaveCount(0);
  await page.locator('#pc-filter-q').fill('fail');
  await page.locator('#pc-filter-btn').click();
  await expect(page.locator('#pc-retry-events')).toBeVisible();
  await expect(page.locator('#pc-next-btn')).toHaveCount(0);
  fail = false;
  await page.locator('#pc-retry-events').click();
  await expect(page.getByText('Recovered', { exact: true })).toBeVisible();
  await expect(page.locator('#pc-next-btn')).toBeVisible();
});

test('save/unsave uses current CSRF and one delegated action per event, unsafe legacy URLs omitted', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: 'csrf', value: 'fixture-old', url: baseURL }]);
  let calls = [];
  await page.route('**/api/v1/csrf-token', route =>
    route.fulfill({ json: { csrfToken: 'fixture-fresh' } })
  );
  await page.route('**/api/v1/public-calendar/events?**', route =>
    route.fulfill({
      json: {
        total: 3,
        events: [
          event('a', 'A trade show', { externalBookingUrl: 'javascript:void(0)' }),
          event('b', 'Another trade show'),
          event('c', 'Cancelled event', { status: 'cancelled' }),
        ],
      },
    })
  );
  await page.route('**/api/v1/public-calendar/events/*/save', route => {
    const request = route.request();
    calls.push({
      path: new URL(request.url()).pathname,
      csrf: request.headers()['x-csrf-token'],
      method: request.method(),
    });
    if (calls.length === 1) {
      return route.fulfill({ status: 403, json: { errorType: 'CSRFError', canRetry: true } });
    }
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/public-calendar');
  const a = page.locator('.pc-event-card').filter({ hasText: 'A trade show' });
  const b = page.locator('.pc-event-card').filter({ hasText: 'Another trade show' });
  const c = page.locator('.pc-event-card').filter({ hasText: 'Cancelled event' });
  await expect(a.locator('a[href^="javascript:"]')).toHaveCount(0);
  await expect(c.getByRole('button', { name: /add to calendar/i })).toHaveCount(0);
  await a.getByRole('button', { name: /add to calendar/i }).click();
  await expect(a.getByRole('button', { name: 'Remove from calendar' })).toBeVisible();
  expect(calls.slice(0, 2).map(call => call.csrf)).toEqual(['fixture-old', 'fixture-fresh']);
  await b.getByRole('button', { name: /add to calendar/i }).click();
  await expect(b.getByRole('button', { name: 'Remove from calendar' })).toBeVisible();
  await a.getByRole('button', { name: 'Remove from calendar' }).click();
  await expect(a.getByRole('button', { name: /add to calendar/i })).toBeVisible();
  expect(calls.map(call => [call.path.split('/').at(-2), call.method])).toEqual([
    ['a', 'POST'],
    ['a', 'POST'],
    ['b', 'POST'],
    ['a', 'DELETE'],
  ]);
});

test('month widget requests the selected UK month and shows local midnight on the correct day', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2027-07-12T10:00:00Z'));
  const visited = [];
  await page.route('**/api/v1/public-calendar/events?**', route => {
    const params = new URL(route.request().url()).searchParams;
    const month = params.get('startDate');
    if (!month) return route.fulfill({ json: { total: 0, events: [] } });
    visited.push(month);
    if (month === '2027-07-01') {
      return route.fulfill({
        json: {
          total: 1,
          events: [event('middle', 'Midnight UK show', { startDate: '2027-07-10T23:30:00Z' })],
        },
      });
    }
    return route.fulfill({
      json: {
        total: 1,
        events: [event('next', 'August show', { startDate: '2027-08-03T09:00:00Z' })],
      },
    });
  });
  await page.goto('/public-calendar');
  await page.locator('#pc-calendar-view-btn').click();
  await expect(page.getByRole('heading', { name: 'July 2027' })).toBeVisible();
  const day = page.locator('.pc-calendar-day').filter({ hasText: 'Midnight UK show' });
  await expect(day.locator('.pc-calendar-day__num')).toHaveText('11');
  await page.locator('#pc-cal-next').click();
  await expect(page.getByRole('heading', { name: 'August 2027' })).toBeVisible();
  await expect(page.getByText('August show', { exact: false })).toBeVisible();
  expect(visited).toEqual(['2027-07-01', '2027-08-01']);
});
