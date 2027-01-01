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

test('general report decisions record evidence without claiming moderation took place', async ({
  page,
}) => {
  const rows = [
    { id: 'pending', type: 'message', reason: 'other', status: 'pending' },
    {
      id: 'removed-record',
      type: 'message',
      reason: 'other',
      status: 'resolved',
      resolution: 'valid',
    },
    {
      id: 'none-record',
      type: 'review',
      reason: 'other',
      status: 'dismissed',
      resolution: 'invalid',
    },
    {
      id: 'missing-record',
      type: 'user',
      reason: 'other',
      status: 'resolved',
      resolution: 'valid',
    },
    {
      id: 'legacy-record',
      type: 'photo',
      reason: 'other',
      status: 'resolved',
      resolution: 'valid',
    },
    { id: 'warn-record', type: 'user', reason: 'other', status: 'resolved', resolution: 'valid' },
    {
      id: 'suspend-record',
      type: 'user',
      reason: 'other',
      status: 'resolved',
      resolution: 'valid',
    },
  ];
  const selected = {
    'removed-record': { action: 'content_removed', currentMessageStatus: 'not_found' },
    'none-record': { action: 'no_action' },
    'missing-record': {},
    'legacy-record': { action: 'fixture_legacy_code' },
    'warn-record': { action: 'user_warned' },
    'suspend-record': { action: 'user_suspended' },
  };
  const writes = [];
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.method() !== 'GET') {
      writes.push(url.pathname);
      return route.abort();
    }
    if (url.pathname === '/admin-moderation')
      return route.fulfill({ path: 'public/admin-moderation.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/reports')
      return route.fulfill({
        json: { items: rows, pagination: { total: rows.length, totalPages: 1 } },
      });
    const id = url.pathname.split('/').pop();
    const row = rows.find(item => item.id === id);
    if (row && selected[id])
      return route.fulfill({ json: { report: { ...row, ...selected[id] } } });
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-moderation?tab=reports');
  await page.locator('#reportsContainer button[data-action="resolve"][data-id="pending"]').click();
  const dialog = page.getByRole('dialog', { name: 'Resolve Report' });
  await expect(dialog.getByLabel('Record action', { exact: true })).toBeVisible();
  await expect(dialog).toContainText('This form records a decision only.');
  await expect(dialog).toContainText('It does not remove content, warn or suspend users.');
  const actionOptions = dialog.getByLabel('Record action', { exact: true }).locator('option');
  await expect(actionOptions).toHaveText([
    'No action (record only)',
    'Content removal (record only)',
    'User warning (record only)',
    'User suspension (record only)',
  ]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  const opener = page.locator('#reportsContainer button[data-action="resolve"][data-id="pending"]');
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [768, 100],
    [1440, 100],
    [320, 200],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('html').evaluate((element, size) => {
      element.style.setProperty('font-size', `${size}%`, 'important');
    }, text);
    await opener.click();
    const panel = dialog.locator(':scope > .modal');
    await expect(dialog).toBeVisible();
    await dialog.evaluate(async element => {
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
          .map(animation => animation.finished.catch(() => {}))
      );
    });
    expect(
      await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1)
    ).toBeTruthy();
    const action = dialog.getByLabel('Record action', { exact: true });
    await action.focus();
    const box = await action.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    expect(box.height).toBeGreaterThanOrEqual(43.99);
    await expect(action).toHaveAttribute('aria-describedby', 'resolveActionHelp');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
  await page.locator('html').evaluate(element => element.style.removeProperty('font-size'));
  await page.setViewportSize({ width: 1440, height: 844 });
  await page.locator('#statusFilter').selectOption('');

  for (const [id, label] of [
    ['removed-record', 'Content removal recorded'],
    ['none-record', 'No action (recorded decision)'],
    ['missing-record', 'No action record available'],
    ['legacy-record', 'Other recorded action: fixture_legacy_code'],
    ['warn-record', 'User warning recorded'],
    ['suspend-record', 'User suspension recorded'],
  ]) {
    await page
      .locator(`#reportsContainer button[data-action="view-report"][data-id="${id}"]`)
      .click();
    const body = page.locator('#reportCaseBody');
    const field = name => body.locator('dt').filter({ hasText: name }).locator('..').locator('dd');
    await expect(field('Recorded action')).toHaveText(label);
    await expect(field('Moderation performed')).toHaveText('Not confirmed by this report record');
    await expect(field('Verified resulting state')).toHaveText(
      'Not verified by this report record'
    );
    if (id === 'removed-record') {
      await expect(body).toContainText('Original message no longer available');
    }
    await page.locator('#closeReportCase').click();
  }
  expect(writes).toEqual([]);
});
