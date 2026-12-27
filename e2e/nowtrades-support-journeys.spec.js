import { expect, test } from '@playwright/test';

const original = {
  id: 'support-1',
  subject: 'Invoice "quoted" question',
  status: 'in_progress',
  message: 'A longer original issue',
  createdAt: '2026-01-01T00:00:00Z',
  responses: [
    { userRole: 'admin', message: 'Actual staff response', createdAt: '2026-01-02T00:00:00Z' },
  ],
};

test('live status filter, pagination, canonical staff responses and keyboard dialog', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  let requested = [];
  await page.route(
    url => !url.href.startsWith(baseURL),
    route => route.abort()
  );
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/tickets') {
      requested.push(url.searchParams.toString());
      if (url.searchParams.get('status') === 'in_progress') {
        return route.fulfill({
          json:
            url.searchParams.get('offset') === '1'
              ? {
                  tickets: [{ ...original, id: 'support-2', subject: 'Second issue' }],
                  summary: { total: 2 },
                }
              : { tickets: [original], summary: { total: 2 } },
        });
      }
      return route.fulfill({ json: { tickets: [], summary: { total: 0 } } });
    }
    if (url.pathname === '/api/v1/tickets/support-1') {
      return route.fulfill({ json: { ticket: original } });
    }
    return route.fulfill({ json: { user: { id: 'customer-1', role: 'customer' } } });
  });
  await page.goto('/support.html');
  await page.getByRole('button', { name: 'In progress', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'View ticket: Invoice "quoted" question' })
  ).toBeVisible();
  await page.locator('#tickets-more').click();
  await expect(page.getByRole('button', { name: 'View ticket: Second issue' })).toBeVisible();
  await expect(page.locator('#tickets-more')).toBeHidden();
  expect(requested.some(query => query.includes('status=in_progress'))).toBeTruthy();
  await page.getByRole('button', { name: 'View ticket: Invoice "quoted" question' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-ticket-close')).toBeFocused();
  await expect(page.locator('.reply-staff')).toContainText('Actual staff response');
  await expect(page.locator('.reply-staff')).toContainText('NowTrades Support');
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#send-reply-btn')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#view-ticket-modal')).not.toHaveClass(/active/);
  await expect(
    page.getByRole('button', { name: 'View ticket: Invoice "quoted" question' })
  ).toBeFocused();
});

test('failed API response does not display raw parser errors or a false empty state', async ({
  page,
}) => {
  let failed = true;
  await page.route('**/api/v1/tickets?**', route =>
    failed
      ? route.fulfill({ body: '<!DOCTYPE html><p>Internal response</p>', contentType: 'text/html' })
      : route.fulfill({ json: { tickets: [], summary: { total: 0 } } })
  );
  await page.goto('/support.html');
  await expect(page.locator('#tickets-error-msg')).toHaveText(
    'Could not load your tickets. Please try again.'
  );
  await expect(page.locator('#tickets-empty')).toBeHidden();
  failed = false;
  await page.locator('#tickets-retry').click();
  await expect(page.locator('#tickets-empty')).toBeVisible();
});

test('duplicate page rows advance the raw offset, and malformed detail cannot offer a reply', async ({
  page,
}) => {
  const offsets = [];
  await page.route('**/api/v1/tickets?**', route => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset'));
    offsets.push(offset);
    return route.fulfill({
      json: {
        tickets:
          offset === 0
            ? [original]
            : offset === 1
              ? [original]
              : [{ ...original, id: 'support-3', subject: 'Third issue' }],
        summary: { total: 3 },
      },
    });
  });
  await page.route('**/api/v1/tickets/support-1', route => route.fulfill({ json: {} }));
  await page.goto('/support.html');
  await expect(page.locator('#tickets-more')).toBeVisible();
  await page.locator('#tickets-more').click();
  await expect.poll(() => offsets.length).toBe(2);
  await page.locator('#tickets-more').click();
  await expect(page.getByRole('button', { name: 'View ticket: Third issue' })).toBeVisible();
  expect(offsets).toEqual([0, 1, 2]);
  await page.getByRole('button', { name: 'View ticket: Invoice "quoted" question' }).click();
  await expect(page.locator('#view-ticket-body')).toContainText('Could not load this ticket');
  await expect(page.locator('#send-reply-btn')).toHaveCount(0);
});
