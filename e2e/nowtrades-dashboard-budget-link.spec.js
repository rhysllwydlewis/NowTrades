import { expect, test } from '@playwright/test';
import {
  cleanupBackendFixtures, createRunId, loginAs, postWithCsrf, seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test('the customer dashboard opens budget on its focus project and quotes in trade discovery @backend', async ({
  page, context, baseURL,
}) => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires isolated backend fixtures');
  const runId = createRunId('budget-link');
  const { users } = await seedBackendFixtures(page.request, runId);
  try {
    await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
    await loginAs(page, users.customer);
    await page.goto('/dashboard/customer');
    const tools = page.getByRole('region', { name: 'Project tools' });
    const budget = tools.getByRole('link', { name: 'Manage budget' });
    await expect(budget).toHaveAttribute('href', '/budget');
    await expect(tools.getByRole('link', { name: 'Request quotes' })).toHaveAttribute('href', '/suppliers');

    async function createPlan(name, inDays, amount) {
      const eventDate = new Date(Date.now() + inDays * 86_400_000).toISOString().slice(0, 10);
      const saved = await postWithCsrf(page, '/api/v1/me/plans', { name, eventType: 'Plumbing', eventDate, budget: amount });
      expect(saved.ok(), await saved.text()).toBeTruthy();
      return (await saved.json()).plan.id;
    }
    const savedPick = await createPlan('Later loft works', 60, 9000);
    const focus = await createPlan('Upcoming plumbing work', 15, 2345);

    // Budget normally remembers its picker. The dashboard link must win over that older choice.
    await page.evaluate(id => localStorage.setItem('ef_customer_plan', id), savedPick);
    await page.reload();
    await expect(page.locator('#cdh-lede')).toContainText('Upcoming plumbing work');
    await expect(budget).toHaveAttribute('href', `/budget?plan=${encodeURIComponent(focus)}`);
    await budget.click();
    await expect(page).toHaveURL(new URL(`/budget?plan=${encodeURIComponent(focus)}`, baseURL).href);
    await expect(page.getByRole('combobox', { name: 'Project', exact: true })).toHaveValue(focus);
    await expect(page.locator('#bp-plan-line')).toContainText('Upcoming plumbing work');

    await page.goto('/dashboard/customer');
    await tools.getByRole('link', { name: 'Request quotes' }).click();
    await expect(page).toHaveURL(new URL('/suppliers', baseURL).href);
  } finally {
    await cleanupBackendFixtures(page.request, runId);
  }
});
