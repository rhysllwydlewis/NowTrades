import { expect, test } from '@playwright/test';

const aliases = [
  ['/admin-campaigns.html', '/admin-emails', 'campaigns'],
  ['/admin/email-previews', '/admin-emails', 'templates'],
  ['/admin-external-contacts', '/admin-tickets', 'external'],
  ['/admin-cashout-requests.html', '/admin-partners', 'cashouts'],
  ['/admin-partner-campaign-report', '/admin-partners', 'report'],
  ['/admin-payments.html', '/admin-analytics', 'payments'],
  ['/admin-reviews', '/admin-moderation', 'reviews'],
  ['/admin-photos.html', '/admin-moderation', 'photos'],
  ['/admin-reports', '/admin-moderation', 'reports'],
  ['/admin-content-dates.html', '/admin-content', 'legalDates'],
];

for (const [alias, destination, tab] of aliases) {
  test(`${alias} opens canonical ${tab} tab and retains bookmark filters`, async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL).origin;
    const writes = [];
    await page
      .context()
      .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname.endsWith('/auth/me'))
        return route.fulfill({
          json: { user: { id: 'fixture-staff', role: 'admin', verified: true } },
        });
      if (url.pathname.endsWith('/csrf-token'))
        return route.fulfill({ json: { csrfToken: 'fixture' } });
      if (url.pathname.endsWith('/campaigns/preview') && request.method() === 'POST') {
        return route.fulfill({ json: { ok: true, html: '<p>Fixture preview</p>' } });
      }
      if (request.method() !== 'GET') {
        writes.push(url.pathname);
        return route.fulfill({ status: 400, json: { error: 'Fixture reads only' } });
      }
      return route.fulfill({
        json: {
          ok: true,
          items: [],
          templates: [],
          reports: [],
          reviews: [],
          tickets: [],
          partners: [],
          counts: {},
          summary: {},
          health: {},
          pagination: { total: 0, page: 1 },
          notifications: [],
        },
      });
    });
    const conflicting = tab === 'activity' ? 'templates' : 'activity';
    await page.goto(`${alias}?tab=${conflicting}&status=new&tab=unknown&request=fixture-123`);
    await expect.poll(() => new URL(page.url()).pathname).toBe(destination);
    const url = new URL(page.url());
    expect(url.searchParams.getAll('tab')).toEqual([tab]);
    expect(url.searchParams.get('status')).toBe('new');
    expect(url.searchParams.get('request')).toBe('fixture-123');
    const button = page.locator(`button[data-tab="${tab}"]`);
    if (destination === '/admin-content') {
      await expect(button).toHaveClass(/\bactive\b/);
      await expect(page.locator('#legalDates')).toBeVisible();
    } else {
      await expect(button).toHaveAttribute('aria-selected', 'true');
      const panel = await button.getAttribute('aria-controls');
      await expect(page.locator(`#${panel}`)).toBeVisible();
    }
    expect(writes).toEqual([]);
  });
}
