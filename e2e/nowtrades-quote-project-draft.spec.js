import { expect, test } from '@playwright/test';
import {
  cleanupBackendFixtures,
  createRunId,
  loginAs,
  postWithCsrf,
  seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test.describe('Planning from an owned quote @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');
  const runId = createRunId('quote-project');
  let fixtures;

  test.beforeAll(async ({ request }) => {
    fixtures = await seedBackendFixtures(request, runId, { supplierTrade: true });
  });
  test.afterAll(async ({ request }) => {
    await cleanupBackendFixtures(request, runId);
  });

  async function customerQuote(page, context, baseURL) {
    await context.addCookies([
      { name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL },
    ]);
    await loginAs(page, fixtures.users.customer);
    const result = await postWithCsrf(page, '/api/v1/quote-requests', {
      name: 'Synthetic Project Owner',
      email: fixtures.users.customer.email,
      eventType: 'Repair',
      location: 'Cardiff',
      budget: 'Flexible',
      notes: 'Replace kitchen tap & check valves.',
      suppliers: [{ supplierId: fixtures.supplier.id }],
    });
    expect(result.ok(), await result.text()).toBeTruthy();
    return (await result.json()).data.quoteRequestId;
  }

  test('quote details decode safely and the project form retains details after a save failure', async ({
    page,
    context,
    baseURL,
  }) => {
    const id = await customerQuote(page, context, baseURL);
    await page.goto(`/start?quote=${id}`);
    await expect(page.locator('#nt-project-source')).toContainText('Quote details added');
    await expect(page.locator('#nt-location')).toHaveValue('Cardiff');
    await expect(page.locator('#nt-type')).toHaveValue('Plumbing');
    await expect(page.locator('#nt-notes')).toHaveValue('Replace kitchen tap & check valves.');
    await expect(page.locator('#nt-name')).toBeEmpty();
    let failure = true;
    await page.route('**/api/v1/me/plans', route => {
      if (failure && route.request().method() === 'POST') {
        failure = false;
        return route.fulfill({ status: 503, json: { error: 'Temporary project save failure' } });
      }
      return route.continue();
    });
    await page.locator('#nt-name').fill('Synthetic kitchen repair');
    await page.locator('#nt-save-project').click();
    await expect(page.locator('#nt-project-status')).toHaveText('Temporary project save failure');
    await expect(page.locator('#nt-notes')).toHaveValue('Replace kitchen tap & check valves.');
    await page.locator('#nt-save-project').click();
    await expect(page).toHaveURL(/\/dashboard\/customer$/);
    const result = await page.request.get('/api/v1/me/plans');
    expect(result.ok()).toBeTruthy();
    const plans = (await result.json()).plans.filter(
      plan => plan.name === 'Synthetic kitchen repair'
    );
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      location: 'Cardiff',
      eventType: 'Plumbing',
      notes: 'Replace kitchen tap & check valves.',
    });
  });

  test('an existing draft takes precedence and an unavailable quote does not block the empty form', async ({
    page,
    context,
    baseURL,
  }) => {
    const id = await customerQuote(page, context, baseURL);
    await page.goto('/start');
    await page.evaluate(
      ({ quoteId, ownerId }) => {
        sessionStorage.setItem(
          'nowtrades-project-draft-v1',
          JSON.stringify({
            savedAt: Date.now(),
            ownerId,
            context: { quote: quoteId, packageId: null, supplierId: null },
            data: { name: 'Unfinished loft project', location: 'Newport', eventType: 'Roofing' },
          })
        );
      },
      { quoteId: id, ownerId: fixtures.users.customer.id }
    );
    await page.goto(`/start?quote=${id}`);
    await expect(page.locator('#nt-project-source')).toContainText(
      'unfinished project draft was restored'
    );
    await expect(page.locator('#nt-location')).toHaveValue('Newport');
    await expect(page.locator('#nt-type')).toHaveValue('Roofing');
    await page.evaluate(() => sessionStorage.removeItem('nowtrades-project-draft-v1'));
    await page.goto('/start?quote=qr_nonexistent_private_quote');
    await expect(page.locator('#nt-project-source')).toContainText(
      'Could not load the quote details'
    );
    await expect(page.locator('#nt-name')).toBeEmpty();
    await expect(page.locator('#nt-save-project')).toBeEnabled();
  });
});
