import { test, expect } from '@playwright/test';

const { ticketWaiting, compareTicketTriage } = require('../utils/ticketTriage');
const origin = 'https://admin-ticket-triage-fixture.test';
const scripts = [
  '/assets/js/admin-shared.js',
  '/assets/js/utils/admin-pager.js',
  '/assets/js/utils/admin-tabs.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-tickets-init.js',
];
const now = Date.parse('2026-12-31T12:00:00Z');
const ago = hours => new Date(now - hours * 3600000).toISOString();
const make = (id, changes = {}) => ({
  id,
  subject: id,
  senderName: 'Synthetic only',
  status: 'open',
  priority: 'urgent',
  createdAt: ago(200),
  updatedAt: ago(1),
  assignedTo: null,
  responses: [],
  ...changes,
});

test('canonical triage order survives pagination and strict 48-hour customer waiting boundaries', async ({
  page,
}) => {
  await page.clock.setFixedTime(now);
  const rows = [
    make('Answered old', {
      createdAt: ago(144),
      responses: [{ userRole: 'admin', createdAt: ago(96) }],
    }),
    make('New followup', {
      createdAt: ago(143),
      responses: [
        { userRole: 'admin', createdAt: ago(96) },
        { userRole: 'customer', createdAt: ago(1) },
      ],
    }),
    make('Boundary 48h', { createdAt: ago(48) }),
    make('Waiting 49h', { createdAt: ago(49) }),
    make('Unknown waiting', { createdAt: null }),
    make('Assigned urgent', { createdAt: ago(250), assignedTo: 'fixture-staff' }),
    make('Closed urgent', { createdAt: ago(300), status: 'closed' }),
    ...Array.from({ length: 49 }, (_, i) =>
      make(`Low ${String(i).padStart(2, '0')}`, { priority: 'low', createdAt: ago(1) })
    ),
  ]
    .map(row => ({ ...row, ...ticketWaiting(row, now) }))
    .sort(compareTicketTriage);

  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-tickets')
      return route.fulfill({ path: 'public/admin-tickets.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    ) {
      return route.fulfill({ path: `public${url.pathname}` });
    }
    if (url.pathname === '/api/admin/tickets') return route.fulfill({ json: { items: rows } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`${origin}/admin-tickets`);
  const queue = page.locator('#ticketsContainer tbody');
  const row = name => queue.getByRole('row').filter({ hasText: name });
  await expect(queue.getByRole('row')).toHaveCount(50);
  await expect(page.locator('#sortOrder')).toHaveValue('triage');
  await expect(queue.getByRole('row').first()).toContainText('Answered old');
  await expect(row('Answered old')).not.toContainText('waiting >48h');
  await expect(row('New followup')).not.toContainText('waiting >48h');
  await expect(row('Boundary 48h')).not.toContainText('waiting >48h');
  await expect(row('Waiting 49h')).toContainText('waiting >48h');
  await expect(row('Unknown waiting')).toContainText('Waiting time unknown');
  await expect(row('Unknown waiting')).toContainText('Unknown');
  await expect(row('Closed urgent')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next →', exact: true }).click();
  await expect(queue.getByRole('row').last()).toContainText('Closed urgent');
  await page.locator('#sortOrder').selectOption('newest');
  await expect(queue.getByRole('row').first()).toContainText('Low 00');
  await page.locator('#sortOrder').selectOption('oldest');
  await expect(queue.getByRole('row').first()).toContainText('Closed urgent');
  await page.locator('#sortOrder').selectOption('triage');
  await expect(queue.getByRole('row').first()).toContainText('Answered old');
  await page.locator('#statusFilter').selectOption('closed');
  await expect(queue.getByRole('row')).toHaveCount(1);
  await expect(queue.getByRole('row').first()).toContainText('Closed urgent');
});

test('confirmed ticket changes refresh canonical order while preserving the open modal draft', async ({
  page,
}) => {
  await page.clock.setFixedTime(now);
  let rows = [
    make('First synthetic', { decisionRevision: ago(1) }),
    make('Second synthetic', { priority: 'high', decisionRevision: ago(1) }),
  ];
  rows = rows.map(row => ({ ...row, ...ticketWaiting(row, now) })).sort(compareTicketTriage);
  let writes = 0;
  let lists = 0;
  let failNextList = false;
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-tickets')
      return route.fulfill({ path: 'public/admin-tickets.html', contentType: 'text/html' });
    if (
      scripts.includes(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (url.pathname === '/api/admin/tickets') {
      lists++;
      if (failNextList) {
        failNextList = false;
        return route.fulfill({ status: 503, json: { error: 'Synthetic queue outage' } });
      }
      return route.fulfill({ json: { items: rows } });
    }
    if (url.pathname === '/api/admin/tickets/First%20synthetic' && req.method() === 'PUT') {
      writes++;
      const { expectedUpdatedAt, ...changes } = req.postDataJSON();
      const original = rows.find(row => row.id === 'First synthetic');
      expect(expectedUpdatedAt).toBe(original.decisionRevision);
      const current = {
        ...original,
        ...changes,
        decisionRevision: new Date(now + writes).toISOString(),
      };
      Object.assign(current, ticketWaiting(current, now));
      rows = rows.map(row => (row.id === current.id ? current : row)).sort(compareTicketTriage);
      return route.fulfill({ json: { ticket: current, changed: true } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto(`${origin}/admin-tickets`);
  const queue = page.locator('#ticketsContainer tbody');
  await expect(queue.getByRole('row').first()).toContainText('First synthetic');
  await queue.getByRole('row').first().getByRole('button', { name: 'Manage' }).click();
  await page.locator('#ticketReplyMessage').fill('Unsent inert draft');
  await page.locator('#markResolvedBtn').click();
  const feedback = page.locator('#ticketDecisionFeedback');
  await expect(feedback).toHaveText('Ticket updated.');
  await expect(feedback).toBeFocused();
  await expect(page.locator('#ticketReplyMessage')).toHaveValue('Unsent inert draft');
  await expect(queue.getByRole('row').first()).toContainText('Second synthetic');
  await expect(queue.getByRole('row').last()).toContainText('First synthetic');
  expect([writes, lists]).toEqual([1, 2]);
  failNextList = true;
  await page.locator('#ticketStatusSelect').selectOption('open');
  await page.locator('#saveTicketBtn').click();
  await expect(feedback).toContainText('Ticket updated. Queue refresh unavailable.');
  await expect(page.locator('#ticketReplyMessage')).toHaveValue('Unsent inert draft');
  await expect(page.getByText('Failed to load tickets. Please try again.')).toBeVisible();
  await page.locator('.ticket-modal .modal-close').click();
  await page.locator('#sortOrder').selectOption('triage');
  await expect(page.getByText('Failed to load tickets. Please try again.')).toBeVisible();
  await page.locator('#refreshTicketsBtn').click();
  await expect(queue.getByRole('row').first()).toContainText('First synthetic');
  expect([writes, lists]).toEqual([2, 4]);
});

for (const width of [390, 1440]) {
  test(`ticket tier filters and details distinguish confirmed Free from unknown at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const rows = [
      make('Confirmed Free', { accountTier: 'free' }),
      make('Confirmed Pro', { accountTier: 'pro' }),
      make('Confirmed Pro Plus', { accountTier: 'pro_plus' }),
      make('Missing tier'),
      make('Null tier', { accountTier: null }),
      make('Legacy tier', { accountTier: 'old-plan' }),
      make('Malformed tier', { accountTier: {} }),
    ];
    const writes = [];
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/admin-tickets')
        return route.fulfill({ path: 'public/admin-tickets.html', contentType: 'text/html' });
      if (
        scripts.includes(url.pathname) ||
        (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
      )
        return route.fulfill({ path: `public${url.pathname}` });
      if (request.method() !== 'GET') {
        writes.push(request.method());
        return route.fulfill({ status: 400, json: { error: 'Synthetic read-only fixture' } });
      }
      if (url.pathname === '/api/admin/tickets') return route.fulfill({ json: { items: rows } });
      return route.fulfill({ json: { items: [] } });
    });
    await page.goto(`${origin}/admin-tickets`);
    const queue = page.locator('#ticketsContainer tbody');
    const row = name =>
      queue.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
    await expect(queue.getByRole('row')).toHaveCount(7);
    await expect(row('Confirmed Free').locator('.tier-badge--free')).toHaveText('Free');
    await expect(row('Confirmed Pro').locator('.tier-badge--pro')).toHaveText('Pro');
    await expect(row('Confirmed Pro Plus').locator('.tier-badge--pro_plus')).toHaveText('Pro Plus');
    for (const name of ['Missing tier', 'Null tier', 'Legacy tier', 'Malformed tier']) {
      await expect(row(name).getByText('Unknown tier', { exact: true })).toBeVisible();
      await expect(row(name).locator('.tier-badge--free')).toHaveCount(0);
    }
    await page.locator('#tierFilter').selectOption('free');
    await expect(queue.getByRole('row')).toHaveCount(1);
    await expect(row('Confirmed Free')).toBeVisible();
    await row('Confirmed Free').getByRole('button', { name: 'Manage' }).click();
    await expect(page.locator('.ticket-modal__meta')).toContainText('Account tier: Free');
    await page.locator('.ticket-modal .modal-close').click();
    await page.locator('#tierFilter').selectOption('unknown');
    await expect(queue.getByRole('row')).toHaveCount(4);
    await row('Missing tier').getByRole('button', { name: 'Manage' }).click();
    await expect(page.locator('.ticket-modal__meta')).toContainText('Account tier: Unknown');
    await expect(page.locator('.ticket-modal__meta .tier-badge--free')).toHaveCount(0);
    await page.locator('.ticket-modal .modal-close').click();
    await page.locator('#tierFilter').selectOption('pro');
    await expect(queue.getByRole('row')).toHaveCount(1);
    await expect(row('Confirmed Pro')).toBeVisible();
    expect(writes).toEqual([]);
  });
}
