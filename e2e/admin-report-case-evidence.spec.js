import { test, expect } from '@playwright/test';

const origin = 'https://report-case-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-reports-init.js',
  '/assets/js/pages/admin-moderation-init.js',
];

test('report queue loads summaries only and selected case opens bounded evidence without other case material', async ({
  page,
}) => {
  const cases = [];
  const rows = [
    {
      id: 'a',
      type: 'message',
      reason: 'harassment',
      reportedBy: 'fixture-reporter-a',
      status: 'pending',
      createdAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 'b',
      type: 'user',
      reason: 'other',
      reportedBy: 'fixture-reporter-b',
      status: 'resolved',
      createdAt: '2026-12-01T10:00:00Z',
      resolution: 'invalid',
    },
  ];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-moderation')
      return route.fulfill({ path: 'public/admin-moderation.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/reports')
      return route.fulfill({ json: { items: rows, pagination: { total: 2, totalPages: 1 } } });
    if (url.pathname === '/api/admin/reports/a') {
      cases.push('a');
      return route.fulfill({
        json: {
          report: {
            ...rows[0],
            targetId: 'fixture-message',
            targetData: { senderId: 'fixture-sender', attachmentCount: 1 },
            details: 'Synthetic selected private narrative',
            currentMessageStatus: 'available',
            currentMessageExcerpt: 'Synthetic selected message text',
          },
        },
      });
    }
    if (url.pathname === '/api/admin/reports/b') {
      cases.push('b');
      return route.fulfill({
        json: {
          report: {
            ...rows[1],
            targetId: 'fixture-user',
            targetData: { name: 'Synthetic selected user', role: 'customer' },
            resolutionNotes: 'Synthetic staff case note',
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(`${origin}/admin-moderation?tab=reports`);
  await expect(page.locator('#reportsContainer')).toContainText('fixture-reporter-a');
  await expect(page.locator('#reportsContainer')).not.toContainText(
    'Synthetic selected message text'
  );
  expect(cases).toEqual([]);
  await page
    .getByRole('row')
    .filter({ hasText: 'fixture-reporter-a' })
    .getByRole('button', { name: 'View case' })
    .click();
  await expect(page.locator('#reportCaseBody')).toContainText('Synthetic selected message text');
  await expect(page.locator('#reportCaseBody')).toContainText(
    'Synthetic selected private narrative'
  );
  await expect(page.locator('#reportCaseBody')).not.toContainText('Synthetic staff case note');
  expect(cases).toEqual(['a']);
  await page.locator('#closeReportCase').click();
  await expect(page.locator('#reportCaseBody')).toHaveCount(0);
  await page.locator('#statusFilter').selectOption('resolved');
  await page
    .getByRole('row')
    .filter({ hasText: 'fixture-reporter-b' })
    .getByRole('button', { name: 'View case' })
    .click();
  await expect(page.locator('#reportCaseBody')).toContainText('Synthetic selected user');
  await expect(page.locator('#reportCaseBody')).toContainText('Synthetic staff case note');
  await expect(page.locator('#reportCaseBody')).not.toContainText(
    'Synthetic selected message text'
  );
  expect(cases).toEqual(['a', 'b']);
});

test('report deep link opens the exact case beyond the visible queue and handles a deleted case', async ({
  page,
}) => {
  const requested = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-moderation')
      return route.fulfill({ path: 'public/admin-moderation.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/reports')
      return route.fulfill({ json: { items: [], pagination: { total: 0, totalPages: 1 } } });
    if (url.pathname === '/api/admin/reports/exact-case') {
      requested.push('exact-case');
      return route.fulfill({
        json: {
          report: {
            id: 'exact-case',
            type: 'review',
            reason: 'other',
            status: 'resolved',
            details: 'Synthetic exact case',
          },
        },
      });
    }
    if (url.pathname === '/api/admin/reports/deleted-case') {
      requested.push('deleted-case');
      return route.fulfill({ status: 404, json: { error: 'Report not found' } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-moderation?tab=reports&report=exact-case');
  await expect(page.locator('#reportCaseBody')).toContainText('exact-case');
  await expect(page.locator('#reportCaseBody')).toContainText('Synthetic exact case');
  await expect(page.locator('#reportCaseBody')).toContainText('resolved');
  await expect(page.locator('#reportsContainer')).toContainText('No reports found');
  await page.goto(origin + '/admin-moderation?tab=reports&report=deleted-case');
  await expect(page.locator('#reportCaseBody')).toContainText('Report not found');
  expect(requested).toEqual(['exact-case', 'deleted-case']);
});
