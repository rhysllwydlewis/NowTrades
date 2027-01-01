import { test, expect } from '@playwright/test';

const origin = 'https://ticket-reply-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-tickets-init.js',
];

function syntheticTicket(id) {
  return {
    id,
    senderName: 'Fixture',
    senderEmail: 'fixture@example.invalid',
    subject: `Case ${id}`,
    message: 'Synthetic enquiry',
    status: 'open',
    priority: 'medium',
    prioritySource: 'auto',
    assignedTo: null,
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
    decisionRevision: '2026-12-01T08:00:00.000Z',
    responses: [],
  };
}

test('same-draft reply retry retains operation identity, confirms only saved reply, and preserves dirty assignment', async ({
  page,
}) => {
  const rows = [syntheticTicket('a'), syntheticTicket('b')];
  const replyWrites = [];
  const decisions = [];
  const operations = new Map();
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
    if (url.pathname === '/api/admin/tickets') return route.fulfill({ json: { items: rows } });
    const match = url.pathname.match(/^\/api\/admin\/tickets\/([ab])(\/reply)?$/);
    if (match) {
      const row = rows.find(item => item.id === match[1]);
      if (match[2]) {
        const payload = route.request().postDataJSON();
        replyWrites.push({ ticketId: row.id, ...payload });
        const key = `${row.id}:${payload.requestId}`;
        let reply = operations.get(key);
        const duplicate = !!reply;
        if (!reply) {
          reply = {
            id: `reply-${payload.requestId}`,
            userRole: 'admin',
            userName: 'Fixture staff',
            message: payload.message,
            emailDelivery: {
              status: row.id === 'a' ? 'accepted' : 'unknown',
              recordedAt: '2026-12-01T09:00:00.000Z',
            },
          };
          operations.set(key, reply);
          row.responses.push(reply);
          Object.assign(row, {
            status: 'in_progress',
            ...(row.id === 'a' ? { assignedTo: 'another-staff@example.invalid' } : {}),
            updatedAt: '2026-12-01T09:00:00.000Z',
            decisionRevision: '2026-12-01T09:00:00.000Z',
          });
          if (row.id === 'a') return route.abort();
        }
        return route.fulfill({
          json: {
            replySaved: true,
            duplicate,
            reply,
            ticket: row,
            receiptRecorded: row.id === 'a',
            emailStatus: reply.emailDelivery.status,
          },
        });
      }
      if (route.request().method() === 'PUT') {
        const payload = route.request().postDataJSON();
        decisions.push(payload);
        expect(payload.expectedUpdatedAt).toBe(row.decisionRevision);
        const { expectedUpdatedAt, ...changes } = payload;
        Object.assign(row, changes, {
          updatedAt: '2026-12-01T10:00:00.000Z',
          decisionRevision: '2026-12-01T10:00:00.000Z',
        });
        return route.fulfill({ json: { ticket: row, changed: true } });
      }
      return route.fulfill({ json: { ticket: row } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`${origin}/admin-tickets`);
  const caseA = page.getByRole('row').filter({ hasText: 'Case a' });
  const caseB = page.getByRole('row').filter({ hasText: 'Case b' });
  await caseA.getByRole('button', { name: 'Manage' }).click();
  await page.locator('#ticketAssignedTo').fill('fixture-staff@example.invalid');
  await page.locator('#ticketReplyMessage').fill('Synthetic response');
  await page.locator('#sendReplyBtn').click();
  await expect(page.locator('#ticketDecisionFeedback')).toContainText('Your draft is retained');
  await expect(page.locator('#ticketReplyMessage')).toHaveValue('Synthetic response');
  await expect(page.locator('#ticketAssignedTo')).toHaveValue('fixture-staff@example.invalid');
  // No message body is persisted in session storage for operation retry.
  const stored = await page.evaluate(() =>
    Object.entries(sessionStorage).filter(([key]) =>
      key.startsWith('nowtrades:admin-ticket-reply:')
    )
  );
  expect(stored).toHaveLength(1);
  expect(JSON.stringify(stored)).not.toContain('Synthetic response');
  await page.locator('#sendReplyBtn').click();
  await expect(page.locator('#ticketDecisionFeedback')).toContainText(
    'Reply already saved. Email accepted by provider; delivery not confirmed.'
  );
  expect(replyWrites[0].requestId).toBe(replyWrites[1].requestId);
  expect(operations.size).toBe(1);
  await expect(page.locator('#ticketReplyMessage')).toHaveValue('');
  await expect(page.locator('#ticketAssignedTo')).toHaveValue('fixture-staff@example.invalid');
  await expect(page.locator('#ticketStatusSelect')).toHaveValue('in_progress');
  await expect(page.locator('#ticketDecisionFeedback')).toContainText(
    'Assigned to: another-staff@example.invalid'
  );
  await expect(page.locator('#saveTicketBtn')).toBeDisabled();
  expect(decisions).toHaveLength(0);
  await page.locator('#reloadTicketBtn').click();
  await expect(page.locator('#ticketDecisionFeedback')).toContainText(
    'Assigned to: another-staff@example.invalid'
  );
  await expect(page.locator('#ticketAssignedTo')).toHaveValue('fixture-staff@example.invalid');
  await expect(page.locator('#saveTicketBtn')).toBeEnabled();
  await page.locator('#saveTicketBtn').click();
  expect(decisions).toEqual([
    { assignedTo: 'fixture-staff@example.invalid', expectedUpdatedAt: '2026-12-01T09:00:00.000Z' },
  ]);
  await caseB.getByRole('button', { name: 'Manage' }).click();
  await expect(page.locator('#ticketReplyMessage')).toHaveValue('');
  await expect(page.locator('#ticketAssignedTo')).toHaveValue('');
  await page.locator('#ticketReplyMessage').fill('Synthetic response');
  await page.locator('#sendReplyBtn').click();
  await expect(page.locator('#ticketDecisionFeedback')).toContainText(
    'Reply saved. Email outcome unconfirmed.'
  );
  expect(replyWrites[2].requestId).not.toBe(replyWrites[0].requestId);
  await expect(page.locator('#ticketDecisionFeedback')).toContainText(
    'reload current ticket before further changes'
  );
  await expect(page.locator('#saveTicketBtn')).toBeDisabled();
});
