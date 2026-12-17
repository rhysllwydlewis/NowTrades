// Development-only QA: permit only the tooling this check imports.
/* eslint node/no-unpublished-require: ["error", {"allowModules": ["@playwright/test"]}] */
/** Browser UI contract against local synthetic data, not an authorisation or persistence test. */
'use strict';
const { chromium, expect } = require('@playwright/test');
const origin = `http://127.0.0.1:${Number(process.env.PORT || 4173)}`;
async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      viewport: { width: 390, height: 844 },
    });
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    ]);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    // The static server always emits the anonymous shell. Render its signed-in
    // counterpart using the production helper and the same synthetic identity as /me.
    const user = { id: 'fixture', role: 'admin' };
    const { getFile } = require('../../utils/template-renderer');
    const { content } = await getFile(
      require('node:path').resolve('public/public-calendar.html'),
      '/public-calendar.html',
      { user }
    );
    const analytics = [];
    const writes = [];
    const event = {
      id: 'demo-1',
      title: 'Example trade training',
      startDate: '2035-06-01T10:00:00Z',
      category: 'plumbing',
      eventType: 'Workshop',
      status: 'published',
    };
    await context.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) {
        return route.abort();
      }
      if (url.pathname === '/public-calendar') {
        return route.fulfill({ contentType: 'text/html', body: content });
      }
      if (url.pathname.startsWith('/api/v1/analytics/')) {
        analytics.push(url.pathname);
      }
      if (url.pathname === '/api/v1/auth/me') {
        return route.fulfill({ json: { user } });
      }
      if (url.pathname === '/api/v1/public-calendar/events/demo-1') {
        if (req.method() === 'PUT') {
          writes.push(req.postDataJSON());
        }
        return route.fulfill({ json: { event } });
      }
      if (url.pathname === '/api/v1/public-calendar/events') {
        if (req.method() === 'POST') {
          writes.push(req.postDataJSON());
        }
        return route.fulfill({ json: { event, events: [event], total: 1 } });
      }
      return route.continue();
    });
    const js = await page.request.get(`${origin}/socket.io/socket.io.min.js`);
    expect(js.status()).toBe(200);
    expect(js.headers()['content-type']).toContain('javascript');
    const subset = await page.request.get(
      `${origin}/api/v1/public-calendar/events?eventType=Workshop&category=Plumbing`
    );
    expect((await subset.json()).events.map(e => e.title)).toEqual(['Budget Planning Workshop']);
    await page.goto(`${origin}/public-calendar`);
    await page.locator('[data-action=edit][data-id="demo-1"]').click();
    await expect(page.locator('#pc-form-type')).toHaveValue('Workshop');
    await expect(page.locator('#pc-form-category')).toHaveValue('Plumbing');
    await page.locator('#pc-form-type').selectOption('Site Visit');
    await page.locator('#pc-modal-submit').click();
    await expect
      .poll(() => writes[0])
      .toMatchObject({ category: 'Plumbing', eventType: 'Site Visit' });
    await page.locator('#pc-add-event-btn').click();
    await page.locator('#pc-form-title').fill('Example training');
    await page.locator('#pc-form-start').fill('2035-06-02T10:00');
    await page.locator('#pc-form-category').selectOption('Electrical');
    await page.locator('#pc-form-type').selectOption('Training Course');
    await page.locator('#pc-modal-submit').click();
    await expect
      .poll(() => writes[1])
      .toMatchObject({ category: 'Electrical', eventType: 'Training Course' });
    await page.goto(`${origin}/payment-cancel?session_id=test-only&plan=pro`);
    await expect(page.locator('.action-buttons a[href*="checkout"]')).toHaveAttribute(
      'href',
      '/checkout?plan=pro'
    );
    expect(analytics).toEqual([]);
    console.log(
      'PASS Socket.IO JS, combined calendar filter, mobile edit and create payloads, retry link and declined analytics'
    );
  } finally {
    await browser.close();
  }
}
run();
