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
          accepted: 1,
          total: 2,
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
      return route.fulfill({ json: { html: '<p>Inert fixture preview</p>' } });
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
      return route.fulfill({ json: { ok: true, automation: config } });
    }
    return route.fulfill({ json: { items: [], summary: {}, pagination: { total: 0 } } });
  });
  await page.goto(`${origin}/admin-emails?tab=campaigns`);
  const enabled = page.locator('#automationEnabled');
  const save = page.locator('#automationSaveBtn');
  await expect(enabled).toBeChecked();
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
