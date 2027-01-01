import { expect, test } from '@playwright/test';

const origin = 'https://report-decision-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-reports-init.js',
  '/assets/js/pages/admin-moderation-init.js',
];
const firstVersion = '2027-01-01T10:00:00.000Z';
const updatedVersion = '2027-01-01T10:01:00.000Z';
const finalVersion = '2027-01-01T10:02:00.000Z';

for (const width of [390, 1440]) {
  test(`Report decisions are bound to the reviewed revision at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const rows = [
      { id: 'fixture-a', type: 'review', reason: 'other', reportedBy: 'fixture-a', status: 'pending', updatedAt: firstVersion },
      { id: 'fixture-b', type: 'review', reason: 'other', reportedBy: 'fixture-b', status: 'reviewing' },
    ];
    const requests = [];
    const unexpected = [];
    let resolveAttempts = 0;
    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/admin-moderation')
        return route.fulfill({ path: 'public/admin-moderation.html', contentType: 'text/html' });
      if (scripts.includes(url.pathname) || (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css')))
        return route.fulfill({ path: `public${url.pathname}` });
      if (url.pathname.endsWith('/csrf-token')) return route.fulfill({ json: { csrfToken: 'fixture-only' } });
      if (url.pathname === '/api/admin/reports' && req.method() === 'GET')
        return route.fulfill({ json: { items: rows, pagination: { total: rows.length, totalPages: 1 } } });
      if (url.pathname === '/api/admin/reports/fixture-a/resolve' && req.method() === 'POST') {
        const body = req.postDataJSON();
        requests.push({ path: url.pathname, body });
        resolveAttempts++;
        if (resolveAttempts === 1) {
          // Another synthetic reviewer has already changed this case version.
          rows[0] = { ...rows[0], status: 'reviewing', updatedAt: updatedVersion };
          return route.fulfill({ status: 409, json: { error: 'Report changed or is already decided. Reload and review the current case.' } });
        }
        if (resolveAttempts === 2)
          return route.fulfill({ json: { message: 'Unconfirmed fixture response', report: rows[0] } });
        rows[0] = { ...rows[0], status: 'resolved', resolution: body.resolution, updatedAt: finalVersion };
        return route.fulfill({ json: { report: rows[0] } });
      }
      if (url.pathname === '/api/admin/reports/fixture-b/dismiss' && req.method() === 'POST') {
        requests.push({ path: url.pathname, body: req.postDataJSON() });
        rows[1] = { ...rows[1], status: 'dismissed', resolution: 'invalid', updatedAt: finalVersion };
        return route.fulfill({ json: { report: rows[1] } });
      }
      if (req.method() !== 'GET') {
        unexpected.push(url.pathname);
        return route.abort();
      }
      return route.fulfill({ json: {} });
    });

    await page.goto(`${origin}/admin-moderation?tab=reports`);
    await page.locator('#statusFilter').selectOption('');
    const row = id => page.locator('#reportsContainer tr').filter({ hasText: id });
    const dialog = page.getByRole('dialog', { name: 'Resolve Report' });
    const submit = dialog.getByRole('button', { name: 'Save report decision', exact: true });
    const note = dialog.locator('#resolveNotes');
    const open = async (restored = false) => {
      await row('fixture-a').getByRole('button', { name: 'Resolve', exact: true }).click();
      if (restored) {
        await expect(note).toHaveValue('Synthetic revised draft note');
        await expect(dialog.locator('#resolveResolution')).toHaveValue('invalid');
        await expect(dialog.locator('#resolveAction')).toHaveValue('content_removed');
      } else {
        await dialog.locator('#resolveResolution').selectOption('invalid');
        await dialog.locator('#resolveAction').selectOption('content_removed');
        await note.fill('Synthetic draft note');
      }
    };
    await open();
    await submit.click();
    await expect(dialog.locator('#resolveDecisionStatus')).toContainText('Report changed');
    await expect(note).toHaveValue('Synthetic draft note');
    await expect(dialog.getByRole('button', { name: 'Review case before retrying' })).toBeDisabled();
    await expect(row('fixture-a')).toContainText('reviewing');
    expect(requests[0].body).toMatchObject({ expectedStatus: 'pending', expectedUpdatedAt: firstVersion });

    await note.fill('Synthetic revised draft note');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await row('fixture-b').getByRole('button', { name: 'Resolve', exact: true }).click();
    await expect(note).toHaveValue('');
    await expect(dialog.locator('#resolveResolution')).toHaveValue('valid');
    await expect(dialog.locator('#resolveAction')).toHaveValue('no_action');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await open(true);
    await submit.click();
    await expect(dialog.locator('#resolveDecisionStatus')).toContainText('Report decision was not confirmed');
    await expect(page.getByText('Report decision recorded. No moderation performed here.', { exact: true })).toHaveCount(0);
    await expect(note).toHaveValue('Synthetic revised draft note');
    await expect(dialog.getByRole('button', { name: 'Review case before retrying' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await open(true);
    await submit.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Report decision recorded. No moderation performed here.', { exact: true })).toBeVisible();
    await expect(row('fixture-a')).toContainText('resolved');
    await expect(row('fixture-a').getByRole('button', { name: 'Resolve', exact: true })).toHaveCount(0);
    expect(requests.slice(1, 3).map(item => item.body.expectedUpdatedAt)).toEqual([updatedVersion, updatedVersion]);

    await row('fixture-b').getByRole('button', { name: 'Dismiss', exact: true }).click();
    const dismiss = page.getByRole('dialog', { name: 'Dismiss Report' });
    await dismiss.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(row('fixture-b')).toContainText('dismissed');
    await expect(row('fixture-b').getByRole('button', { name: 'Dismiss', exact: true })).toHaveCount(0);
    expect(requests[3].body).toEqual({ expectedStatus: 'reviewing', expectedUpdatedAt: null });
    expect(requests).toHaveLength(4);
    expect(unexpected).toEqual([]);
  });
}
