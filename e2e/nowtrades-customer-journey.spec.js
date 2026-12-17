import { test, expect } from '@playwright/test';
import {
  cleanupBackendFixtures,
  createRunId,
  E2E_HEADERS,
  loginAs,
  postWithCsrf,
  seedBackendFixtures,
} from './helpers/backend-fixtures.js';

const quoteNotes = 'Replace kitchen tap and isolate the supply.';
const followUp = 'Can you inspect the kitchen tap before quoting?';
const projectName = 'Kitchen tap replacement';

async function privatePage(page, baseURL, user, width = 390) {
  const origin = new URL(baseURL).origin;
  await page
    .context()
    .addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  await page.setViewportSize({ width, height: 844 });
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(12000);
  await loginAs(page, user);
}

function postedPath(page, expression) {
  return page.waitForResponse(
    response =>
      response.request().method() === 'POST' && expression.test(new URL(response.url()).pathname),
    { timeout: 10000 }
  );
}

async function loadPlans(page) {
  const response = await page.request.get('/api/v1/me/plans', { timeout: 8000 });
  expect(response.status()).toBe(200);
  return (await response.json()).plans;
}

async function makePlan(page, name) {
  const response = await postWithCsrf(page, '/api/v1/me/plans', { name, eventType: 'Plumbing' });
  expect(response.ok()).toBe(true);
  return (await response.json()).plan.id;
}

async function requestTradeQuote(page, data) {
  // Only the directory preview ranking is controlled. The selected trade,
  // quote writes and both role sessions are real disposable database records.
  await page.route(/\/api\/v2\/search\/suppliers\?/, route =>
    route.fulfill({
      json: {
        data: {
          results: [
            {
              id: data.supplier.id,
              name: data.supplier.name,
              category: 'Plumbing',
              ownerUserId: data.users.supplier.id,
              publicProfilePath: data.supplier.path,
              approved: true,
            },
          ],
        },
      },
    })
  );
  await page.goto('/');
  await page
    .locator('#nt-featured article')
    .filter({ hasText: data.supplier.name })
    .getByRole('button', { name: 'Request a quote' })
    .click();
  await page.locator('#quote-name').fill('Synthetic Journey Customer');
  await page.locator('#quote-email').fill(data.users.customer.email);
  await page.locator('#quote-event-type').selectOption('Repair');
  await page.locator('#quote-location').fill('Cardiff');
  await page.locator('#quote-budget').selectOption('Flexible');
  await page.locator('#quote-notes').fill(quoteNotes);
  const saved = postedPath(page, /^\/api\/v1\/quote-requests$/);
  await page.locator('#quote-submit-btn').click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  const { data: accepted } = await response.json();
  expect(accepted.quoteRequestId).toBeTruthy();
  await page.getByRole('link', { name: 'View your quote requests' }).click();
  return accepted.quoteRequestId;
}

async function sendProfileMessage(page, supplierName) {
  await expect(
    page.getByRole('heading', { name: supplierName, exact: true }).first()
  ).toBeVisible();
  await page.locator('#btn-enquiry').click();
  const composer = page.getByRole('dialog', { name: 'New Message' });
  const send = composer.getByRole('button', { name: 'Send Message' });
  await composer.getByRole('textbox', { name: 'Message' }).fill('');
  await expect(send).toBeDisabled();
  await composer.getByRole('textbox', { name: 'Message' }).fill(followUp);
  const posted = postedPath(page, /^\/api\/v4\/messenger\/conversations\/[^/]+\/messages$/);
  await send.click();
  const response = await posted;
  expect(response.ok()).toBe(true);
  await expect(page).toHaveURL(/\/messenger\/\?conversation=/);
  const url = new URL(page.url());
  return {
    inbox: url.pathname + url.search,
    messageApi: new URL(response.url()).pathname,
  };
}

test.describe('Customer quote, project and planning handoffs @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Uses disposable customer and trade records');

  test('mobile owned quote links to the same trade conversation and a project the customer can reopen', async ({
    page,
    browser,
    baseURL,
    request,
  }) => {
    test.setTimeout(65000);
    const runId = createRunId('customer-handoff');
    const tradeContext = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
    try {
      const fixture = await seedBackendFixtures(request, runId, { supplierTrade: true });
      await privatePage(page, baseURL, fixture.users.customer);
      const quoteId = await requestTradeQuote(page, fixture);
      await expect(page).toHaveURL(/\/dashboard\/customer/);
      const quoteHistory = page.locator('#customer-quotes');
      await expect(quoteHistory).toContainText(quoteNotes);
      await quoteHistory
        .getByRole('link', {
          name: `View ${fixture.supplier.name} and message`,
          exact: true,
        })
        .click();
      const thread = await sendProfileMessage(page, fixture.supplier.name);

      const recipient = await tradeContext.newPage();
      await privatePage(recipient, baseURL, fixture.users.supplier, 1440);
      const received = await recipient.request.get(thread.messageApi, { timeout: 8000 });
      expect(received.status()).toBe(200);
      const { messages } = await received.json();
      expect(messages.map(message => message.content)).toEqual([followUp]);
      await recipient.goto(thread.inbox);
      await expect(recipient.getByText(followUp, { exact: true })).toBeVisible();

      await page.goto('/dashboard/customer');
      await expect(quoteHistory).toContainText(quoteNotes);
      await quoteHistory.getByRole('link', { name: 'Plan this work', exact: true }).click();
      await expect(page).toHaveURL(/\/start\?quote=/);
      expect(new URL(page.url()).searchParams.get('quote')).toBe(quoteId);
      await expect(page.locator('#nt-location')).toHaveValue('Cardiff');
      await expect(page.locator('#nt-notes')).toHaveValue(quoteNotes);
      await page.locator('#nt-name').fill(projectName);
      const created = postedPath(page, /^\/api\/v1\/me\/plans$/);
      await page.getByRole('button', { name: 'Save project' }).click();
      expect((await created).ok()).toBe(true);
      await expect(page).toHaveURL(/\/dashboard\/customer/);
      const plans = await loadPlans(page);
      expect(plans.filter(plan => plan.name === projectName)).toHaveLength(1);
      const saved = plans.find(plan => plan.name === projectName);
      expect(saved).toMatchObject({ name: projectName, location: 'Cardiff', notes: quoteNotes });

      await page.reload();
      await page.getByRole('button', { name: `Edit ${projectName}`, exact: true }).click();
      const edit = page.getByRole('dialog');
      await expect(edit).toBeVisible();
      await expect(edit.getByRole('textbox', { name: /^(Plan|Project) name$/i })).toHaveValue(
        projectName
      );
      await expect(edit.getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue(
        quoteNotes
      );
    } finally {
      try {
        await tradeContext.close();
      } finally {
        await cleanupBackendFixtures(request, runId);
      }
    }
  });

  test('mobile project budget and schedule retry safely and reopen independently of another project', async ({
    page,
    browser,
    baseURL,
    request,
  }) => {
    test.setTimeout(60000);
    const runId = createRunId('customer-budget-schedule');
    const fresh = await browser.newContext({ baseURL, extraHTTPHeaders: E2E_HEADERS });
    try {
      const fixture = await seedBackendFixtures(request, runId);
      await privatePage(page, baseURL, fixture.users.customer);
      const active = await makePlan(page, 'Budget and schedule fixture');
      const unrelated = await makePlan(page, 'Unrelated fixture');
      const budgetApi = `/api/me/plans/${encodeURIComponent(active)}/budget`;
      const budgetPage = `/budget?plan=${encodeURIComponent(active)}`;
      const schedulePage = `/timeline?plan=${encodeURIComponent(active)}`;
      let writes = 0;
      await page.route(
        url => url.pathname === budgetApi,
        route => {
          if (route.request().method() !== 'POST') {
            return route.continue();
          }
          writes += 1;
          return writes === 1
            ? route.fulfill({
                status: 503,
                json: { error: 'Budget service temporarily unavailable.' },
              })
            : route.continue();
        }
      );
      await page.goto(budgetPage);
      await expect(page.getByRole('heading', { name: 'Start your budget' })).toBeVisible();
      await page.getByRole('button', { name: 'Add your first item' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add item' });
      const save = dialog.getByRole('button', { name: 'Save item' });
      await save.click();
      await expect(dialog.locator('#bp-f-item')).toBeFocused();
      expect(writes).toBe(0);
      await dialog.getByRole('textbox', { name: 'Item', exact: true }).fill('Isolation valve');
      await dialog.locator('#bp-f-estimated').fill('45.50');
      await save.click();
      await expect(dialog.getByRole('alert')).toHaveText('Budget service temporarily unavailable.');
      await expect(dialog.locator('#bp-f-estimated')).toHaveValue('45.50');
      await save.click();
      await expect(dialog).not.toBeVisible();
      await expect(page.getByText('Isolation valve', { exact: true })).toBeVisible();
      expect(writes).toBe(2);

      await page.goto(schedulePage);
      await expect(page.locator('#schedule-project')).toHaveValue(active);
      await page.locator('#add-timeline-event').click();
      await page.locator('#event-title').fill('Confirm isolation valve measurements');
      await page.locator('#event-time').fill('2027-02-01T09:30');
      await page.locator('#event-category').selectOption('inspection');
      await page.locator('#event-form [type=submit]').click();
      await expect(page.locator('#schedule-status')).toHaveText('Schedule saved to project.');

      const reader = await fresh.newPage();
      await privatePage(reader, baseURL, fixture.users.customer);
      await reader.goto(budgetPage);
      await expect(reader.getByText('Isolation valve', { exact: true })).toBeVisible();
      await reader.goto(schedulePage);
      await expect(
        reader.getByText('Confirm isolation valve measurements', { exact: true })
      ).toBeVisible();
      const plans = await loadPlans(reader);
      expect(plans.find(plan => plan.id === active).budgetItems).toMatchObject([
        { item: 'Isolation valve', estimated: 45.5 },
      ]);
      expect(plans.find(plan => plan.id === active).timeline).toHaveLength(1);
      expect(plans.find(plan => plan.id === unrelated).budgetItems ?? []).toEqual([]);
      expect(plans.find(plan => plan.id === unrelated).timeline).toEqual([]);
    } finally {
      try {
        await fresh.close();
      } finally {
        await cleanupBackendFixtures(request, runId);
      }
    }
  });
});
