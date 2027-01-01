import { test, expect } from '@playwright/test';

const origin = 'https://announcement-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-content-receipts.js',
  '/assets/js/pages/admin-content-init.js',
];

test('Quick Notify is in-app only, private notice retains audience, public banner requires separate explicit confirmation', async ({
  page,
}) => {
  const announcements = [
    {
      id: 'legacy',
      editRevision: 'fixture-old',
      message: 'Synthetic legacy notice',
      active: true,
      notifiedCount: 1,
      publicationUnverified: true,
    },
  ];
  await page.addInitScript(() => {
    window.__EF_DASHBOARD_USER__ = { id: 'fixture-admin' };
    window.__CSRF_TOKEN__ = 'fixture';
  });
  const operations = [];
  const base = '/api/admin/content/announcements';
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-content')
      return route.fulfill({ path: 'public/admin-content.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    const method = route.request().method();
    if (url.pathname === base && method === 'GET') return route.fulfill({ json: announcements });
    if (url.pathname === base + '/notify' && method === 'POST') {
      const body = route.request().postDataJSON();
      operations.push({ path: url.pathname, body });
      const notice = {
        id: 'private',
        ...body,
        active: false,
        visibility: 'notification-only',
        notificationAudience: body.target,
        notifiedCount: 1,
      };
      announcements.push(notice);
      return route.fulfill({ json: { success: true, announcement: notice, notifiedCount: 1 } });
    }
    if (url.pathname === base + '/private/notify' && method === 'POST') {
      operations.push({ path: url.pathname, body: route.request().postDataJSON() });
      return route.fulfill({ json: { success: true, notifiedCount: 1 } });
    }
    if (url.pathname === base + '/private' && method === 'GET')
      return route.fulfill({ json: announcements.find(row => row.id === 'private') });
    if (url.pathname === base + '/legacy' && method === 'GET')
      return route.fulfill({ json: announcements.find(row => row.id === 'legacy') });
    if (url.pathname === base + '/legacy' && method === 'PUT') {
      const body = route.request().postDataJSON();
      operations.push({ path: url.pathname, body });
      const legacy = announcements.find(row => row.id === 'legacy');
      Object.assign(legacy, body, { visibility: 'public-banner', publicationUnverified: false });
      return route.fulfill({
        json: {
          success: true,
          requestId: body.requestId,
          kind: 'announcement',
          action: 'update',
          id: legacy.id,
          editRevision: 'fixture-new',
          announcement: legacy,
        },
      });
    }
    if (url.pathname === base && method === 'POST') {
      const body = route.request().postDataJSON();
      operations.push({ path: url.pathname, body });
      const notice = { id: 'public', ...body, visibility: 'public-banner' };
      announcements.push(notice);
      return route.fulfill({
        json: {
          success: true,
          requestId: body.requestId,
          kind: 'announcement',
          action: 'create',
          id: notice.id,
          editRevision: 'fixture-new',
          announcement: notice,
        },
      });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto(`${origin}/admin-content`);
  await page.locator('#quickNotifyBtn').click();
  await expect(page.locator('#quickNotifyForm')).toBeVisible();
  await expect(
    page.getByText('It will not appear on the public site.', { exact: false })
  ).toBeVisible();
  await page.locator('#qnMessage').fill('Synthetic staff notice');
  await expect(page.locator('#qnTarget')).toHaveValue('');
  await page.locator('#quickNotifyForm button[type=submit]').click();
  expect(operations).toHaveLength(0);
  await page.locator('#qnTarget').selectOption('admins');
  await page.locator('#quickNotifyForm button[type=submit]').click();
  const privateRow = page
    .locator('.announcement-item')
    .filter({ hasText: 'Synthetic staff notice' });
  await expect(privateRow).toContainText('In-app only · Admins only');
  await privateRow.getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('#announcementForm')).toBeVisible();
  await expect(page.locator('#announcementActive')).toHaveCount(0);
  await page.locator('#closeModal').click();
  await privateRow.getByRole('button', { name: 'Notify' }).click();
  await expect(page.locator('#notifyTarget')).toHaveValue('admins');
  await expect(page.locator('#notifyTarget')).toBeDisabled();
  await page.locator('#confirmNotifyBtn').click();
  await expect(page.locator('#notifyTarget')).toHaveCount(0);
  await page.locator('#addAnnouncementBtn').click();
  await page.locator('#announcementMessage').fill('Synthetic public banner');
  await expect(page.locator('#announcementActive')).not.toBeChecked();
  await expect(page.locator('#announcementSendNotify')).toHaveCount(0);
  await page.locator('#announcementActive').check();
  await page.locator('#announcementForm button[type=submit]').click();
  await expect(page.getByRole('heading', { name: 'Publish public banner?' })).toBeVisible();
  await page.locator('.admin-modal-cancel').click();
  expect(operations).toHaveLength(2);
  await expect(page.locator('#announcementMessage')).toHaveValue('Synthetic public banner');
  await page.locator('#announcementForm button[type=submit]').click();
  await page.getByRole('button', { name: 'Publish banner', exact: true }).click();
  await expect(
    page.locator('.announcement-item').filter({ hasText: 'Synthetic public banner' })
  ).toContainText('Public banner');
  expect(operations).toEqual([
    {
      path: base + '/notify',
      body: { message: 'Synthetic staff notice', type: 'info', target: 'admins' },
    },
    { path: base + '/private/notify', body: { target: 'admins' } },
    {
      path: base,
      body: {
        requestId: expect.any(String),
        message: 'Synthetic public banner',
        type: 'info',
        active: true,
      },
    },
  ]);
  const legacyRow = page
    .locator('.announcement-item')
    .filter({ hasText: 'Synthetic legacy notice' });
  await expect(legacyRow).toContainText('Publication unverified · withheld');
  await expect(legacyRow.getByRole('button', { name: 'Notify' })).toBeDisabled();
  await legacyRow.getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('#announcementActive')).not.toBeChecked();
  await expect(page.getByText('Original audience is unknown.', { exact: false })).toBeVisible();
  await page.locator('#announcementActive').check();
  await page.locator('#announcementForm button[type=submit]').click();
  await expect(
    page.getByRole('heading', { name: 'Review and republish legacy notice?' })
  ).toBeVisible();
  await page.locator('.admin-modal-cancel').click();
  expect(operations).toHaveLength(3);
  await page.locator('#announcementForm button[type=submit]').click();
  await page.getByRole('button', { name: 'Publish banner', exact: true }).click();
  await expect(legacyRow).toContainText('Public banner');
  expect(operations[3]).toEqual({
    path: base + '/legacy',
    body: {
      message: 'Synthetic legacy notice',
      type: 'info',
      active: true,
      confirmPublicRepublish: true,
      requestId: expect.any(String),
      expectedRevision: 'fixture-old',
    },
  });
});
