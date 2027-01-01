import { test, expect } from '@playwright/test';

const origin = 'https://email-history-fixture.test';
const scripts = new Set([
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/pages/admin-emails-init.js',
]);
const email = {
  id: 'email-fixture',
  to: 'recipient-with-long-name@example.invalid',
  subject: 'Synthetic email activity',
  template: 'fixture-template',
  status: 'sent',
  messageStream: 'outbound',
  createdAt: '2027-07-10T18:00:00.000Z',
  lastEventType: 'Delivered',
  lastEventAt: '2027-07-10T18:05:00.000Z',
  lastEventTimeSource: 'provider',
};
const requests = Array.from({ length: 51 }, (_, index) => ({
  id: `request-${index + 1}`,
  supplierName: 'Fixture trade',
  supplierId: 'fixture-trade',
  customerName: `Fixture customer ${index + 1}`,
  customerEmail: email.to,
  status: 'sent',
  emailLogId: email.id,
  createdAt: email.createdAt,
}));
async function fixture(page) {
  const queries = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-emails')
      return route.fulfill({ path: 'public/admin-emails.html', contentType: 'text/html' });
    if (
      scripts.has(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname === '/api/admin/email-logs')
      return route.fulfill({
        json: { items: [email], pagination: { total: 1, page: 1, limit: 25 } },
      });
    if (url.pathname === '/api/admin/email-logs/email-fixture')
      return route.fulfill({ json: { item: email } });
    if (url.pathname === '/api/admin/email-centre/review-requests') {
      queries.push(Object.fromEntries(url.searchParams));
      const current = Number(url.searchParams.get('page'));
      return route.fulfill({
        json: {
          items: requests.slice((current - 1) * 50, current * 50),
          pagination: { page: current, limit: 50, total: 51, totalPages: 2 },
          summary: { total: 51 },
        },
      });
    }
    return route.fulfill({ json: { summary: {}, health: {}, items: [] } });
  });
  await page.goto(origin + '/admin-emails');
  return queries;
}

test('review row 51 is reachable; detail and separate Activity reset retain review position and filters', async ({
  page,
}) => {
  const queries = await fixture(page);
  await page.getByRole('tab', { name: 'Review requests' }).click();
  const panel = page.locator('#emailTabReviewRequests');
  await expect(panel.locator('#reviewRequestRows tr')).toHaveCount(50);
  await expect(panel.getByText('Fixture customer 51', { exact: true })).toHaveCount(0);
  await panel.locator('#reviewRequestFilterSupplier').fill('Fixture trade');
  await panel.locator('#reviewRequestFilterRecipient').fill(email.to);
  await panel.locator('#reviewRequestFilterStatus').selectOption('sent');
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect.poll(() => queries.at(-1)?.supplier).toBe('Fixture trade');
  const pager = panel.getByRole('navigation', { name: 'Pages' });
  await pager.getByRole('button', { name: /Next/ }).click();
  await expect(panel.locator('#reviewRequestRows tr')).toHaveCount(1);
  await expect(panel.getByText('Fixture customer 51', { exact: true })).toHaveCount(1);
  await expect(pager.getByRole('button', { name: /Next/ })).toBeDisabled();
  const action = panel.getByRole('button', { name: 'Open email log' });
  await action.click();
  const dialog = page.locator('#emailLogDetailDialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('#emailLogDetailClose').click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByText('Fixture customer 51', { exact: true })).toHaveCount(1);
  await page.getByRole('tab', { name: 'Activity' }).click();
  await page.locator('#emailFilterRecipient').fill('activity-only');
  await page.locator('#emailFiltersClear').click();
  await expect(page.locator('#emailFilterRecipient')).toHaveValue('');
  await page.getByRole('tab', { name: 'Review requests' }).click();
  await expect(panel.locator('#reviewRequestFilterSupplier')).toHaveValue('Fixture trade');
  await expect(panel.locator('#reviewRequestFilterRecipient')).toHaveValue(email.to);
  await expect(panel.locator('#reviewRequestFilterStatus')).toHaveValue('sent');
  await expect
    .poll(() => queries.at(-1))
    .toMatchObject({ page: '2', supplier: 'Fixture trade', recipient: email.to, status: 'sent' });
  await expect(panel.getByText('Fixture customer 51', { exact: true })).toHaveCount(1);
  await pager.getByRole('button', { name: /Previous/ }).click();
  await expect(panel.locator('#reviewRequestRows tr')).toHaveCount(50);
  await expect(panel.getByText('Fixture customer 51', { exact: true })).toHaveCount(0);
});

for (const width of [320, 390, 768, 1440]) {
  test(`email identity, status and detail are reachable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixture(page);
    const row = page.locator('#emailLogRows tr');
    const wrap = page.locator('#emailTabActivity .email-log-table-wrap');
    await expect(row).toContainText(email.to);
    await expect(row.getByText('accepted', { exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'View details' })).toBeVisible();
    const fits = async () => wrap.evaluate(el => el.scrollWidth <= el.clientWidth + 1);
    if (width < 1100) expect(await fits()).toBe(true);
    if (width === 320) {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      expect(await fits()).toBe(true);
    }
    await row.getByRole('button', { name: 'View details' }).click();
    const dialog = page.locator('#emailLogDetailDialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('fixture-template');
    await expect(dialog).toContainText('Delivered');
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await dialog.locator('#emailLogDetailClose').click();
    await page.getByRole('tab', { name: 'Review requests' }).click();
    const review = page.locator('#reviewRequestRows tr').first();
    await expect(review).toContainText('Fixture trade');
    await expect(review.getByRole('button', { name: 'Open email log' })).toBeVisible();
    if (width < 1100)
      expect(
        await page
          .locator('#emailTabReviewRequests .email-log-table-wrap')
          .evaluate(el => el.scrollWidth <= el.clientWidth + 1)
      ).toBe(true);
  });
}
