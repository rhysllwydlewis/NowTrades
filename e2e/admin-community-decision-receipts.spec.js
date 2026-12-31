import { test, expect } from '@playwright/test';
const origin = 'https://community-decision-fixture.test';
const scripts = ['/assets/js/community/core.js', '/assets/js/community/admin.js'];
const revision = '2026-12-01T10:00:00.000Z';

for (const width of [320, 1440]) {
  test(`community decisions require a matching receipt and reviewed version at ${width}px`, async ({
    page,
  }) => {
    const report = {
      id: 'report-fixture',
      priority: 'normal',
      status: 'open',
      reasonLabel: 'Synthetic report',
      snapshot: { body: 'Inert report context' },
      createdAt: revision,
      updatedAt: revision,
    };
    const held = {
      id: 'held-fixture',
      kind: 'discussion',
      title: 'Synthetic held content',
      excerpt: 'Inert context',
      author: { displayName: 'Fixture author' },
      riskScore: 0,
      riskSignals: [],
      state: 'quarantined',
      createdAt: revision,
      updatedAt: revision,
    };
    let reportDone = false;
    let heldDone = false;
    let reportAttempts = 0;
    let heldAttempts = 0;
    await page.setViewportSize({ width, height: 850 });
    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/admin-community')
        return route.fulfill({ path: 'public/admin-community.html', contentType: 'text/html' });
      if (
        scripts.includes(url.pathname) ||
        (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
      )
        return route.fulfill({ path: `public${url.pathname}` });
      if (url.pathname.endsWith('.js'))
        return route.fulfill({ body: '', contentType: 'application/javascript' });
      if (url.pathname.endsWith('/auth/me'))
        return route.fulfill({ json: { user: { id: 'fixture-moderator', role: 'admin' } } });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'fixture-csrf' } });
      if (url.pathname === '/api/v1/admin/community/reports') {
        const status = url.searchParams.get('status');
        const rows = !reportDone && ['open', 'pending'].includes(status) ? [report] : [];
        return route.fulfill({
          json: {
            reports: rows,
            status,
            pagination: { page: 1, limit: 20, total: rows.length, totalPages: 1 },
          },
        });
      }
      if (
        url.pathname === '/api/v1/admin/community/reports/report-fixture' &&
        req.method() === 'PATCH'
      ) {
        expect(req.postDataJSON()).toEqual({ status: 'actioned', expectedUpdatedAt: revision });
        reportAttempts++;
        if (reportAttempts === 1) return route.fulfill({ json: { ok: true } });
        reportDone = true;
        return route.fulfill({
          json: { report: { id: report.id, status: 'actioned' }, changed: true },
        });
      }
      if (url.pathname === '/api/v1/admin/community/content') {
        const type = url.searchParams.get('type');
        const rows = !heldDone && ['discussion', 'all'].includes(type) ? [held] : [];
        return route.fulfill({
          json: {
            items: rows,
            type,
            state: 'quarantined',
            pagination: { page: 1, limit: 20, total: rows.length, totalPages: 1 },
          },
        });
      }
      if (
        url.pathname === '/api/v1/admin/community/content/discussion/held-fixture/action' &&
        req.method() === 'POST'
      ) {
        expect(req.postDataJSON()).toEqual({ action: 'approve', expectedUpdatedAt: revision });
        heldAttempts++;
        if (heldAttempts === 1)
          return route.fulfill({
            json: { applied: 'approve', state: 'quarantined', changed: true },
          });
        heldDone = true;
        return route.fulfill({ json: { applied: 'approve', state: 'published', changed: true } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(`${origin}/admin-community#reports`);
    const uphold = page.getByRole('button', { name: 'Uphold' });
    await uphold.click();
    await expect(page.locator('#efc-live')).toContainText('Report decision was not confirmed');
    await expect(page.getByText('Inert report context')).toBeVisible();
    await uphold.click();
    await expect(page.locator('#efc-live')).toHaveText('Report decision recorded.');
    await expect(uphold).toHaveCount(0);
    await page.getByRole('tab', { name: 'Content' }).click();
    const approve = page.getByRole('button', { name: 'Approve', exact: true });
    await approve.click();
    await expect(page.locator('#efc-live')).toContainText('Content decision was not confirmed');
    await expect(page.getByText('Synthetic held content')).toBeVisible();
    await approve.click();
    await expect(page.locator('#efc-live')).toHaveText('Decision applied.');
    await expect(approve).toHaveCount(0);
    expect(reportAttempts).toBe(2);
    expect(heldAttempts).toBe(2);
  });
}
