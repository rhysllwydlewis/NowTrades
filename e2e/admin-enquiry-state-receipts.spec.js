import { test, expect } from '@playwright/test';

const origin = 'https://admin-enquiry-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-external-contacts-init.js',
  '/assets/js/pages/admin-tickets-init.js',
];

async function setup(page, respond) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-tickets')
      return route.fulfill({ path: 'public/admin-tickets.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (
      url.pathname.startsWith('/api/admin/contact-enquiries') ||
      url.pathname.startsWith('/api/admin/external-contacts')
    )
      return respond(route, url.pathname);
    return route.fulfill({ json: { items: [] } });
  });
}

test('contact status conflict preserves selection and unsent reply, then retries on current revision', async ({
  page,
}) => {
  let row = {
    id: 'fixture',
    senderName: 'Fixture',
    senderEmail: 'fixture@example.test',
    subject: 'Fixture question',
    message: 'Hello',
    status: 'new',
    responses: [],
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const writes = [];
  await setup(page, async route => {
    if (route.request().method() === 'PUT') {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      if (writes.length === 1) {
        row = { ...row, status: 'in_progress', updatedAt: '2026-01-02T00:00:00Z' };
        return route.fulfill({ status: 409, json: { error: 'Enquiry changed.' } });
      }
      row = { ...row, status: payload.status, updatedAt: '2026-01-03T00:00:00Z' };
      return route.fulfill({ json: { enquiry: row, changed: true } });
    }
    return route.fulfill({ json: { items: [row] } });
  });
  await page.goto(`${origin}/admin-tickets?tab=contacts`);
  await page.getByRole('button', { name: 'Manage', exact: true }).click();
  await page.locator('#contactStatusUpdate').selectOption('resolved');
  await page.locator('#contactReplyMessage').fill('Unsent fixture draft');
  await page.getByRole('button', { name: 'Save Status', exact: true }).click();
  await expect(page.locator('#contactStatusFeedback')).toContainText('Current status: In Progress');
  await expect(page.locator('#contactStatusUpdate')).toHaveValue('resolved');
  await expect(page.locator('#contactReplyMessage')).toHaveValue('Unsent fixture draft');
  await page.getByRole('button', { name: 'Save Status', exact: true }).click();
  await expect(page.locator('#contactStatusFeedback')).toContainText('Status updated.');
  await expect(page.locator('#contactReplyMessage')).toHaveValue('Unsent fixture draft');
  expect(writes).toEqual([
    { status: 'resolved', expectedUpdatedAt: '2026-01-01T00:00:00Z' },
    { status: 'resolved', expectedUpdatedAt: '2026-01-02T00:00:00Z' },
  ]);
});

test('external failure clears stale counts and cannot be transformed into an empty queue by filtering', async ({
  page,
}) => {
  let failed = false;
  await setup(page, route =>
    route.fulfill(
      failed
        ? { status: 503, json: { error: 'Unavailable' } }
        : {
            json: {
              items: [{ id: 'fixture', name: 'Fixture', status: 'new', source: 'vexi' }],
              total: 1,
              summary: { new: 1, vexi: 1, chlo: 0, archived: 0 },
            },
          }
    )
  );
  await page.goto(`${origin}/admin-tickets?tab=external`);
  await expect(page.locator('#ecTableBody')).toContainText('Fixture');
  failed = true;
  await page.locator('#ecRefreshBtn').click();
  await expect(page.locator('#ecSummaryGrid')).toContainText('unavailable');
  await expect(page.locator('#ecTableBody')).toContainText('Failed to load');
  await page.locator('#ecSearch').fill('fixture');
  await expect(page.locator('#ecFilterStatus')).toHaveText('Unavailable');
  await expect(page.locator('#ecTableBody')).toContainText('Failed to load');
});
