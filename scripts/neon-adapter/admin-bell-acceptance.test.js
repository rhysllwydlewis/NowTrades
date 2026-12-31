'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { Client } = require('pg');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { chromium, expect } = require('@playwright/test');
const config = require('./config')();
if (!config.localAcceptance || config.url.hostname !== '127.0.0.1') {
  throw new Error('Requires the isolated loopback PostgreSQL acceptance service');
}

const schema = `bell_${randomBytes(8).toString('hex')}`;
const client = new Client({ connectionString: config.url.toString() });
const staff = 'staff-fixture';
const buyer = 'customer-fixture';
const adminApi = '/api/admin/notifications';
const personalApi = '/api/notifications';
const activityAt = n => new Date(Date.UTC(2025, 1, 1, 0, n)).toISOString();
const alert = (id, index, changes = {}) => ({
  id,
  userId: staff,
  category: 'admin',
  type: 'system',
  title: id,
  message: 'Fixture',
  actionUrl: null,
  isRead: false,
  isDismissed: false,
  createdAt: activityAt(index),
  updatedAt: activityAt(index),
  ...changes,
});
let db,
  app,
  auth,
  service,
  schemaCreated = false;
const broadcast = [];
function token(id = staff) {
  const now = Date.now();
  return jwt.sign(
    {
      id,
      role: id === staff ? 'admin' : 'customer',
      auth_time_ms: now,
      auth_time: Math.floor(now / 1000),
    },
    auth.JWT_SECRET,
    { expiresIn: '5m' }
  );
}
const api = (method, url, id = staff) =>
  request(app)
    [method](url)
    .set('Cookie', `token=${token(id)}`);

test.before(async () => {
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}`);
  schemaCreated = true;
  process.env.PGOPTIONS = `-c search_path=${schema}`;
  process.env.EMAIL_ENABLED = 'false';
  db = require('../../db-unified');
  const mongoDb = require('../../db');
  auth = require('../../middleware/auth');
  const csrf = require('../../middleware/csrf');
  const personal = require('../../routes/notifications');
  const reviews = require('../../routes/reviews');
  const ws = { isUserOnline: () => true, sendNotification: (_, row) => broadcast.push(row.id) };
  const deps = {
    ...auth,
    csrfProtection: csrf.csrfProtection,
    mongoDb,
    dbUnified: db,
    logger: require('../../utils/logger'),
    getWebSocketServer: () => ws,
  };
  personal.initializeDependencies(deps);
  reviews.initializeDependencies({
    ...deps,
    featureRequired: () => {
      throw Error('not used by report');
    },
    requireVerifiedUser: () => {
      throw Error('not used by report');
    },
    reviewsSystem: {},
  });
  app = express().use(express.json()).use(cookieParser()).set('wsServer', ws);
  app
    .use(adminApi, require('../../routes/admin-notifications'))
    .use(personalApi, personal)
    .use('/api', reviews);
  app.get('/api/v1/csrf-token', (req, res) => res.json({ csrfToken: csrf.getToken(req, res) }));
  // Keep the real dashboard cascade and body classes: the bell is an overlay
  // inside a responsive header, not a standalone box with just one CSS file.
  const dashboard = readFileSync(path.join(__dirname, '../../public/admin.html'), 'utf8');
  const styles = dashboard.match(/<link rel="stylesheet" href="\/assets\/css\/[^"]+"[^>]*>/g);
  assert.ok(styles.some(link => link.includes('admin-navbar.css')));
  app.get('/bell-fixture', (_, res) =>
    res.send(
      `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">${styles.join('')}<body class="has-admin-navbar admin adh-page"><div id="adminNavbarMount"></div><script src="/assets/js/admin-navbar.js"></script></body>`
    )
  );
  app.get('/admin-tickets', (_, res) => res.send('<h1>Fixture ticket queue</h1>'));
  app.use('/assets', express.static(path.join(__dirname, '../../public/assets')));
  const NotificationService = require('../../services/notification.service');
  service = new NotificationService(await mongoDb.getDb(), ws);
  await db.write('users', [
    { id: staff, role: 'admin', verified: true, email: 'staff@example.invalid' },
    { id: buyer, role: 'customer', verified: true, email: 'buyer@example.invalid' },
  ]);
});

test.after(async () => {
  try {
    if (db) {
      await require('../../db').close();
    }
    if (schemaCreated) {
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await client.end();
  }
});

async function seed() {
  const stored = Array.from({ length: 135 }, (_, n) =>
    alert(`alert-${String(n).padStart(3, '0')}`, n)
  );
  stored[75].createdAt = stored[76].createdAt; // Tied timestamps must have a stable ID tie-break.
  stored[0].updatedAt = activityAt(250); // A read receipt is not a new notification.
  const legacy = alert('legacy-staff-ticket', 51, {
    type: 'ticket',
    category: null,
    actionUrl: '/admin-tickets',
  });
  const personal = [
    alert('ordinary', 320, { category: null }),
    alert('my-support', 321, { type: 'ticket', category: null, actionUrl: '/support' }),
  ];
  await db.write('notifications', [
    ...stored,
    legacy,
    ...personal,
    alert('other-account', 322, { userId: buyer, category: null }),
  ]);
  await db.write('tickets', [{ id: 'ticket', status: 'open', createdAt: activityAt(150) }]);
  await db.write('contact_enquiries', [
    { id: 'contact', status: 'new', createdAt: activityAt(101) },
  ]);
  const sorted = [
    ...stored,
    legacy,
    { id: 'admin-queue-support-tickets', createdAt: activityAt(150) },
    { id: 'admin-queue-contact-enquiries', createdAt: activityAt(101) },
  ]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : -1))
    .map(item => item.id);
  return sorted;
}

test('staff and ordinary lists stay separate, paginate through older rows, and mutate only their own items', async () => {
  const expected = await seed();
  const seen = [];
  for (let skip = 0; skip < expected.length + 20; skip += 20) {
    const result = (await api('get', `${adminApi}?limit=20&skip=${skip}`).expect(200)).body;
    const ids = result.notifications.map(row => row.id);
    assert.deepEqual(ids, expected.slice(skip, skip + 20));
    assert.equal(result.pagination.hasMore, skip + 20 < expected.length);
    assert.equal(result.pagination.total, expected.length);
    assert.equal(result.unreadCount, expected.length);
    seen.push(...ids);
  }
  assert.deepEqual(seen, expected);
  assert.deepEqual(
    (await api('get', `${adminApi}?limit=100&skip=38`).expect(200)).body.notifications.map(
      n => n.id
    ),
    expected.slice(38, 138)
  );
  const ordinary = (await api('get', personalApi).expect(200)).body;
  assert.deepEqual(
    ordinary.notifications.map(n => n.id),
    ['my-support', 'ordinary']
  );
  assert.equal(ordinary.unreadCount, 2);
  await api('patch', `${adminApi}/legacy-staff-ticket/read`).expect(200);
  assert.deepEqual(
    (await api('get', `${adminApi}?limit=20&skip=80`).expect(200)).body.notifications.map(
      n => n.id
    ),
    expected.slice(80, 100)
  );
  const read = (await api('post', `${adminApi}/read-all`).expect(200)).body;
  assert.equal(read.count, 135);
  assert.deepEqual((await api('get', `${adminApi}/unread-count`).expect(200)).body, {
    ok: true,
    count: 2,
    storedCount: 0,
    workQueueCount: 2,
  });
  const unread = (await api('get', `${adminApi}?unreadOnly=true`).expect(200)).body;
  assert.deepEqual(
    unread.notifications.map(n => n.id),
    ['admin-queue-support-tickets', 'admin-queue-contact-enquiries']
  );
  await db.write('tickets', [{ id: 'ticket', status: 'closed' }]);
  await db.write('contact_enquiries', [{ id: 'contact', status: 'resolved' }]);
  const cleared = (await api('get', `${adminApi}?unreadOnly=true`).expect(200)).body;
  assert.equal(cleared.unreadCount, 0);
  assert.deepEqual(cleared.notifications, []);
  // Restore the two synthetic queues independently of all stored read receipts.
  await db.write('tickets', [{ id: 'ticket', status: 'open', createdAt: activityAt(150) }]);
  await db.write('contact_enquiries', [
    { id: 'contact', status: 'new', createdAt: activityAt(101) },
  ]);
  assert.equal((await api('get', `${personalApi}/unread-count`).expect(200)).body.count, 2);
  await api('delete', `${adminApi}/alert-110`).expect(200);
  assert.equal((await api('get', adminApi).expect(200)).body.pagination.total, expected.length - 1);
  await seed();
  assert.equal((await api('put', `${personalApi}/mark-all-read`).expect(200)).body.count, 2);
  assert.equal(
    (await api('get', `${adminApi}/unread-count`).expect(200)).body.count,
    expected.length
  );
});

test('ticket, reply and review-report events actually reach the staff centre, not the personal bell or its live feed', async () => {
  await seed();
  broadcast.length = 0;
  const ticket = await service.notifyNewTicket(staff, 'Fixture', 't1', 'Request');
  const reply = await service.notifyTicketReply(staff, 'Fixture', 't1', 'Reply');
  const announce = await service.create({ userId: staff, title: 'Personal', message: 'Update' });
  const batch = await service.createBatch([
    { userId: staff, category: 'admin', title: 'Staff', message: 'Batch' },
    { userId: staff, title: 'Mine', message: 'Batch' },
  ]);
  await db.write('reviews', [
    {
      _id: 'review-fixture',
      userId: 'synthetic-author',
      supplierId: 'synthetic-trade',
      reports: [],
    },
  ]);
  await api('post', '/api/reviews/review-fixture/report', buyer)
    .send({ reason: 'other' })
    .expect(200);
  const alerts = (await api('get', adminApi).expect(200)).body.notifications;
  const review = alerts.find(n => n.metadata?.reviewId === 'review-fixture');
  assert.ok(review);
  assert.equal(review.type, 'review');
  assert.equal(review.actionUrl, '/admin-moderation?tab=reviews');
  for (const row of [ticket, reply, review, batch[0]]) {
    assert.ok(alerts.some(n => n.id === row.id && n.category === 'admin'));
  }
  const mine = (await api('get', personalApi).expect(200)).body.notifications.map(n => n.id);
  assert.deepEqual(new Set(mine), new Set([announce.id, batch[1].id, 'ordinary', 'my-support']));
  assert.deepEqual(broadcast, [announce.id, batch[1].id]);
});

test('a failed queue read is reported as unavailable, never as zero outstanding work', async () => {
  const original = db.read;
  db.read = (name, ...args) => {
    if (name === 'contact_enquiries') {
      throw new Error('Fixture queue temporarily unavailable');
    }
    return original(name, ...args);
  };
  try {
    const list = (await api('get', adminApi).expect(503)).body;
    assert.equal(list.ok, false);
    assert.equal(list.unreadCount, undefined);
    const result = await api('get', `${adminApi}/unread-count`).expect(503);
    assert.equal(result.body.ok, false);
    assert.equal(result.body.count, undefined);
  } finally {
    db.read = original;
  }
});

test('the actual staff navbar opens older alerts, honours failed writes and keeps live queues outstanding', async t => {
  const expected = await seed();
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addCookies([{ name: 'token', value: token(), url: origin }]);
  const page = await context.newPage();
  const queueReceipts = [];
  page.on('request', req => {
    if (req.method() === 'PATCH' && req.url().includes('admin-queue-')) {
      queueReceipts.push(req.url());
    }
  });
  const roundTrip = async (path, query, action) => {
    const response = page.waitForResponse(
      resp => {
        const url = new URL(resp.url());
        return url.pathname === path && (!query || query(url.searchParams));
      },
      { timeout: 60000 }
    );
    const [res] = await Promise.all([response, action()]);
    assert.equal(res.status(), 200, `GET ${path}: ${res.status()}`);
    await res.finished();
  };
  const pageTurn = (offset, action) =>
    roundTrip(adminApi, params => Number(params.get('skip')) === offset, action);
  await page.goto(`${origin}/bell-fixture`);
  await pageTurn(0, () => page.locator('#adminNotifBellBtn').click());
  const rows = page.locator('#adminNotifPanelBody .admin-notif-item');
  const older = page.getByRole('button', { name: 'Older', exact: true });
  const newer = page.getByRole('button', { name: 'Newer', exact: true });
  // Resize/rotate with the bell still open, including a short landscape
  // viewport. Both action rows must stay reachable while the list scrolls.
  await expect(rows.first()).toHaveAttribute('data-notif-id', expected[0]);
  await pageTurn(20, () => older.click());
  await expect(rows.first()).toHaveAttribute('data-notif-id', expected[20]);
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [844, 390],
    [768, 1024],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    const geometry = await page.evaluate(async () => {
      // Read the actual post-resize layout after rendering, not against a
      // 5-second assertion clock that includes time waiting for a CPU slot.
      await new Promise(resolve =>
        globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))
      );
      const { document, innerHeight, innerWidth } = globalThis;
      const rect = id => document.getElementById(id).getBoundingClientRect();
      const panel = rect('adminNotifPanel');
      const bell = rect('adminNotifBellBtn');
      const body = document.getElementById('adminNotifPanelBody');
      const controls = ['adminNotifNewer', 'adminNotifOlder', 'adminNotifMarkAllBtn'].map(rect);
      const tickets = document.querySelector('.admin-notif-footer-link').getBoundingClientRect();
      return {
        inside: panel.left >= 8 && panel.right <= innerWidth - 8 && panel.bottom <= innerHeight - 8,
        anchored: panel.top >= bell.bottom && panel.top - bell.bottom < 16,
        scrolls: body.clientHeight > 44 && body.scrollHeight > body.clientHeight,
        targets: [...controls, tickets].every(
          r =>
            r.width >= 44 &&
            r.height >= 44 &&
            r.left >= panel.left &&
            r.right <= panel.right &&
            r.bottom <= panel.bottom
        ),
        noOverflow: document.documentElement.scrollWidth <= innerWidth,
      };
    });
    assert.deepEqual(
      geometry,
      {
        inside: true,
        anchored: true,
        scrolls: true,
        targets: true,
        noOverflow: true,
      },
      `Staff bell at ${width} × ${height}`
    );
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await pageTurn(0, () => newer.click());
  await expect(rows.first()).toHaveAttribute('data-notif-id', expected[0]);
  for (let offset = 0; offset <= 120; offset += 20) {
    if (offset) {
      await pageTurn(offset, () => older.click());
    }
    await expect(rows.first()).toHaveAttribute('data-notif-id', expected[offset]);
  }
  await expect(older).toBeHidden();
  await expect(rows.first()).toBeFocused();
  await pageTurn(100, () => newer.click());
  await expect(rows.first()).toHaveAttribute('data-notif-id', expected[100]);
  const target = rows.first();
  const failedWrite = `**/api/admin/notifications/${expected[100]}/read`;
  await page.route(failedWrite, route => route.fulfill({ status: 503, json: { ok: false } }));
  await target.press('Enter');
  await expect(page.locator('#adminNotifStatus')).toHaveText(
    'Could not mark notification as read.'
  );
  await expect(target).toHaveClass(/admin-notif-item--unread/);
  await page.unroute(failedWrite);
  await roundTrip(`${adminApi}/${expected[100]}/read`, null, () => target.press('Enter'));
  await expect(target).not.toHaveClass(/admin-notif-item--unread/);
  await expect(page.locator('#adminNotifStatus')).toBeEmpty();
  await page.route('**/api/admin/notifications/read-all', route =>
    route.fulfill({ status: 503, json: { ok: false } })
  );
  await page.getByRole('button', { name: 'Mark all read' }).click();
  await expect(page.locator('#adminNotifStatus')).toHaveText(
    'Could not mark notifications as read.'
  );
  await expect(page.locator('#adminNotifBadge')).toHaveText('99+');
  await page.unroute('**/api/admin/notifications/read-all');
  await pageTurn(100, () => page.getByRole('button', { name: 'Mark all read' }).click());
  await expect(page.locator('#adminNotifBadge')).toHaveText('2');
  await expect(page.getByRole('button', { name: 'Mark all read' })).toBeDisabled();
  await expect(page.locator('#adminNotifBellBtn')).toHaveAccessibleName('Notifications, 2 unread');
  assert.equal((await api('get', `${personalApi}/unread-count`).expect(200)).body.count, 2);
  await page.locator('#adminNotifBellBtn').click();
  await pageTurn(0, () => page.locator('#adminNotifBellBtn').click());
  await page.locator('[data-notif-id="admin-queue-support-tickets"]').press('Enter');
  await expect(page.getByRole('heading', { name: 'Fixture ticket queue' })).toBeVisible();
  assert.deepEqual(queueReceipts, []);
  assert.equal((await api('get', `${adminApi}/unread-count`).expect(200)).body.count, 2);
});

test('unavailable counts are explicit; Escape and confirmed sign-out discard late staff data', async t => {
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const peer = await context.newPage();
  await peer.goto(`${origin}/admin-tickets`);
  const listPattern = '**/api/admin/notifications?*';
  await page.route('**/api/admin/notifications/unread-count', route =>
    route.fulfill({ status: 503, json: { ok: false } })
  );
  await page.route(listPattern, route => route.fulfill({ status: 503, json: { ok: false } }));
  await page.goto(`${origin}/bell-fixture`);
  const bell = page.locator('#adminNotifBellBtn');
  const panel = page.locator('#adminNotifPanel');
  const badge = page.locator('#adminNotifBadge');
  await expect(bell).toHaveAccessibleName('Notifications, unread count unavailable');
  await expect(badge).toHaveText('?');
  await bell.click();
  await expect(
    panel.getByRole('status').filter({ hasText: 'Could not load notifications.' })
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bell).toBeFocused();
  await page.unroute(listPattern);

  async function heldResponse() {
    let accept;
    const routeReady = new Promise(resolve => {
      accept = resolve;
    });
    await page.route(
      listPattern,
      route => {
        accept(route);
      },
      { times: 1 }
    );
    await bell.click();
    return routeReady;
  }
  async function release(route) {
    const finished = page.waitForEvent(
      'requestfinished',
      req => req.url() === route.request().url()
    );
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        notifications: [alert('Late staff text', 9)],
        pagination: { total: 1 },
        unreadCount: 8,
      },
    });
    await finished;
    await page.evaluate(
      () =>
        new Promise(resolve =>
          globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))
        )
    );
  }
  const onClose = await heldResponse();
  await page.keyboard.press('Escape');
  await expect(bell).toBeFocused();
  await release(onClose);
  await expect(panel).toBeHidden();
  await expect(page.locator('#adminNotifPanelBody')).toBeEmpty();
  await expect(badge).toHaveText('?');

  const onSignOut = await heldResponse();
  await peer.evaluate(() =>
    globalThis.localStorage.setItem('eventflow_logout', String(Date.now()))
  );
  await expect(bell).toBeDisabled();
  await release(onSignOut);
  await expect(panel).toBeHidden();
  await expect(page.locator('#adminNotifPanelBody')).toBeEmpty();
  await expect(badge).toBeHidden();
  await expect(badge).toBeEmpty();
});

test('combined legacy flags plus category predicates are all honoured, including read retries', async () => {
  const legacy = (id, extra) => {
    const record = alert(id, 10, { read: false, ...extra });
    delete record.isRead;
    return record;
  };
  await db.write('tickets', []);
  await db.write('contact_enquiries', []);
  await db.write('notifications', [
    legacy('staff-legacy-unread', { category: null, type: 'ticket', actionUrl: '/admin-tickets' }),
    legacy('staff-legacy-read', { category: 'admin', read: true }),
    legacy('member-legacy-unread', { category: null, type: 'ticket', actionUrl: '/support' }),
    legacy('staff-old-dismissed', { category: 'admin', isDismissed: true }),
  ]);
  const ids = async url => (await api('get', url).expect(200)).body.notifications.map(n => n.id);
  assert.deepEqual(await ids(adminApi + '?unreadOnly=true'), ['staff-legacy-unread']);
  assert.deepEqual(await ids(personalApi + '?unreadOnly=true'), ['member-legacy-unread']);
  const endpoint = adminApi + '/staff-legacy-unread/read';
  await api('patch', endpoint).expect(200);
  const stamp = async () =>
    (await db.read('notifications')).find(row => row.id === 'staff-legacy-unread').readAt;
  const first = await stamp();
  assert.ok(first);
  await api('patch', endpoint).expect(200);
  assert.equal(await stamp(), first);
  assert.equal((await api('post', adminApi + '/read-all').expect(200)).body.count, 0);
  assert.deepEqual(await ids(personalApi + '?unreadOnly=true'), ['member-legacy-unread']);
  assert.equal((await api('put', personalApi + '/mark-all-read').expect(200)).body.count, 1);
  assert.deepEqual(await ids(adminApi + '?unreadOnly=true'), []);
});
