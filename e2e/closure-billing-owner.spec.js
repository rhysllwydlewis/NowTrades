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
    return route.fulfill({ json: { state: 'confirmed' } });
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
