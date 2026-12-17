import { expect, test } from '@playwright/test';
import {
  cleanupBackendFixtures, createRunId, loginAs, postWithCsrf, seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test.describe('Trade dashboard work handoffs @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  async function rejectOptionalCookies(context, baseURL) {
    await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  }

  test('the mobile Quotes link reaches an owned enquiry and reconnect checks the same email intent', async ({
    page, browser, context, baseURL,
  }) => {
    const runId = createRunId('trade-quotes');
    const customer = await browser.newContext({ baseURL });
    try {
      const fixtures = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
      const customerPage = await customer.newPage();
      await loginAs(customerPage, fixtures.users.customer);
      const name = 'Synthetic kitchen customer';
      const notes = 'Please replace the kitchen tap and check the valves.';
      const submitted = await postWithCsrf(customerPage, '/api/v1/quote-requests', {
        name, email: fixtures.users.customer.email, eventType: 'Repair', location: 'Cardiff',
        budget: 'Flexible', notes, suppliers: [{ supplierId: fixtures.supplier.id }],
      });
      expect(submitted.ok(), await submitted.text()).toBe(true);
      await rejectOptionalCookies(context, baseURL);
      await loginAs(page, fixtures.users.supplier);
      await page.goto('/dashboard/supplier');
      await page.getByRole('link', { name: 'Quotes and enquiries' }).click();
      await expect(page).toHaveURL(/#sdh-enquiries$/);
      const region = page.getByRole('region', { name: 'Enquiries' });
      await expect(region).toBeVisible();
      await region.getByRole('button', { name: new RegExp(name, 'i') }).click();
      const drawer = page.getByRole('dialog', { name: 'All enquiries' });
      await expect(drawer.locator('#sdh-enquiries-detail').getByText(notes, { exact: true })).toBeVisible();
      const reply = drawer.getByRole('textbox', { name: new RegExp(name) });
      const message = 'I can inspect the loose tap this Friday.';
      const idPath = '**/api/supplier/enquiries/*/reply';
      const attempts = [];
      await page.route(idPath, async route => {
        // Simulate delivery acknowledgements, never send a provider email.
        const request = route.request();
        const body = request.postDataJSON();
        attempts.push({ url: request.url(), ...body });
        if (attempts.length === 1) {
          await route.abort('connectionreset');
          return;
        }
        if (attempts.length === 2) {
          await route.fulfill({ status: 409, json: { code: 'REPLY_IN_PROGRESS' } });
          return;
        }
        const existing = await page.request.get(request.url().replace(/\/reply$/, ''));
        expect(existing.ok(), await existing.text()).toBe(true);
        const { enquiry } = await existing.json();
        await route.fulfill({
          json: { enquiry: { ...enquiry, status: 'handled', replies: [{ message, sentAt: new Date().toISOString() }] } },
        });
      });
      await reply.fill(message);
      await drawer.getByRole('button', { name: 'Send reply' }).click();
      const replyStatus = drawer.locator('#sdh-enquiry-reply-status');
      await expect(replyStatus).toContainText(/could not confirm whether/i);
      await expect(reply).toHaveValue(message);
      await expect(reply).not.toBeEditable();
      await drawer.getByRole('button', { name: 'Check or retry reply' }).click();
      await expect(replyStatus).toContainText(/still being processed/i);
      await drawer.getByRole('button', { name: 'Check reply status' }).click();
      await expect(drawer.locator('.sdh-enq__replies').getByText(message, { exact: true })).toHaveCount(1);
      await expect(drawer.getByText('Status: Handled', { exact: true })).toBeVisible();
      expect(attempts).toHaveLength(3);
      expect(attempts[0].idempotencyKey).toMatch(/^[\da-f-]{36}$/i);
      expect(attempts[0].message).toBe(message);
      expect(attempts[1]).toEqual(attempts[0]);
      expect(attempts[2]).toEqual(attempts[0]);
    } finally {
      await customer.close();
      await cleanupBackendFixtures(page.request, runId);
    }
  });

  test('private entries can be created, edited and deleted when the calendar visual fails to load', async ({
    page, context, baseURL,
  }) => {
    const runId = createRunId('trade-private-calendar');
    try {
      const fixtures = await seedBackendFixtures(page.request, runId, { supplierTrade: true });
      await page.route('https://cdn.jsdelivr.net/npm/fullcalendar@*/index.global.min.js', route => route.abort());
      await rejectOptionalCookies(context, baseURL);
      await loginAs(page, fixtures.users.supplier);
      await page.goto('/dashboard/supplier');
      const revealCalendar = () => page.locator('#availability-calendar summary').click();
      await revealCalendar();
      await expect(page.getByText(/could not load the full calendar/i)).toBeVisible();
      const list = page.getByRole('list', { name: 'Private calendar entries' });
      await expect(page.getByText('No private entries yet.', { exact: true })).toBeVisible();
      const add = page.getByRole('button', { name: 'Add private entry' });
      await add.click();
      const form = page.getByRole('dialog', { name: 'Add Calendar Entry' });
      await form.getByRole('button', { name: 'Save Entry' }).click();
      await expect(form.getByRole('alert')).toBeVisible();
      const title = 'Synthetic site visit';
      await form.getByLabel('Title').fill(title);
      await form.getByLabel('Type').selectOption('appointment');
      await form.getByLabel('Time').fill('14:30');
      await form.getByLabel('Notes').fill('Private parking notes.');
      await form.getByRole('button', { name: 'Save Entry' }).click();
      await expect(form).toBeHidden();
      await expect(list.getByText(title, { exact: true })).toBeVisible();
      await page.reload();
      await revealCalendar();
      await list.getByRole('button', { name: `Edit entry: ${title}` }).click();
      const editor = page.getByRole('dialog', { name: 'Edit private entry' });
      await expect(editor.getByLabel('Notes')).toHaveValue('Private parking notes.');
      const edited = 'Updated synthetic site visit';
      await editor.getByLabel('Title').fill(edited);
      await editor.getByRole('button', { name: 'Save changes' }).click();
      await expect(list.getByText(edited, { exact: true })).toBeVisible();
      await list.getByRole('button', { name: `Delete entry: ${edited}` }).click();
      const confirmation = page.getByRole('dialog', { name: `Delete "${edited}"?` });
      await confirmation.getByRole('button', { name: 'Cancel' }).click();
      await expect(list.getByText(edited, { exact: true })).toBeVisible();
      await list.getByRole('button', { name: `Delete entry: ${edited}` }).click();
      await confirmation.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(page.getByText('No private entries yet.', { exact: true })).toBeVisible();
      await page.reload();
      await revealCalendar();
      await expect(page.getByText('No private entries yet.', { exact: true })).toBeVisible();
    } finally {
      await cleanupBackendFixtures(page.request, runId);
    }
  });
});
