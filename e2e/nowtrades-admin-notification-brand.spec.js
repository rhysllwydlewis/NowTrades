import { expect, test } from '@playwright/test';
import {
  cleanupBackendFixtures,
  createRunId,
  E2E_HEADERS,
  loginAs,
  postWithCsrf,
  seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test('a saved trade approval and suspension use the NowTrades mail copy @backend', async ({
  page,
  context,
  baseURL,
  request,
}) => {
  test.skip(
    process.env.E2E_MODE !== 'full' || process.env.NOWTRADES_LOCAL_ACCEPTANCE !== 'true',
    'Requires isolated PostgreSQL and the local-only mailbox'
  );
  const runId = createRunId('nt-brand-trade-mail');
  try {
    const { users, pendingSupplier } = await seedBackendFixtures(request, runId, {
      supplierTrade: true,
    });
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
    ]);
    await page.route(
      url => url.origin !== new URL(baseURL).origin,
      route => route.abort()
    );
    await loginAs(page, users.admin);
    await page.goto('/admin-suppliers?verification=awaiting');

    const since = Date.now();
    async function checkLocalMail(subject, ctaPath) {
      let captured;
      await expect
        .poll(async () => {
          const mail = await request.get(
            `/__e2e/mail?to=${encodeURIComponent(users.pendingSupplier.email)}&since=${since}`,
            { headers: E2E_HEADERS }
          );
          if (!mail.ok()) {
            return null;
          }
          captured = await mail.json();
          return captured.subject;
        })
        .toBe(subject);
      expect(captured.to).toBe(users.pendingSupplier.email);
      expect(captured.text).toContain('NowTrades');
      expect(captured.text).toContain(ctaPath);
      expect(captured.html).toContain(`${ctaPath}"`);
      expect(captured.subject + captured.text + captured.html).not.toMatch(/event[ -]?flow/i);
    }

    const row = page.getByRole('row').filter({ hasText: pendingSupplier.name });
    await row.getByRole('button', { name: /Approve/ }).click();
    const approval = page.waitForResponse(
      response =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith(`/suppliers/${pendingSupplier.id}/approve`)
    );
    await page
      .getByRole('dialog', { name: 'Approve Supplier' })
      .getByRole('button', {
        name: 'Approve',
        exact: true,
      })
      .click();
    expect((await approval).ok()).toBe(true);
    await checkLocalMail(
      'Your NowTrades trade business profile has been approved',
      '/dashboard/supplier'
    );

    const suspension = await postWithCsrf(
      page,
      `/api/v1/admin/suppliers/${encodeURIComponent(pendingSupplier.id)}/suspend`,
      { reason: 'Synthetic fixture status note' }
    );
    expect(suspension.ok()).toBe(true);
    await checkLocalMail('Your NowTrades trade business profile has been suspended', '/support');
  } finally {
    await cleanupBackendFixtures(request, runId);
  }
});
