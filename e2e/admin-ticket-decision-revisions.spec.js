import { test, expect } from '@playwright/test';

const origin = 'https://admin-ticket-decision-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-tickets-init.js',
];

test('stale assignment reopens current decision without overwriting status, auto priority, or unsent draft', async ({
  page,
}) => {
  let ticket = {
    id: 'fixture',
    senderName: 'Fixture customer',
    senderEmail: 'fixture@example.invalid',
    subject: 'Fixture ticket',
    message: 'Synthetic question',
    status: 'open',
    priority: 'medium',
    prioritySource: 'auto',
    accountTier: 'free',
    assignedTo: null,
    createdAt: '2026-12-01T08:00:00.000Z',
    decisionRevision: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
    responses: [],
  };
  const writes = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-tickets')
      return route.fulfill({ path: 'public/admin-tickets.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname === '/api/admin/tickets') return route.fulfill({ json: { items: [ticket] } });
    if (url.pathname === '/api/admin/tickets/fixture') {
      if (route.request().method() === 'GET') return route.fulfill({ json: { ticket } });
      const payload = route.request().postDataJSON();
      writes.push(payload);
      if (writes.length === 1) {
        ticket = {
          ...ticket,
          status: 'closed',
          assignedTo: 'other@example.invalid',
          decisionRevision: '2026-12-01T09:00:00.000Z',
        };
        return route.fulfill({
          status: 409,
          json: { error: 'This ticket has changed. Reload it and try again.' },
        });
      }
      const { expectedUpdatedAt, ...changes } = payload;
      expect(expectedUpdatedAt).toBe(ticket.decisionRevision);
      ticket = {
        ...ticket,
        ...changes,
        ...(changes.priority ? { prioritySource: 'admin' } : {}),
        decisionRevision: `2026-12-01T1${writes.length}:00:00.000Z`,
      };
      return route.fulfill({ json: { ticket, changed: true } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`${origin}/admin-tickets`);
  await page.getByRole('button', { name: 'Manage', exact: true }).click();
  const assignment = page.locator('#ticketAssignedTo');
  const status = page.locator('#ticketStatusSelect');
  const priority = page.locator('#ticketPrioritySelect');
  const reply = page.locator('#ticketReplyMessage');
  const save = page.locator('#saveTicketBtn');
  await save.click();
  await expect(page.locator('#ticketDecisionFeedback')).toHaveText('No changes to save.');
  expect(writes).toHaveLength(0);
  await assignment.fill('staff@example.invalid');
  await reply.fill('Unsent synthetic draft');
  await save.click();
  await expect(page.locator('#ticketDecisionFeedback')).toContainText('Your draft is retained.');
  await expect(save).toBeDisabled();
  await expect(reply).toHaveValue('Unsent synthetic draft');
  await expect(assignment).toHaveValue('staff@example.invalid');
  await page.locator('#reloadTicketBtn').click();
  await expect(page.locator('#ticketDecisionFeedback')).toContainText(
    'Assigned to: other@example.invalid'
  );
  await expect(status).toHaveValue('closed');
  await expect(priority).toHaveValue('medium');
  await expect(assignment).toHaveValue('staff@example.invalid');
  await expect(reply).toHaveValue('Unsent synthetic draft');
  await save.click();
  await expect(page.locator('#ticketDecisionFeedback')).toHaveText('Ticket updated.');
  await expect(page.locator('.ticket-modal__meta')).toContainText('Auto (account tier)');
  await expect(reply).toHaveValue('Unsent synthetic draft');
  expect(writes).toEqual([
    { assignedTo: 'staff@example.invalid', expectedUpdatedAt: '2026-12-01T08:00:00.000Z' },
    { assignedTo: 'staff@example.invalid', expectedUpdatedAt: '2026-12-01T09:00:00.000Z' },
  ]);
  await priority.selectOption('urgent');
  await save.click();
  await expect(page.locator('.ticket-modal__meta')).toContainText('Admin override');
  expect(writes[2]).toEqual({ priority: 'urgent', expectedUpdatedAt: '2026-12-01T12:00:00.000Z' });
  await assignment.fill('draft-only@example.invalid');
  await page.locator('#markResolvedBtn').click();
  await expect(status).toHaveValue('resolved');
  await expect(assignment).toHaveValue('draft-only@example.invalid');
  await expect(reply).toHaveValue('Unsent synthetic draft');
  expect(writes[3]).toEqual({ status: 'resolved', expectedUpdatedAt: '2026-12-01T13:00:00.000Z' });
});
