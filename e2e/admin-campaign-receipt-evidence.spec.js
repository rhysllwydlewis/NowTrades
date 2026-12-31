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
          automation: {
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
