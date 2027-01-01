import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test('owner review presents pending, confirmed and unavailable states without submitting a provider cancellation', async ({
  page,
}) => {
  const publicDir = path.resolve(__dirname, '../public');
  const url = 'http://127.0.0.1:4173';
  const html = fs.readFileSync(path.join(publicDir, 'admin-analytics.html'), 'utf8');
  const panel = html.match(/<section class="card" id="closure-billing"[\s\S]*?<\/section>/)[0];
  const fixture = {
    id: '30000000-0000-4000-8000-000000000003',
    stripeSubscriptionId: 'sub_fixture',
    reason: 'provider_unavailable',
    requestedAt: new Date(Date.now() - 3 * 86400000).toISOString(),
    checkedAt: new Date(Date.now() - 3600000).toISOString(),
  };
  let rows = [fixture];
  let available = true;
  let reads = 0;
  let writes = 0;
  await page.route(`${url}/owner-billing-fixture`, route =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>Fixture</title>${panel}`,
    })
  );
  await page.route(`${url}/api/v2/admin/billing/closure-cases**`, route => {
    reads++;
    return route.fulfill({ status: available ? 200 : 503, json: { cases: rows, more: false } });
  });
  await page.goto(`${url}/owner-billing-fixture`);
  await page.addScriptTag({
    path: path.join(publicDir, 'assets/js/pages/closure-billing-review.js'),
  });
  await page.route(`${url}/api/v2/admin/billing/closure-cases/*/recheck`, route => {
    expect(new URL(route.request().url()).pathname).toBe(
      `/api/v2/admin/billing/closure-cases/${fixture.id}/recheck`
    );
    expect(route.request().method()).toBe('POST');
    writes++;
    rows = [];
    return route.fulfill({ json: { id: fixture.id, state: 'confirmed' } });
  });
  await page.evaluate(() => {
    window.AdminShared = {
      api: async (endpoint, method) => (await fetch(endpoint, { method })).json(),
    };
    window.AdminClosureBilling.start();
  });
  await expect(page.locator('#closure-billing-list')).toContainText('Provider check unavailable');
  await page.getByRole('button', { name: 'Recheck provider' }).click();
  await expect(page.getByRole('status')).toContainText('Provider confirmed billing ended');
  await expect(page.getByRole('button', { name: 'Refresh cases' })).toBeFocused();
  available = false;
  await page.getByRole('button', { name: 'Refresh cases' }).click();
  await expect(page.getByRole('status')).toContainText('Could not check billing cases');
  expect(reads).toBe(3);
  expect(writes).toBe(1);
});

test('owner retains the older billing queue page and sees age, check and human escalation evidence', async ({
  page,
}) => {
  const publicDir = path.resolve(__dirname, '../public');
  const url = 'http://127.0.0.1:4173';
  const html = fs.readFileSync(path.join(publicDir, 'admin-analytics.html'), 'utf8');
  const panel = html.match(/<section class="card" id="closure-billing"[\s\S]*?<\/section>/)[0];
  let rows = Array.from({ length: 51 }, (_, index) => ({
    id: `fixture-${index}`,
    stripeSubscriptionId: `sub_fixture_${index}`,
    state: 'pending',
    reason: 'provider_still_open',
    requestedAt: new Date(Date.now() - 3 * 86400000).toISOString(),
    checkedAt: null,
  }));
  const offsets = [];
  let confirmed = false;
  await page.route('**/*', async route => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin !== url) return route.abort();
    if (target.pathname === '/owner-billing-fixture')
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>Fixture</title>${panel}`,
      });
    if (target.pathname.endsWith('/closure-cases')) {
      const offset = Number(target.searchParams.get('offset'));
      offsets.push(offset);
      return route.fulfill({
        json: { cases: rows.slice(offset, offset + 50), more: rows.length > offset + 50 },
      });
    }
    if (target.pathname.endsWith('/fixture-50/recheck') && request.method() === 'POST') {
      const result = {
        ...rows[50],
        checkedAt: new Date().toISOString(),
        state: confirmed ? 'confirmed' : 'pending',
      };
      if (confirmed) rows = rows.filter(row => row.id !== result.id);
      else rows[50] = result;
      return route.fulfill({ json: result });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`${url}/owner-billing-fixture`);
  await page.addScriptTag({
    path: path.join(publicDir, 'assets/js/pages/closure-billing-review.js'),
  });
  await page.evaluate(() => {
    window.AdminShared = {
      api: async (endpoint, method) => (await fetch(endpoint, { method })).json(),
    };
    window.AdminClosureBilling.start();
  });
  await expect(page.getByRole('status')).toContainText('Showing 1–50');
  await expect(page.locator('#closure-billing')).toContainText('does not cancel or refund');
  await page.getByRole('button', { name: 'Next 50' }).click();
  const list = page.locator('#closure-billing-list');
  await expect(list).toContainText('sub_fixture_50');
  await expect(list).toContainText('3 days old');
  await expect(list).toContainText('Last checked: Not recorded');
  await page.getByRole('button', { name: 'Recheck provider' }).click();
  await expect(page.getByRole('status')).toContainText('Still pending');
  await expect(page.getByRole('status')).toContainText('Showing 51–51');
  await expect(list).not.toContainText('Last checked: Not recorded');
  await expect(page.getByRole('button', { name: 'Recheck provider' })).toBeFocused();
  await page.getByRole('button', { name: 'Refresh cases' }).click();
  await expect(page.getByRole('status')).toContainText('Showing 51–51');
  await page.getByRole('button', { name: 'Previous 50' }).click();
  await expect(page.getByRole('status')).toContainText('Showing 1–50');
  await page.getByRole('button', { name: 'Next 50' }).click();
  await expect(page.getByRole('status')).toContainText('Showing 51–51');
  confirmed = true;
  await page.getByRole('button', { name: 'Recheck provider' }).click();
  await expect(page.getByRole('status')).toContainText('Provider confirmed billing ended');
  await expect(page.getByRole('status')).toContainText('Showing 1–50');
  expect(offsets).toEqual([0, 50, 50, 50, 0, 50, 50, 0]);
});
