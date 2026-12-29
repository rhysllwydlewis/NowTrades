import { expect, test } from '@playwright/test';
import {
  cleanupBackendFixtures, createRunId, E2E_HEADERS, inspectBackendFixtures, loginAs, seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test.describe('Admin overview to moderation @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');

  async function prepareBrowser(page, context, baseURL) {
    await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
    await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
  }

  test('an admin opens the review queue and persists one synthetic moderation decision', async ({
    page, context, request, baseURL,
  }) => {
    const runId = createRunId('admin-review-decision');
    try {
      const fixtures = await seedBackendFixtures(request, runId, { supplierTrade: true });
      const id = fixtures.reviews.pendingId;
      const publicPath = `/api/suppliers/${encodeURIComponent(fixtures.supplier.id)}/reviews?sortBy=date`;
      const approvedIds = async () => {
        const response = await request.get(publicPath);
        expect(response.ok(), 'public reviews request').toBe(true);
        return (await response.json()).reviews.map(review => review.id).sort();
      };
      expect(await approvedIds()).toEqual([fixtures.reviews.approvedId]);

      await prepareBrowser(page, context, baseURL);
      await loginAs(page, fixtures.users.admin);
      await page.goto('/admin');
      await page.getByRole('link', { name: 'Review pending reviews' }).click();
      await expect(page).toHaveURL(new URL('/admin-moderation?tab=reviews', baseURL).href);
      await expect(page.getByRole('heading', { name: 'Moderation', exact: true })).toBeVisible();
      await expect(page.getByRole('tab', { name: /^Reviews/ })).toHaveAttribute('aria-selected', 'true');

      const queue = page.locator('#reviewQueue');
      const card = queue.locator(`[data-review-id="${id}"]`);
      await expect(card.getByText(`This review must remain hidden for ${runId}.`, { exact: true })).toBeVisible();
      await card.getByRole('button', { name: /dismiss report/i }).click();
      const confirm = page.getByRole('dialog', { name: 'Dismiss Report' });
      await confirm.getByRole('button', { name: 'Cancel' }).click();
      await expect(confirm).toHaveCount(0);
      await expect(card.getByRole('button', { name: /dismiss report/i })).toBeFocused();
      await expect(card).toBeVisible();
      expect(await approvedIds()).toEqual([fixtures.reviews.approvedId]);

      await card.getByRole('button', { name: /dismiss report/i }).click();
      const approval = page.waitForResponse(response =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === `/api/v2/admin/reviews/${encodeURIComponent(id)}/approve`
      );
      await expect(confirm).toHaveCount(1);
      await confirm.getByRole('button', { name: 'Confirm', exact: true }).click();
      const saved = await approval;
      expect(saved.ok(), await saved.text()).toBe(true);
      await expect(card).toHaveCount(0);

      const stored = await inspectBackendFixtures(request, runId);
      expect(stored.collections.reviews.find(review => review.id === id)).toMatchObject({
        id, approved: true, flagged: false, moderation: { state: 'approved' },
      });
      expect(await approvedIds()).toEqual([fixtures.reviews.approvedId, id].sort());

      const queueReload = page.waitForResponse(response =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/v2/admin/reviews/pending'
      );
      await page.reload();
      expect((await queueReload).ok()).toBe(true);
      await expect(card).toHaveCount(0);
      await page.getByRole('button', { name: /back to dashboard/i }).click();
      await expect(page).toHaveURL(new URL('/admin', baseURL).href);
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('a privacy enquiry reaches the admin queue and a reply is captured without mail delivery', async ({
    page, context, request, baseURL,
  }) => {
    const runId = createRunId('privacy-enquiry');
    try {
      const fixtures = await seedBackendFixtures(request, runId);
      const email = fixtures.users.customer.email;
      const subject = `Data Access Request ${runId}`;
      const message = `Synthetic privacy request ${runId}.`;
      const replyText = 'Thanks for contacting NowTrades.\nThis is a synthetic reply.';
      await prepareBrowser(page, context, baseURL);
      await page.goto('/data-rights');
      await page.locator('a[href^="/contact?subject=Data%20Access%20Request"]').click();
      const subjectField = page.getByLabel('Subject');
      await expect(subjectField).toHaveValue('Data Access Request');
      await subjectField.fill(subject);
      await page.getByLabel('Your name', { exact: true }).fill('Synthetic Contact');
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByLabel('Message', { exact: true }).fill(message);
      const verification = page.getByRole('checkbox', { name: /not a robot/i });
      await verification.click();
      await expect
        .poll(() => page.locator('altcha-widget').evaluate(widget => widget.getState?.()), {
          timeout: 15000,
        })
        .toBe('verified');
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect(page.locator('#contact-status')).toContainText('Thank you!');

      await loginAs(page, fixtures.users.customer);
      const privateQueue = await page.request.get('/api/admin/contact-enquiries');
      expect(privateQueue.status()).toBe(403);

      await loginAs(page, fixtures.users.admin);
      await page.goto('/admin-tickets?tab=contacts');
      const row = page.locator('#contactsContainer tbody tr').filter({ hasText: subject });
      await expect(row).toContainText(email);
      await row.getByRole('button', { name: 'Manage' }).click();
      const dialog = page.getByRole('dialog', { name: subject });
      await expect(dialog).toContainText(message);
      await dialog.locator('#contactReplyMessage').fill(replyText);
      const since = Date.now();
      const submissionReply = page.waitForResponse(response =>
        response.request().method() === 'POST' &&
        /^\/api\/admin\/contact-enquiries\/[^/]+\/reply$/.test(new URL(response.url()).pathname)
      );
      await dialog.getByRole('button', { name: 'Send Reply' }).click();
      const sent = await submissionReply;
      expect(sent.ok(), await sent.text()).toBe(true);
      expect(await sent.json()).toMatchObject({ reply: { message: replyText }, emailStatus: 'not_sent' });
      await expect(page.getByText('Reply saved, but no email was sent.', { exact: true })).toBeVisible();
      await expect(dialog).toHaveCount(0);

      const captured = await request.get(`/__e2e/mail?to=${encodeURIComponent(email)}&since=${since}`, {
        headers: E2E_HEADERS,
      });
      expect(captured.ok(), await captured.text()).toBe(true);
      const mail = await captured.json();
      expect(mail.subject).toBe(`Re: ${subject}`);
      expect(mail.text).toContain(replyText);
      expect(mail.html).toContain('Thanks for contacting NowTrades.<br>This is a synthetic reply.');
      expect(mail.html).toContain('Contact us again');

      await page.reload();
      await row.getByRole('button', { name: 'Manage' }).click();
      await expect(dialog).toContainText('This is a synthetic reply.');
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  test('a signed-in customer is redirected from the ordinary moderation page', async ({
    page, context, request, baseURL,
  }) => {
    const runId = createRunId('admin-customer-boundary');
    try {
      const fixtures = await seedBackendFixtures(request, runId);
      await prepareBrowser(page, context, baseURL);
      await loginAs(page, fixtures.users.customer);
      await page.goto('/admin-moderation?tab=reviews');
      await expect(page).toHaveURL(new URL('/auth?reason=forbidden&required=admin', baseURL).href);
      await expect(page.locator('#auth-intent-notice')).toContainText('Access denied');
      await expect(page.locator('#auth-intent-notice')).toContainText('admin account');
      await expect(page.locator('#login-status')).toContainText('Sign in with a different account');
      await expect(page).toHaveURL(new URL('/auth?reason=forbidden&required=admin', baseURL).href);
      await expect(page.getByRole('heading', { name: 'Moderation', exact: true })).toHaveCount(0);
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });
  test('dashboard entry redirects each current role before rendering any shell', async ({
    browser, request, baseURL,
  }) => {
    const runId = createRunId('dashboard-entry-roles');
    try {
      const fixtures = await seedBackendFixtures(request, runId);
      const legacyGuest = await request.get('/dashboard.html', { maxRedirects: 0 });
      expect(legacyGuest.status()).toBe(301);
      expect(legacyGuest.headers().location).toBe('/dashboard');
      const guest = await request.get('/dashboard', { maxRedirects: 0 });
      expect(guest.status()).toBe(302);
      expect(guest.headers().location).toBe('/auth?reason=unauthenticated&next=%2Fdashboard');
      for (const [role, destination] of [
        ['customer', '/dashboard/customer'],
        ['supplier', '/dashboard/supplier'],
        ['admin', '/admin'],
      ]) {
        const context = await browser.newContext({ baseURL });
        try {
          const page = await context.newPage();
          await loginAs(page, fixtures.users[role]);
          const legacy = await context.request.get('/dashboard.html', { maxRedirects: 0 });
          expect(legacy.status()).toBe(301);
          expect(legacy.headers().location).toBe('/dashboard');
          const response = await context.request.get('/dashboard', { maxRedirects: 0 });
          expect(response.status()).toBe(302);
          expect(response.headers().location).toBe(destination);
        } finally {
          await context.close();
        }
      }
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });

  for (const width of [320, 768]) {
    test(`review moderation cards keep readable content and reachable decisions at ${width}px`, async ({
      page, context, request, baseURL,
    }) => {
      const runId = createRunId('review-card-narrow');
      try {
        const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
        await prepareBrowser(page, context, baseURL);
        await page.setViewportSize({ width, height: 844 });
        await loginAs(page, fixture.users.admin);
        await page.goto('/admin-moderation?tab=reviews');
        const card = page.locator(`#reviewQueue [data-review-id="${fixture.reviews.pendingId}"]`);
        await expect(card).toBeVisible();
        const title = card.getByText('Pending moderation fixture', { exact: true });
        await expect(title).toBeVisible();
        const geometry = await title.evaluate(node => ({
          width: node.getBoundingClientRect().width,
          height: node.getBoundingClientRect().height,
        }));
        expect(geometry.width).toBeGreaterThan(100);
        expect(geometry.height).toBeLessThan(100);
        for (const label of ['Remove Review', /Dismiss Report/]) {
          const action = card.getByRole('button', { name: label });
          await expect(action).toBeVisible();
          const bounds = await action.boundingBox();
          expect(bounds.x).toBeGreaterThanOrEqual(0);
          expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
          expect(bounds.height).toBeGreaterThanOrEqual(44);
        }
        const dismiss = card.getByRole('button', { name: /Dismiss Report/ });
        await dismiss.focus();
        await expect(dismiss).toBeFocused();
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog', { name: 'Dismiss Report' });
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(card).toBeVisible();
      } finally {
        await cleanupBackendFixtures(request, runId);
      }
    });
  }

});
