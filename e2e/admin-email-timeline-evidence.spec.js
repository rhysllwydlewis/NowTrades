import { test, expect } from '@playwright/test';

const origin = 'https://email-timeline-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-emails-init.js',
];

test('retains engagement status separately from latest event and receipt, with chronological timeline', async ({
  page,
}) => {
  const item = {
    id: 'fixture',
    subject: 'Fixture status evidence',
    to: 'fixture@example.test',
    provider: 'postmark',
    status: 'clicked',
    lastEventType: 'Delivered',
    lastEventTimeSource: 'receipt',
    statusEventTimeSource: 'provider',
    lastEventAt: '2026-12-01T13:00:00Z',
    lastEventReceiptAt: '2026-12-01T14:00:00Z',
    lastEventReceivedAt: '2026-12-01T15:00:00Z',
    statusEventAt: '2026-12-01T12:00:00Z',
    events: [
      {
        type: 'Delivered',
        timestamp: '2026-12-01T13:00:00Z',
        receivedAt: '2026-12-01T14:00:00Z',
        timestampSource: 'receipt',
      },
      {
        type: 'LinkClicked',
        timestamp: '2026-12-01T12:00:00Z',
        receivedAt: '2026-12-01T15:00:00Z',
        timestampSource: 'provider',
      },
    ],
  };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-emails')
      return route.fulfill({ path: 'public/admin-emails.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/email-logs')
      return route.fulfill({ json: { items: [item], pagination: { total: 1, page: 1 } } });
    if (url.pathname === '/api/admin/email-logs/fixture') return route.fulfill({ json: { item } });
    return route.fulfill({ json: { summary: {}, health: {}, items: [] } });
  });
  await page.goto(`${origin}/admin-emails`);
  const row = page.getByRole('row').filter({ hasText: 'Fixture status evidence' });
  await expect(row).toContainText('clicked');
  await expect(row).toContainText('Delivered');
  await expect(row).toContainText('Event received');
  await expect(row).toContainText('Provider time unknown');
  await row.getByRole('button', { name: 'View details' }).click();
  const dialog = page.locator('#emailLogDetailDialog');
  await expect(dialog).toContainText('Last callback received');
  await expect(dialog).toContainText('Status event time');
  const timeline = dialog.locator('.email-log-timeline li');
  await expect(timeline.first()).toContainText('LinkClicked');
  await expect(timeline.last()).toContainText('Delivered');
  await expect(timeline.last()).toContainText('Provider time unknown');
  await expect(timeline.first()).toContainText('Received');
});

test('account history link selects the recipient before the first log read', async ({ page }) => {
  const email = 'fixture+history@example.test';
  const requests = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-emails')
      return route.fulfill({ path: 'public/admin-emails.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/email-logs') {
      requests.push(url.searchParams.get('recipient'));
      return route.fulfill({ json: { items: [], pagination: { total: 0, page: 1 } } });
    }
    return route.fulfill({ json: { summary: {}, health: {}, items: [] } });
  });
  await page.goto(origin + '/admin-emails?recipient=' + encodeURIComponent(email));
  await expect(page.locator('#emailFilterRecipient')).toHaveValue(email);
  await expect.poll(() => requests).toEqual([email]);
});
