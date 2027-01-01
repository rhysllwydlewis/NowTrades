'use strict';

/**
 * Public calendar publishing is a privilege (explicit permission per trade business). These tests pin that
 * it is enforced SERVER-SIDE on every write path, and that a supplier's private
 * calendar is a separate feature that does not depend on it.
 */

const JWT_SECRET = 'test-secret-for-jest-min-32-characters-long'; // pragma: allowlist secret
process.env.JWT_SECRET = JWT_SECRET;
process.env.NODE_ENV = 'test';

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

jest.mock('../../db-unified', () => require('../helpers/fake-db-unified'));

jest.mock('../../middleware/rateLimits', () => ({
  searchLimiter: (_req, _res, next) => next(),
  apiLimiter: (_req, _res, next) => next(),
  writeLimiter: (_req, _res, next) => next(),
}));

jest.mock('../../middleware/csrf', () => ({
  csrfProtection: (_req, _res, next) => next(),
}));

const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const fakeDb = require('../helpers/fake-db-unified');

const USERS = {
  planner: { id: 'u-planner', role: 'supplier', verified: true, email: 'p@example.com' },
  photographer: { id: 'u-photo', role: 'supplier', verified: true, email: 'ph@example.com' },
  disabledPlanner: { id: 'u-disabled', role: 'supplier', verified: true, email: 'd@example.com' },
  grantedPhotographer: {
    id: 'u-granted',
    role: 'supplier',
    verified: true,
    email: 'g@example.com',
  },
  unapprovedPlanner: {
    id: 'u-unapproved',
    role: 'supplier',
    verified: true,
    email: 'u@example.com',
  },
  unverifiedPlanner: {
    id: 'u-unverified',
    role: 'supplier',
    verified: false,
    email: 'v@example.com',
  },
  customer: { id: 'u-customer', role: 'customer', verified: true, email: 'c@example.com' },
  admin: { id: 'u-admin', role: 'admin', verified: true, email: 'a@example.com' },
};

const SUPPLIERS = [
  {
    id: 's-planner',
    ownerUserId: 'u-planner',
    category: 'Building',
    publicCalendarPublisherOverride: true,
    name: 'Planner',
    approved: true,
    adminNotes: 'secret admin note',
    email: 'biz@example.com',
  },
  { id: 's-photo', ownerUserId: 'u-photo', category: 'Electrical', name: 'Photo', approved: true },
  {
    id: 's-disabled',
    ownerUserId: 'u-disabled',
    category: 'Roofing',
    name: 'Disabled',
    approved: true,
    publicCalendarPublisherOverride: false,
  },
  {
    id: 's-granted',
    ownerUserId: 'u-granted',
    category: 'Electrical',
    name: 'Granted',
    approved: true,
    publicCalendarPublisherOverride: true,
  },
  {
    id: 's-unapproved',
    ownerUserId: 'u-unapproved',
    category: 'Building',
    publicCalendarPublisherOverride: true,
    name: 'Unapproved',
    approved: false,
  },
  {
    id: 's-unverified',
    ownerUserId: 'u-unverified',
    category: 'Building',
    publicCalendarPublisherOverride: true,
    name: 'Unverified',
    approved: true,
  },
];

const OWN_EVENT = {
  id: 'pce_own',
  title: 'Autumn Fayre',
  startDate: '2027-03-01T10:00:00.000Z',
  createdByUserId: 'u-planner',
  status: 'pending_review',
};

/**
 * Cookie header for a user.
 *
 * @param {Object} user - One of USERS
 * @returns {string} Cookie header value
 */
function cookieFor(user) {
  return `token=${jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET)}`;
}

/**
 * Build an app with the public calendar and the private calendar routers mounted.
 *
 * @returns {Object} Express app
 */
function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/public-calendar', require('../../routes/public-calendar'));
  app.use('/api/me/calendar-entries', require('../../routes/customer-calendar'));
  return app;
}

/**
 * Send a request as a user.
 *
 * @param {string} method - HTTP method
 * @param {string} url - Path
 * @param {Object} user - One of USERS
 * @param {Object} [body] - JSON body
 * @returns {Promise<Object>} supertest response
 */
function send(method, url, user, body) {
  const req = request(buildApp())[method](url).set('Cookie', cookieFor(user));
  return body ? req.send(body) : req;
}

const NEW_EVENT = {
  title: 'Open day',
  startDate: '2027-05-01T10:00:00.000Z',
  endDate: '2027-05-01T16:00:00.000Z',
  location: 'Cardiff',
  description: 'Come and see us',
  category: 'Showcase',
};

/**
 * Switch the "require admin approval" setting.
 *
 * @param {boolean} required - Whether approval is required
 * @returns {void}
 */
function setApprovalRequired(required) {
  const original = fakeDb.read.getMockImplementation();
  fakeDb.read.mockImplementation(async name =>
    name === 'settings' ? { features: { requirePublicCalendarApproval: required } } : original(name)
  );
}

const REAL_READ = fakeDb.read.getMockImplementation();

beforeEach(() => {
  // setApprovalRequired() wraps read(); put the double's own read back so one test's setting
  // (and its failure simulation) cannot leak into the next.
  fakeDb.read.mockImplementation(REAL_READ);
  fakeDb.__reset({
    users: Object.values(USERS),
    suppliers: SUPPLIERS,
    public_calendar_events: [OWN_EVENT],
    public_calendar_publisher_requests: [],
    customer_calendar_entries: [],
  });
});

describe('every publish path checks the category rule on the server', () => {
  const NOT_AVAILABLE = 'PUBLIC_CALENDAR_PUBLISHING_NOT_AVAILABLE';

  it.each([
    ['post', '/api/public-calendar/events', NEW_EVENT],
    ['put', '/api/public-calendar/events/pce_own', { title: 'Renamed' }],
    ['delete', '/api/public-calendar/events/pce_own', undefined],
  ])('refuses a non-publisher supplier on %s %s', async (method, url, body) => {
    const res = await send(method, url, USERS.photographer, body);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe(NOT_AVAILABLE);
    expect(res.body.scope).toBe('public_calendar');
    expect(res.body.message).toBe(
      "Public calendar publishing isn't available for your supplier type. Your private calendar is not affected."
    );
  });

  it('does not let a non-publisher create, change or remove anything', async () => {
    await send('post', '/api/public-calendar/events', USERS.photographer, NEW_EVENT);
    await send('put', '/api/public-calendar/events/pce_own', USERS.photographer, { title: 'x' });
    await send('delete', '/api/public-calendar/events/pce_own', USERS.photographer);

    const events = fakeDb.__store().public_calendar_events;
    expect(events).toHaveLength(1);
    expect(events[0].title).toBe('Autumn Fayre');
  });

  it('an admin override of false blocks publishing, with its own message', async () => {
    const res = await send('post', '/api/public-calendar/events', USERS.disabledPlanner, NEW_EVENT);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe(NOT_AVAILABLE);
    expect(res.body.message).toMatch(/disabled for this supplier account by an administrator/);
  });

  it('an admin override of true lets another category publish', async () => {
    const res = await send(
      'post',
      '/api/public-calendar/events',
      USERS.grantedPhotographer,
      NEW_EVENT
    );

    expect(res.status).toBe(201);
    expect(res.body.event.createdByUserId).toBe('u-granted');
  });

  it('a trade with an explicit grant can publish', async () => {
    const res = await send('post', '/api/public-calendar/events', USERS.planner, NEW_EVENT);

    expect(res.status).toBe(201);
  });

  it.each([
    ['post', '/api/public-calendar/events', NEW_EVENT],
    ['put', '/api/public-calendar/events/pce_own', { title: 'x' }],
    ['delete', '/api/public-calendar/events/pce_own', undefined],
    ['post', '/api/public-calendar/publisher-request', { reason: 'We run fayres' }],
  ])('needs an approved supplier on %s %s', async (method, url, body) => {
    const res = await send(method, url, USERS.unapprovedPlanner, body);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SUPPLIER_NOT_APPROVED');
  });

  it.each([
    ['post', '/api/public-calendar/events', NEW_EVENT],
    ['put', '/api/public-calendar/events/pce_own', { title: 'x' }],
    ['delete', '/api/public-calendar/events/pce_own', undefined],
    ['post', '/api/public-calendar/publisher-request', { reason: 'We run fayres' }],
  ])('needs a verified email on %s %s', async (method, url, body) => {
    const res = await send(method, url, USERS.unverifiedPlanner, body);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it.each([
    ['post', '/api/public-calendar/events', NEW_EVENT],
    ['put', '/api/public-calendar/events/pce_own', { title: 'x' }],
    ['delete', '/api/public-calendar/events/pce_own', undefined],
  ])('refuses a customer on %s %s', async (method, url, body) => {
    const res = await send(method, url, USERS.customer, body);

    expect(res.status).toBe(403);
  });

  it('a publisher cannot edit or delete another supplier events', async () => {
    fakeDb.__store().public_calendar_events.push({
      ...OWN_EVENT,
      id: 'pce_other',
      createdByUserId: 'u-granted',
    });

    const put = await send('put', '/api/public-calendar/events/pce_other', USERS.planner, {
      title: 'Hijacked',
    });
    const del = await send('delete', '/api/public-calendar/events/pce_other', USERS.planner);

    expect(put.status).toBe(403);
    expect(del.status).toBe(403);
    expect(fakeDb.__store().public_calendar_events.find(e => e.id === 'pce_other').title).toBe(
      'Autumn Fayre'
    );
  });
});

describe('publishing cannot bypass admin approval by editing', () => {
  it('queues a new event for review when approval is required', async () => {
    setApprovalRequired(true);

    const res = await send('post', '/api/public-calendar/events', USERS.planner, NEW_EVENT);

    expect(res.status).toBe(201);
    expect(res.body.event.status).toBe('pending_review');
  });

  it('refuses to flip a pending event to published when approval is required', async () => {
    setApprovalRequired(true);

    const res = await send('put', '/api/public-calendar/events/pce_own', USERS.planner, {
      status: 'published',
    });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PUBLIC_CALENDAR_APPROVAL_REQUIRED');
    expect(fakeDb.__store().public_calendar_events[0].status).toBe('pending_review');
  });

  it('refuses the same via draft then published', async () => {
    setApprovalRequired(true);
    fakeDb.__store().public_calendar_events[0].status = 'draft';

    const res = await send('put', '/api/public-calendar/events/pce_own', USERS.planner, {
      status: 'published',
    });

    expect(res.status).toBe(403);
  });

  it('lets the supplier edit an already published event without re-approval', async () => {
    setApprovalRequired(true);
    fakeDb.__store().public_calendar_events[0].status = 'published';

    const res = await send('put', '/api/public-calendar/events/pce_own', USERS.planner, {
      status: 'published',
      title: 'Autumn Fayre 2',
    });

    expect(res.status).toBe(200);
  });

  it('lets the supplier publish directly when approval is not required', async () => {
    setApprovalRequired(false);

    const res = await send('put', '/api/public-calendar/events/pce_own', USERS.planner, {
      status: 'published',
    });

    expect(res.status).toBe(200);
    expect(res.body.event.status).toBe('published');
  });

  it('lets an admin publish whatever the setting', async () => {
    setApprovalRequired(true);

    const res = await send('put', '/api/public-calendar/events/pce_own', USERS.admin, {
      status: 'published',
    });

    expect(res.status).toBe(200);
  });
});

describe('calendar account and version continuity', () => {
  it('rejects an explicit guest request when a signed-in account is active', async () => {
    const response = await request(buildApp())
      .get('/api/public-calendar/events')
      .set('Cookie', cookieFor(USERS.admin))
      .set('X-Public-Calendar-Account', 'guest');
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('CALENDAR_ACCOUNT_CHANGED');
  });

  it.each([
    '2027-02-29T10:30:00Z',
    '2027-04-31T09:00:00+01:00',
    '2027-01-01T24:00:00Z',
    '2027-02-30',
  ])('rejects invalid calendar dates %s', async startDate => {
    const response = await send('post', '/api/public-calendar/events', USERS.planner, {
      ...NEW_EVENT,
      startDate,
    });
    expect(response.status).toBe(400);
  });

  it('lets staff create, edit, publish, unpublish, republish, cancel and delete a newly created event', async () => {
    const route = '/api/public-calendar/events';
    const created = await send('post', route, USERS.admin, {
      ...NEW_EVENT,
      status: 'pending_review',
    });
    expect(created.status).toBe(201);
    let current = created.body.event;
    const path = `${route}/${current.id}`;
    for (const changes of [
      { title: 'Updated open day' },
      { status: 'published' },
      { status: 'draft' },
      { status: 'published' },
      { status: 'cancelled', cancelledReason: 'Synthetic reason' },
    ]) {
      const response = await send('put', path, USERS.admin, {
        ...changes,
        expectedUpdatedAt: current.updatedAt,
      });
      expect(response.status).toBe(200);
      expect(response.body.event).toMatchObject(changes);
      expect(Date.parse(response.body.event.updatedAt)).toBeGreaterThan(
        Date.parse(current.updatedAt)
      );
      current = response.body.event;
    }
    expect(
      (await send('delete', path, USERS.admin, { expectedUpdatedAt: created.body.event.updatedAt }))
        .status
    ).toBe(409);
    expect(
      (await send('delete', path, USERS.admin, { expectedUpdatedAt: current.updatedAt })).status
    ).toBe(200);
    expect(
      fakeDb.__store().public_calendar_events.find(row => row.id === current.id)
    ).toBeUndefined();
  });

  it('rejects a stale editor version after updating a legacy unversioned record', async () => {
    const current = await send('put', '/api/public-calendar/events/pce_own', USERS.planner, {
      title: 'Current title',
      expectedUpdatedAt: null,
    });
    expect(current.status).toBe(200);
    expect(current.body.event.updatedAt).toEqual(expect.any(String));
    const stale = await send('put', '/api/public-calendar/events/pce_own', USERS.planner, {
      title: 'Stale title',
    });
    expect(stale.status).toBe(409);
    expect(fakeDb.__store().public_calendar_events[0].title).toBe('Current title');
    const fresh = await send('put', '/api/public-calendar/events/pce_own', USERS.planner, {
      title: 'Fresh title',
      expectedUpdatedAt: current.body.event.updatedAt,
    });
    expect(fresh.status).toBe(200);
    expect(Date.parse(fresh.body.event.updatedAt)).toBeGreaterThan(
      Date.parse(current.body.event.updatedAt)
    );
    const staleDelete = await send('delete', '/api/public-calendar/events/pce_own', USERS.planner, {
      expectedUpdatedAt: current.body.event.updatedAt,
    });
    expect(staleDelete.status).toBe(409);
    expect(fakeDb.__store().public_calendar_events).toHaveLength(1);
    const freshDelete = await send('delete', '/api/public-calendar/events/pce_own', USERS.planner, {
      expectedUpdatedAt: fresh.body.event.updatedAt,
    });
    expect(freshDelete.status).toBe(200);
    expect(fakeDb.__store().public_calendar_events).toHaveLength(0);
  });
});

describe('publisher access request', () => {
  it('does not return the supplier document (admin notes, contact email)', async () => {
    const res = await send('get', '/api/public-calendar/publisher-request', USERS.planner);

    expect(res.status).toBe(200);
    expect(res.body.supplier).toEqual({
      id: 's-planner',
      name: 'Planner',
      category: 'Building',
      publicCalendarPublisherOverride: true,
    });
    expect(JSON.stringify(res.body)).not.toContain('secret admin note');
    expect(JSON.stringify(res.body)).not.toContain('biz@example.com');
    expect(res.body.canPublish).toBe(true);
  });

  it('reports canPublish false for a non-publisher and true after an override', async () => {
    const before = await send('get', '/api/public-calendar/publisher-request', USERS.photographer);
    const granted = await send(
      'get',
      '/api/public-calendar/publisher-request',
      USERS.grantedPhotographer
    );

    expect(before.body.canPublish).toBe(false);
    expect(granted.body.canPublish).toBe(true);
    expect(granted.body.supplier.publicCalendarPublisherOverride).toBe(true);
  });

  it('lets an approved non-publisher request access, and only an admin can grant it', async () => {
    const created = await send(
      'post',
      '/api/public-calendar/publisher-request',
      USERS.photographer,
      {
        reason: 'We host open days',
      }
    );
    expect(created.status).toBe(201);

    const selfApprove = await send(
      'post',
      `/api/public-calendar/publisher-requests/${created.body.request.id}/approve`,
      USERS.photographer,
      {}
    );
    expect(selfApprove.status).toBe(403);

    const approved = await send(
      'post',
      `/api/public-calendar/publisher-requests/${created.body.request.id}/approve`,
      USERS.admin,
      {}
    );
    expect(approved.status).toBe(200);
    expect(
      fakeDb.__store().suppliers.find(supplier => supplier.id === 's-photo')
        .publicCalendarPublisherOverride
    ).toBe(true);
  });

  it('decides a pending request once and reports a later deliberate revoke without regranting', async () => {
    const created = await send(
      'post',
      '/api/public-calendar/publisher-request',
      USERS.photographer,
      { reason: 'Trade demonstration' }
    );
    expect(created.status).toBe(201);
    const row = created.body.request;
    const path = `/api/public-calendar/publisher-requests/${row.id}`;
    const stale = await send('post', `${path}/approve`, USERS.admin, { expectedUpdatedAt: 'old' });
    expect(stale.status).toBe(409);
    const first = await send('post', `${path}/approve`, USERS.admin, {
      expectedUpdatedAt: row.updatedAt ?? null,
      reason: 'Accepted',
    });
    expect(first.body).toMatchObject({
      changed: true,
      canPublish: true,
      request: { status: 'approved', adminReason: 'Accepted' },
    });
    const grant = fakeDb.__store().suppliers.find(s => s.id === 's-photo');
    grant.publicCalendarPublisherOverride = false; // separate deliberate revoke fixture
    const replay = await send('post', `${path}/approve`, USERS.admin, {
      expectedUpdatedAt: row.updatedAt ?? null,
      reason: 'Different reason',
    });
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({
      changed: false,
      canPublish: false,
      request: { status: 'approved', adminReason: 'Accepted' },
    });
    const opposite = await send('post', `${path}/reject`, USERS.admin, {});
    expect(opposite.status).toBe(409);
    expect(opposite.body).toMatchObject({ canPublish: false, request: { status: 'approved' } });
    expect(
      fakeDb.__store().suppliers.find(s => s.id === 's-photo').publicCalendarPublisherOverride
    ).toBe(false);
    const supplier = await send(
      'get',
      '/api/public-calendar/publisher-request',
      USERS.photographer
    );
    expect(supplier.body).toMatchObject({
      canPublish: false,
      requests: [expect.objectContaining({ status: 'approved' })],
    });
  });

  it('commits calendar override and audit together; no-op, stale, missing and failed writes do not claim a new change', async () => {
    const route = require('../../routes/supplier-admin');
    fakeDb.uid = jest.fn(prefix => `${prefix}_fixture_${fakeDb.uid.mock.calls.length}`);
    const pass = (_req, _res, next) => next();
    route.initializeDependencies({
      dbUnified: fakeDb,
      authRequired: (req, _res, next) => {
        req.user = USERS.admin;
        next();
      },
      roleRequired: () => pass,
      csrfProtection: pass,
      supplierIsProActive: () => false,
      AI_ENABLED: false,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/admin', route);
    const call = (body, id = 's-photo') =>
      request(app).put(`/api/admin/suppliers/${id}/calendar-override`).send(body);
    const enabled = await call({ override: true, expectedOverride: null, expectedUpdatedAt: null });
    expect(enabled.status).toBe(200);
    expect(enabled.body).toMatchObject({
      ok: true,
      changed: true,
      canPublish: true,
      defaultCanPublish: false,
      publicCalendarPublisherOverride: true,
    });
    expect(fakeDb.__store().audit_logs).toHaveLength(1);
    const noChange = await call({
      override: true,
      expectedOverride: true,
      expectedUpdatedAt: enabled.body.updatedAt,
    });
    expect(noChange.body).toMatchObject({ changed: false, canPublish: true });
    expect(fakeDb.__store().audit_logs).toHaveLength(1);
    expect(
      (await call({ override: false, expectedOverride: null, expectedUpdatedAt: null })).status
    ).toBe(409);
    expect(
      (await call({ override: false, expectedOverride: null, expectedUpdatedAt: null }, 'missing'))
        .status
    ).toBe(404);
    fakeDb.__failOn('audit_logs');
    const failed = await call({
      override: false,
      expectedOverride: true,
      expectedUpdatedAt: enabled.body.updatedAt,
    });
    expect(failed.status).toBe(500);
    fakeDb.__failOn();
    expect(fakeDb.__store().suppliers.find(s => s.id === 's-photo')).toMatchObject({
      publicCalendarPublisherOverride: true,
      updatedAt: enabled.body.updatedAt,
    });
    const disabled = await call({
      override: false,
      expectedOverride: true,
      expectedUpdatedAt: enabled.body.updatedAt,
    });
    expect(disabled.body).toMatchObject({ changed: true, canPublish: false });
    const cleared = await call({
      override: null,
      expectedOverride: false,
      expectedUpdatedAt: disabled.body.updatedAt,
    });
    expect(cleared.body).toMatchObject({
      changed: true,
      canPublish: false,
      publicCalendarPublisherOverride: null,
    });
    expect(fakeDb.__store().audit_logs).toHaveLength(3);
  });

  it('rolls back a publisher approval if the supplier grant fails', async () => {
    const created = await send(
      'post',
      '/api/public-calendar/publisher-request',
      USERS.photographer,
      { reason: 'Trade demonstration' }
    );
    expect(created.status).toBe(201);
    fakeDb.__failOn('suppliers');
    const response = await send(
      'post',
      `/api/public-calendar/publisher-requests/${created.body.request.id}/approve`,
      USERS.admin,
      {}
    );
    fakeDb.__failOn();
    expect(response.status).toBe(500);
    expect(fakeDb.__store().public_calendar_publisher_requests[0].status).toBe('pending');
  });

  it('refuses a customer and an existing publisher', async () => {
    const customer = await send('post', '/api/public-calendar/publisher-request', USERS.customer, {
      reason: 'x',
    });
    const publisher = await send('post', '/api/public-calendar/publisher-request', USERS.planner, {
      reason: 'x',
    });

    expect(customer.status).toBe(403);
    expect(publisher.status).toBe(400);
  });
});

describe('the private calendar is separate and always available', () => {
  const ENTRY = { title: 'Venue visit', type: 'appointment', date: '2027-06-15', time: '14:00' };

  it.each([
    ['photographer (not a publisher)', USERS.photographer],
    ['publisher-disabled planner', USERS.disabledPlanner],
    ['planner', USERS.planner],
  ])('lets the %s create, list and delete private entries', async (_label, user) => {
    const created = await send('post', '/api/me/calendar-entries', user, ENTRY);
    expect(created.status).toBe(201);

    const list = await send('get', '/api/me/calendar-entries', user);
    expect(list.body.entries).toHaveLength(1);

    const removed = await send('delete', `/api/me/calendar-entries/${created.body.entry.id}`, user);
    expect(removed.status).toBe(200);
  });

  it('does not make private entries public', async () => {
    await send('post', '/api/me/calendar-entries', USERS.photographer, ENTRY);

    const publicList = await request(buildApp()).get('/api/public-calendar/events');

    expect(JSON.stringify(publicList.body)).not.toContain('Venue visit');
  });

  it('needs a verified email, as for every account', async () => {
    const res = await send('post', '/api/me/calendar-entries', USERS.unverifiedPlanner, ENTRY);

    expect(res.status).toBe(403);
  });
});

describe('database failures are not read as "allowed" or "no profile"', () => {
  it('queues a new event for review when the approval setting cannot be read (fails closed), and says why', async () => {
    fakeDb.read.mockClear();
    fakeDb.__failOn('settings');

    const res = await send('post', '/api/public-calendar/events', USERS.planner, NEW_EVENT);
    fakeDb.__failOn();

    expect(res.status).toBe(201);
    expect(res.body.event.status).toBe('pending_review');
    expect(res.body.notice).toMatch(/approval setting could not be read/);
    // Asserted here, outside the code under test (which would swallow a failed expect): the read
    // asked for errors to be thrown, which is the only reason the failure was seen at all.
    const settingsReads = fakeDb.read.mock.calls.filter(call => call[0] === 'settings');
    expect(settingsReads.length).toBeGreaterThan(0);
    settingsReads.forEach(call => expect(call[1]).toEqual({ throwOnError: true }));
  });

  it('a normal create carries no such notice', async () => {
    const res = await send('post', '/api/public-calendar/events', USERS.planner, NEW_EVENT);

    expect(res.status).toBe(201);
    expect(res.body.notice).toBeUndefined();
  });

  it('answers 503, not a misleading 403, when publishing an edit and the approval setting cannot be read', async () => {
    fakeDb.__store().public_calendar_events[0].status = 'draft';
    fakeDb.__failOn('settings');

    const res = await send('put', '/api/public-calendar/events/pce_own', USERS.planner, {
      status: 'published',
    });
    fakeDb.__failOn();

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PUBLIC_CALENDAR_SETTING_UNAVAILABLE');
    expect(fakeDb.__store().public_calendar_events[0].status).toBe('draft');
  });

  it('answers 500, not "No supplier profile found", when the supplier lookup fails', async () => {
    fakeDb.__failOn('suppliers');

    const res = await send('get', '/api/public-calendar/publisher-request', USERS.planner);
    fakeDb.__failOn();

    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('No supplier profile');
  });
});
