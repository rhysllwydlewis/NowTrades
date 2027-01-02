import { expect, test } from '@playwright/test';

for (const width of [320, 390, 1440]) {
  const partner = width === 390;
  const action = partner ? 'partner_credits_adjusted' : 'review_rejected';
  const targetType = partner ? 'partner' : 'review';
  const targetId = partner ? 'partner-fixture' : 'review-fixture';
  test(`audit uses stable filters and fetches only the selected full reason at ${width}px`, async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL).origin;
    await page.setViewportSize({ width, height: 700 });
    const reason = 'Synthetic decision reason with complete context. '.repeat(45);
    const row = {
      id: 'audit-fixture',
      adminId: 'staff-fixture',
      adminEmail: 'staff@example.invalid',
      actorRole: 'admin',
      action: partner ? 'partner_credits_adjusted' : 'REVIEW_REJECTED',
      targetType,
      targetId,
      timestamp: '2026-12-31T11:00:00Z',
      statusFrom: partner ? null : 'pending',
      statusTo: partner ? null : 'rejected',
      status: partner ? null : 'rejected',
      details: partner ? { amount: 25, balanceBefore: 0, balanceAfter: 25 } : { count: 1 },
      hasReason: true,
    };
    const queries = [];
    let detailReads = 0;
    let exportQuery;
    await page
      .context()
      .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname.endsWith('/auth/me'))
        return route.fulfill({
          json: { user: { id: 'fixture-admin', role: 'admin', verified: true, name: 'Staff' } },
        });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'fixture' } });
      if (url.pathname === '/api/admin/audit-logs/filters')
        return route.fulfill({
          json: {
            actions: [action],
            targetTypes: [targetType],
            actors: [{ id: 'staff-fixture', email: row.adminEmail, key: 'id:staff-fixture' }],
          },
        });
      if (url.pathname === '/api/admin/audit-logs') {
        queries.push(Object.fromEntries(url.searchParams));
        return route.fulfill({ json: { logs: [row], total: 1, page: 1, limit: 100, count: 1 } });
      }
      if (url.pathname === '/api/admin/audit-logs/audit-fixture') {
        detailReads += 1;
        return route.fulfill({
          json: { entry: { ...row, reasons: [{ label: 'Reason', text: reason }] } },
        });
      }
      if (url.pathname === '/api/admin/audit/export') {
        exportQuery = Object.fromEntries(url.searchParams);
        return route.fulfill({
          headers: {
            'Content-Type': 'text/csv',
            'Content-Disposition': 'attachment; filename=fixture.csv',
          },
          body: `Action,Target\n${action},${targetId}`,
        });
      }
      if (route.request().method() !== 'GET' && url.pathname !== '/api/v1/metrics/track')
        return route.fulfill({ status: 400, json: { error: 'Fixture no writes' } });
      return route.fulfill({ json: { items: [], counts: {}, notifications: [], features: {} } });
    });
    await page.goto('/admin-audit');
    await expect(page.getByRole('cell', { name: /staff@example\.invalid/ })).toBeVisible();
    if (partner)
      await expect(
        page.getByRole('cell', { name: /Balance before: 0.*Balance after: 25/ })
      ).toBeVisible();
    else await expect(page.getByText('Pending → Rejected', { exact: true })).toBeVisible();
    expect(detailReads).toBe(0);
    await expect(page.getByText(reason, { exact: true })).toHaveCount(0);
    await page.locator('#actorFilter').selectOption('id:staff-fixture');
    await page.locator('#actionFilter').selectOption(action);
    await page.locator('#targetTypeFilter').selectOption(targetType);
    await page.locator('#targetIdFilter').fill(targetId);
    await page.locator('#targetIdFilter').press('Tab');
    await expect
      .poll(() => queries.at(-1))
      .toMatchObject({
        adminId: 'staff-fixture',
        action,
        targetType,
        targetId,
        page: '1',
        limit: '100',
      });
    const reasonButton = page.getByRole('button', {
      name: partner
        ? 'View reason for Partner credits adjusted'
        : 'View reason for Review rejected',
    });
    await reasonButton.click();
    const dialog = page.getByRole('dialog', { name: 'Audit entry' });
    await expect(dialog.getByText(reason, { exact: true })).toBeVisible();
    expect(detailReads).toBe(1);
    if (partner) {
      await expect(dialog.getByText('Balance before', { exact: true })).toBeVisible();
      await expect(dialog.getByText('0 points', { exact: true })).toBeVisible();
      await expect(dialog.getByText('Balance after', { exact: true })).toBeVisible();
      await expect(dialog.getByText('25 points', { exact: true })).toHaveCount(2);
    }
    expect(
      await dialog.evaluate(node => {
        const r = node.getBoundingClientRect();
        return (
          r.left >= 0 &&
          r.right <= window.innerWidth &&
          r.top >= 0 &&
          r.bottom <= window.innerHeight + 1
        );
      })
    ).toBe(true);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expect(reasonButton).toBeFocused();
    await expect(page.getByText(reason, { exact: true })).toHaveCount(0);
    const downloaded = page.waitForEvent('download');
    await page.locator('#exportAuditBtn').click();
    await downloaded;
    expect(exportQuery).toEqual({
      adminId: 'staff-fixture',
      action,
      targetType,
      targetId,
      format: 'csv',
    });
    expect(detailReads).toBe(1);
  });
}
