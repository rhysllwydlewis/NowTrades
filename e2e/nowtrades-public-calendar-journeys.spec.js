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

test('guest user:null stays read-only, malformed save response does not show success', async ({
  page,
}) => {
  await page.unroute('**/api/v1/auth/me');
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: null } }));
  await page.route('**/api/v1/public-calendar/events?**', route =>
    route.fulfill({ json: { total: 1, events: [event('a', 'Public event')] } })
  );
  await page.goto('/public-calendar');
  await expect(page.getByRole('link', { name: 'Sign in to save this event' })).toBeVisible();
  await expect(page.getByRole('button', { name: /add to calendar/i })).toHaveCount(0);
  await page.unroute('**/api/v1/auth/me');
  await page.route('**/api/v1/auth/me', route =>
    route.fulfill({ json: { user: { id: 'owner', role: 'customer' } } })
  );
  await page.route('**/api/v1/csrf-token', route =>
    route.fulfill({ json: { csrfToken: 'fixture' } })
  );
  let expected;
  await page.route('**/api/v1/public-calendar/events/a/save', route => {
    expected = route.request().headers()['x-public-calendar-account'];
    return route.fulfill({ json: {} });
  });
  await page.reload();
  await page.getByRole('button', { name: /add to calendar/i }).click();
  await expect(page.getByRole('button', { name: /add to calendar/i })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Remove from calendar' })).toHaveCount(0);
  expect(expected).toBe('owner');
});

test('publisher editing uses UK wall time, passes original account and clears on account switch', async ({
  page,
}) => {
  await page.unroute('**/api/v1/auth/me');
  await page.route('**/api/v1/auth/me', route =>
    route.fulfill({ json: { user: { id: 'admin-1', role: 'admin' } } })
  );
  await page.route('**/api/v1/public-calendar/publisher-requests?**', route =>
    route.fulfill({ json: { ok: true, requests: [] } })
  );
  await page.route('**/api/v1/csrf-token', route =>
    route.fulfill({ json: { csrfToken: 'fixture' } })
  );
  const listing = event('a', 'UK time event', {
    startDate: '2027-07-12T09:30:43.123Z',
    endDate: '2027-07-12T11:00:00.000Z',
  });
  await page.route('**/api/v1/public-calendar/events?**', route =>
    route.fulfill({ json: { ok: true, total: 1, events: [listing] } })
  );
  let written;
  await page.route('**/api/v1/public-calendar/events/a', route => {
    if (route.request().method() === 'PUT') {
      written = {
        expected: route.request().headers()['x-public-calendar-account'],
        data: route.request().postDataJSON(),
      };
      return route.fulfill({
        status: 409,
        json: {
          code: 'CALENDAR_ACCOUNT_CHANGED',
          error: 'Your account changed. Reload before continuing.',
        },
      });
    }
    return route.fulfill({ json: { ok: true, event: listing } });
  });
  await page.goto('/public-calendar');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.locator('#pc-form-start')).toHaveValue('2027-07-12T10:30');
  await expect(page.locator('#pc-form-end')).toHaveValue('2027-07-12T12:00');
  await page.locator('#pc-form-end').fill('');
  await page.locator('#pc-modal-submit').click();
  await expect(page.locator('#pc-events-list')).toContainText('Your account changed. Reload');
  await expect(page.locator('#pc-modal-overlay')).toBeHidden();
  expect(written.expected).toBe('admin-1');
  expect(written.data.startDate).toBe('2027-07-12T09:30:43.123Z');
  expect(written.data.endDate).toBe('');
});

test('late previous-account list response cannot repaint after an explicit account mismatch', async ({
  page,
}) => {
  let release;
  let guestHeader;
  await page.unroute('**/api/v1/auth/me');
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: null } }));
  await page.route('**/api/v1/public-calendar/events?**', async route => {
    guestHeader = route.request().headers()['x-public-calendar-account'];
    const query = new URL(route.request().url()).searchParams.get('q');
    if (query === 'slow') {
      await new Promise(resolve => {
        release = resolve;
      });
      return route.fulfill({
        json: {
          events: [event('private', 'Previous account result', { status: 'draft' })],
          total: 1,
        },
      });
    }
    if (query === 'changed') {
      return route.fulfill({ status: 409, json: { code: 'CALENDAR_ACCOUNT_CHANGED' } });
    }
    return route.fulfill({ json: { events: [event('a', 'Initial public event')], total: 21 } });
  });
  await page.goto('/public-calendar');
  await expect(page.getByText('Initial public event')).toBeVisible();
  expect(guestHeader).toBe('guest');
  await page.locator('#pc-filter-q').fill('slow');
  await page.locator('#pc-filter-btn').click();
  await expect.poll(() => Boolean(release)).toBeTruthy();
  await page.locator('#pc-filter-q').fill('changed');
  await page.locator('#pc-filter-btn').click();
  await expect(page.locator('#pc-events-list')).toContainText('Your account changed');
  const oldResponse = page.waitForResponse(response => response.url().includes('q=slow'));
  release();
  await oldResponse;
  await expect(page.locator('#pc-events-list')).toContainText('Your account changed');
  await expect(page.getByText('Previous account result')).toHaveCount(0);
  await expect(page.locator('#pc-pagination')).toBeEmpty();
  await expect(page.locator('#pc-results-count')).toBeEmpty();
});

test('calendar filter controls remain inside the card on phones and with enlarged text', async ({
  page,
}) => {
  await page.route('**/api/v1/public-calendar/events?**', route => {
    const q = new URL(route.request().url()).searchParams.get('q');
    return route.fulfill({
      json: { total: q ? 1 : 0, events: q ? [event('fixture', 'Matching trade show')] : [] },
    });
  });
  await page.goto('/public-calendar');
  const filters = page.locator('.pc-filters');
  const search = page.locator('#pc-filter-q');
  for (const fontSize of ['', '200%']) {
    await page.evaluate(size => {
      document.documentElement.style.fontSize = size;
    }, fontSize);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect
        .poll(
          async () =>
            filters.evaluate(card => {
              const bounds = card.getBoundingClientRect();
              const fields = Array.from(
                card.querySelectorAll('input:not([type=checkbox]), select, button')
              );
              return fields
                .filter(field => field.getBoundingClientRect().width > 0)
                .every(field => {
                  const r = field.getBoundingClientRect();
                  return (
                    r.left >= bounds.left - 1 &&
                    r.right <= bounds.right + 1 &&
                    r.left >= 0 &&
                    r.right <= innerWidth + 1 &&
                    r.height >= 44
                  );
                });
            }),
          { message: `Calendar controls fit at ${width}px and ${fontSize || 'default'} text` }
        )
        .toBe(true);
    }
  }
  await page.setViewportSize({ width: 320, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await search.fill('trade');
  await page.locator('#pc-filter-btn').click();
  await expect(page.getByText('Matching trade show', { exact: true })).toBeVisible();
  await page.locator('#pc-filter-clear-btn').click();
  await expect(search).toHaveValue('');
  await expect(page.getByText('Matching trade show', { exact: true })).toHaveCount(0);
  await page.locator('#pc-calendar-view-btn').click();
  await expect(page.getByText('No public events this month.', { exact: true })).toBeVisible();
});
