import { expect, test } from '@playwright/test';

for (const width of [320, 1440]) {
  test(`Trade verification batch separates decision and email results at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const origin = new URL(baseURL).origin;
    const revision = '2026-12-31T10:00:00.000Z';
    let trades = ['Alpha', 'Beta', 'Gamma'].map((name, i) => ({
      id: 'trade-' + i,
      name: name + ' Heating',
      email: 'fixture-' + i + '@example.invalid',
      category: 'Plumbing',
      approved: false,
      verified: false,
      verificationStatus: 'pending_review',
      updatedAt: revision,
    }));
    const requests = [];
    await page
      .context()
      .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname.endsWith('/auth/me'))
        return route.fulfill({
          json: { user: { id: 'fixture-staff', role: 'admin', name: 'Staff', verified: true } },
        });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'fixture' } });
      if (url.pathname === '/api/admin/suppliers' && route.request().method() === 'GET')
        return route.fulfill({ json: { items: trades } });
      if (url.pathname === '/api/admin/suppliers/bulk-reject') {
        requests.push(route.request().postDataJSON());
        trades = trades.map((row, i) =>
          i < 2
            ? { ...row, verificationStatus: 'rejected', updatedAt: '2026-12-31T10:01:00.000Z' }
            : row
        );
        return route.fulfill({
          json: {
            success: false,
            count: 2,
            unchangedCount: 0,
            failedCount: 1,
            results: [
              { id: 'trade-0', name: 'Alpha Heating', decision: 'saved', notification: 'accepted' },
              { id: 'trade-1', name: 'Beta Heating', decision: 'saved', notification: 'not_sent' },
              {
                id: 'trade-2',
                decision: 'failed',
                notification: 'not_attempted',
                error: 'Trade verification changed. Reload and try again.',
              },
            ],
          },
        });
      }
      if (route.request().method() !== 'GET' && url.pathname !== '/api/v1/metrics/track')
        return route.fulfill({ status: 400, json: { error: 'Fixture does not permit writes' } });
      return route.fulfill({ json: { items: [], counts: {}, notifications: [], features: {} } });
    });
    await page.goto('/admin-suppliers');
    await expect(page.getByRole('link', { name: 'Alpha Heating' })).toBeVisible();
    await expect(page.locator('#verificationBatchReceipt')).toBeHidden();
    await page.locator('#selectAll').check();
    await page.locator('#bulkRejectBtn').click();
    let dialog = page.getByRole('dialog', { name: /Reject 3 trade/ });
    await expect(dialog).toContainText('email results will be reported separately');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(requests).toEqual([]);
    await page.locator('#bulkRejectBtn').click();
    dialog = page.getByRole('dialog', { name: /Reject 3 trade/ });
    await dialog.getByRole('textbox', { name: 'Rejection Notes' }).fill('Incomplete documents');
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    const receipt = page.locator('#verificationBatchReceipt');
    await expect(receipt).toBeVisible();
    await expect(receipt.getByRole('status')).toHaveText(
      '2 rejected, 0 unchanged, 1 failed. Email: 1 accepted, 1 not confirmed sent.'
    );
    await receipt.getByText('Individual results').click();
    await expect(
      receipt.getByText(
        'Alpha Heating: Decision saved. Email accepted by provider; delivery not confirmed.'
      )
    ).toBeVisible();
    await expect(receipt.getByText('Beta Heating: Decision saved. Email not sent.')).toBeVisible();
    await expect(
      receipt.getByText(
        'trade-2: Trade verification changed. Reload and try again. Email not attempted.'
      )
    ).toBeVisible();
    await expect(page.locator('#selectedCount')).toHaveText('1 trade business selected');
    expect(requests).toEqual([
      {
        supplierIds: ['trade-0', 'trade-1', 'trade-2'],
        notes: 'Incomplete documents',
        revisions: ['trade-0', 'trade-1', 'trade-2'].map(id => ({ id, updatedAt: revision })),
      },
    ]);
    expect(await receipt.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  });
}
