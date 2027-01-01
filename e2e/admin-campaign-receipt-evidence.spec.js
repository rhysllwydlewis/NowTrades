import { test, expect } from '@playwright/test';

const origin = 'https://admin-campaign-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-campaigns-init.js',
  '/assets/js/pages/admin-campaigns-automation-init.js',
  '/assets/js/pages/admin-emails-init.js',
];

test('campaign and automatic run show provider evidence instead of claimed delivery', async ({
  page,
}) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-emails')
      return route.fulfill({ contentType: 'text/html', path: 'public/admin-emails.html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/campaigns/test')
      return route.fulfill({
        json: {
          ok: false,
          outcome: 'suppressed',
          message:
            'Test email outcome: suppressed. Delivery not confirmed. Outbox metadata unavailable.',
        },
      });
    if (url.pathname === '/api/admin/campaigns/send')
      return route.fulfill({
        json: {
          ok: false,
          id: `manual:${route.request().postDataJSON().operationId}`,
          complete: true,
          accepted: 1,
          sent: 1,
          delivered: 0,
          skipped: 1,
          total: 2,
          pending: 0,
          claimed: 0,
          unknown: 0,
          queued: 0,
          suppressed: 0,
          failed: 0,
          outboxUnavailable: 0,
          outbox: 1,
          message:
            '1 accepted by provider, 1 outbox out of 2. Delivery requires callback evidence.',
        },
      });
    if (url.pathname === '/api/admin/campaigns/automation')
      return route.fulfill({
        json: {
          ok: true,
          automation: {
            enabled: false,
            lastRunAt: '2026-12-01T10:00:00Z',
            lastRunStats: { accepted: 0, outbox: 1 },
          },
        },
      });
    if (url.pathname.endsWith('/recipient-count')) return route.fulfill({ json: { total: 2 } });
    if (url.pathname.endsWith('/preview'))
      return route.fulfill({ json: { ok: true, html: '<p>Inert fixture preview</p>' } });
    return route.fulfill({ json: { items: [], summary: {}, pagination: { total: 0 } } });
  });
  await page.goto(`${origin}/admin-emails?tab=campaigns`);
  await expect(page.locator('#automationLastSent')).toContainText('0 accepted by provider');
  await expect(page.locator('#automationLastSent')).toContainText('1 outbox');
  await page.locator('#campaignSubject').fill('Fixture only');
  await page.locator('#campaignTitle').fill('Fixture title');
  await page.locator('#campaignTestEmail').fill('fixture@example.test');
  await page.locator('#campaignTestBtn').click();
  await expect(page.locator('#campaignStatus')).toContainText('suppressed');
  await expect(page.locator('#campaignStatus')).toContainText('Outbox metadata unavailable');
  await expect(page.locator('#campaignStatus')).not.toHaveClass(/success/);
  await page.locator('#campaignSendBtn').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Send campaign', exact: true })
    .click();
  await expect(page.locator('#campaignStatus')).toContainText('1 accepted by provider');
  await expect(page.locator('#campaignStatus')).not.toContainText('delivered');
  await expect(page.locator('#campaignStatus')).not.toHaveClass(/success/);
});

test('unconfirmed recurring pause restores last known schedule before confirmed save', async ({
  page,
}) => {
  let confirmed = false;
  const config = {
    enabled: true,
    cadence: 'weekly',
    dayOfWeek: 1,
    subject: 'Fixture',
    bodyHtml: '<p>Fixture</p>',
  };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-emails')
      return route.fulfill({ contentType: 'text/html', path: 'public/admin-emails.html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/campaigns/automation') {
      if (route.request().method() === 'PUT') {
        return confirmed
          ? route.fulfill({ json: { ok: true, automation: { ...config, enabled: false } } })
          : route.fulfill({ status: 500, json: { ok: false, error: 'Settings not confirmed.' } });
      }
      return route.fulfill({
        json: {
          ok: true,
          automation: config,
          latestRun: {
            id: 'newsletter:2026-12-31',
            accepted: 1,
            pending: 2,
            unknown: 1,
            suppressed: 0,
            failed: 0,
            queued: 0,
            outbox: 0,
          },
          priorIncompleteRuns: [{ id: 'newsletter:2026-12-24', pending: 3, unknown: 1 }],
        },
      });
    }
    return route.fulfill({ json: { items: [], summary: {}, pagination: { total: 0 } } });
  });
  await page.goto(`${origin}/admin-emails?tab=campaigns`);
  const enabled = page.locator('#automationEnabled');
  const save = page.locator('#automationSaveBtn');
  await expect(enabled).toBeChecked();
  await expect(page.locator('#automationLastSent')).toContainText('2 pending, 1 unconfirmed');
  await expect(page.locator('#automationLastSent')).toContainText(
    'newsletter:2026-12-24 (3 pending, 1 unconfirmed)'
  );
  await enabled.uncheck();
  await save.click();
  await expect(page.locator('#automationStatus')).toContainText(
    'Last confirmed schedule: enabled.'
  );
  await expect(enabled).toBeChecked();
  confirmed = true;
  await enabled.uncheck();
  await save.click();
  await expect(page.locator('#automationStatus')).toContainText('Automation settings saved');
  await expect(enabled).not.toBeChecked();
  await expect(page.locator('#automationLastSent')).toContainText('2 pending, 1 unconfirmed');
  await expect(page.locator('#automationLastSent')).toContainText(
    'newsletter:2026-12-24 (3 pending, 1 unconfirmed)'
  );
});

test('unknown recurring settings prevent false paused state until explicit readback', async ({
  page,
}) => {
  const responses = [
    { ok: true },
    { ok: true, automation: [] },
    { ok: true, automation: {} },
    { ok: true, automation: false },
    { ok: true, automation: '' },
    { ok: true, automation: { enabled: 'false' } },
    { ok: true, automation: null },
  ];
  let read = 0;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-emails')
      return route.fulfill({ contentType: 'text/html', path: 'public/admin-emails.html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/campaigns/automation') {
      expect(route.request().method()).toBe('GET');
      return route.fulfill({ json: responses[Math.min(read++, responses.length - 1)] });
    }
    return route.fulfill({ json: { items: [], summary: {}, pagination: { total: 0 } } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/admin-emails?tab=campaigns`);
  const enabled = page.locator('#automationEnabled');
  const save = page.locator('#automationSaveBtn');
  const retry = page.getByRole('button', { name: 'Retry loading settings' });
  await expect(page.locator('#automationStatus')).toContainText('Current schedule unknown');
  await expect(enabled).toBeDisabled();
  expect(await enabled.evaluate(input => input.indeterminate)).toBe(true);
  await expect(save).toBeDisabled();
  for (let index = 1; index < responses.length - 1; index += 1) {
    await retry.click();
    await expect.poll(() => read).toBe(index + 1);
    await expect(retry).toBeEnabled();
    await expect(page.locator('#automationStatus')).toContainText('Current schedule unknown');
    await expect(enabled).toBeDisabled();
    await expect(save).toBeDisabled();
  }
  await retry.click();
  await expect(enabled).toBeEnabled();
  await expect(enabled).not.toBeChecked();
  expect(await enabled.evaluate(input => input.indeterminate)).toBe(false);
  await expect(enabled).toBeFocused();
  await expect(save).toBeEnabled();
  await expect(retry).toBeHidden();
  await expect(page.locator('#automationStatus')).toHaveText('');
  await expect(page.locator('#automationLastSent')).toContainText('No automated run recorded yet.');
  expect(read).toBe(responses.length);
});

test('interrupted campaign resumes the same durable reference after reload', async ({ page }) => {
  let reference;
  const payloads = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-emails') {
      return route.fulfill({ contentType: 'text/html', path: 'public/admin-emails.html' });
    }
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    ) {
      return route.fulfill({ path: `public${url.pathname}` });
    }
    if (url.pathname === '/api/admin/campaigns/send') {
      const payload = route.request().postDataJSON();
      payloads.push(payload);
      if (!reference) {
        reference = payload.operationId;
        return route.fulfill({
          status: 503,
          json: { ok: false, error: 'Campaign progress unconfirmed.' },
        });
      }
      return route.fulfill({
        json: {
          id: `manual:${reference}`,
          ok: false,
          complete: false,
          total: 2,
          accepted: 1,
          sent: 1,
          delivered: 0,
          skipped: 1,
          pending: 0,
          unknown: 1,
          queued: 0,
          suppressed: 0,
          outbox: 0,
          failed: 0,
          outboxUnavailable: 0,
          claimed: 1,
          message:
            '1 accepted by provider, 1 unconfirmed. Unconfirmed dispatches will not be resent.',
        },
      });
    }
    if (url.pathname === `/api/admin/campaigns/runs/${reference}`) {
      return route.fulfill({
        json: {
          id: `manual:${reference}`,
          ok: false,
          complete: false,
          total: 2,
          accepted: 0,
          sent: 0,
          delivered: 0,
          skipped: 2,
          pending: 1,
          unknown: 1,
          queued: 0,
          suppressed: 0,
          outbox: 0,
          failed: 0,
          outboxUnavailable: 0,
          claimed: 1,
          message: '1 pending, 1 unconfirmed.',
        },
      });
    }
    if (url.pathname === '/api/admin/campaigns/automation') {
      return route.fulfill({ json: { ok: true, automation: null } });
    }
    return route.fulfill({ json: { items: [], summary: {}, pagination: { total: 0 }, total: 2 } });
  });
  await page.goto(`${origin}/admin-emails?tab=campaigns`);
  await page.locator('#campaignSubject').fill('Synthetic fixture');
  await page.locator('#campaignTitle').fill('Fixture title');
  await page.locator('#campaignSendBtn').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Send campaign', exact: true })
    .click();
  await expect(page.locator('#campaignStatus')).toContainText('Campaign progress unconfirmed.');
  await page.reload();
  await expect(page.locator('#campaignStatus')).toContainText('1 pending, 1 unconfirmed.');
  await expect(page.locator('#campaignSendBtn')).toHaveText('Resume campaign');
  await page.locator('#campaignSendBtn').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Resume campaign', exact: true })
    .click();
  await expect(page.locator('#campaignStatus')).toContainText(
    'Unconfirmed dispatches will not be resent.'
  );
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual({ operationId: payloads[0].operationId, resume: true });
});

test('malformed and terminal-unknown receipts retain the original reference until explicitly cleared', async ({
  page,
}) => {
  let reference;
  let attempts = 0;
  const unknownReceipt = () => ({
    id: `manual:${reference}`,
    ok: false,
    complete: true,
    total: 1,
    accepted: 0,
    sent: 0,
    delivered: 0,
    skipped: 1,
    queued: 0,
    suppressed: 0,
    outbox: 0,
    failed: 0,
    unknown: 1,
    pending: 0,
    claimed: 0,
    outboxUnavailable: 0,
    message: '1 unconfirmed out of 1; no automatic resend.',
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-emails') {
      return route.fulfill({ contentType: 'text/html', path: 'public/admin-emails.html' });
    }
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    ) {
      return route.fulfill({ path: `public${url.pathname}` });
    }
    if (url.pathname === '/api/admin/campaigns/send') {
      attempts++;
      const payload = route.request().postDataJSON();
      reference ||= payload.operationId;
      expect(payload.operationId).toBe(reference);
      return route.fulfill({
        json:
          attempts === 1
            ? { ...unknownReceipt(), accepted: 5, ok: true, message: 'Saved successfully' }
            : unknownReceipt(),
      });
    }
    if (url.pathname === `/api/admin/campaigns/runs/${reference}`) {
      return route.fulfill({ json: unknownReceipt() });
    }
    if (url.pathname === '/api/admin/campaigns/automation') {
      return route.fulfill({ json: { ok: true, automation: null } });
    }
    return route.fulfill({ json: { items: [], summary: {}, pagination: { total: 0 }, total: 1 } });
  });
  await page.goto(`${origin}/admin-emails?tab=campaigns`);
  await page.locator('#campaignSubject').fill('Synthetic fixture');
  await page.locator('#campaignTitle').fill('Fixture title');
  await page.locator('#campaignSendBtn').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Send campaign', exact: true })
    .click();
  await expect(page.locator('#campaignStatus')).toContainText('Campaign receipt unconfirmed.');
  await expect(page.locator('#campaignRunReference')).toHaveValue(reference);
  await page.locator('#campaignSendBtn').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Resume campaign', exact: true })
    .click();
  await expect(page.locator('#campaignStatus')).toContainText('1 unconfirmed out of 1');
  await page.reload();
  await expect(page.locator('#campaignStatus')).toContainText('1 unconfirmed out of 1');
  await expect(page.locator('#campaignRunReference')).toHaveValue(reference);
  await expect(page.locator('#campaignSendBtn')).toHaveText('Resume campaign');
  await page.locator('#campaignNewBtn').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Start separate campaign', exact: true })
    .click();
  await expect(page.locator('#campaignRunReference')).toHaveValue('');
  await expect(page.locator('#campaignSendBtn')).toHaveText('Send campaign');
  expect(attempts).toBe(2);
});
