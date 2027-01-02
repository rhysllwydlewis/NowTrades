'use strict';

/**
 * Admin audit Group 7 (smaller items): contact-form text stored as typed, signup counts for
 * Analytics, deep links, Locations, retired pages and the small page fixes.
 */

const fs = require('fs');
const path = require('path');

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, res, next) => {
    req.user = { id: 'admin-1', email: 'admin@example.com', role: 'admin' };
    next();
  },
  roleRequired: () => (req, res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (req, res, next) => next() }));
jest.mock('../../middleware/audit', () => {
  const actual = jest.requireActual('../../middleware/audit');
  return { ...actual, auditLog: jest.fn().mockResolvedValue({}) };
});
const mockStore = {};
jest.mock('../../db-unified', () => ({
  read: jest.fn(async name => {
    if (mockStore.failRead === name) throw new Error('Synthetic source unavailable');
    return mockStore[name] || [];
  }),
  readAdminReportFields: jest.fn(async report => {
    const { reportSpec, projectReportRows } = require('../../utils/adminReportFields');
    const { collection } = reportSpec(report);
    if (mockStore.failRead === collection) throw new Error('Synthetic source unavailable');
    return projectReportRows(report, mockStore[collection] || []);
  }),
  count: jest.fn(async (name, filter) => {
    if (mockStore.failCount === name) throw new Error('Synthetic count unavailable');
    return (mockStore[name] || []).filter(row =>
      name === 'conversations_v4'
        ? row.messageCount > filter.messageCount.$gt
        : row.isDeleted === filter.isDeleted
    ).length;
  }),
  findOne: jest.fn(),
  find: jest.fn(),
  updateOne: jest.fn(),
  uid: jest.fn(prefix => `${prefix}_1`),
}));

const ROOT = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const PAGES = 'public/assets/js/pages/';

jest.mock('../../services/notifyAdmins.service', () => ({ notifyAdmins: jest.fn() }));
jest.mock('../../services/supplierEnquiryNotifier', () => ({
  notifySupplierOfEnquiry: jest.fn(),
}));
jest.mock('../../utils/appWebSocket', () => ({ getAppWebSocketServer: () => null }));
jest.mock('../../utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const adminRoutes = require('../../routes/admin');

describe('Contact form stores what was typed', () => {
  const saved = {};
  let app;

  beforeEach(() => {
    Object.keys(saved).forEach(key => delete saved[key]);
    const contact = require('../../routes/contact');
    contact.initializeDependencies({
      dbUnified: {
        insertOne: jest.fn(async (collection, doc) => {
          saved[collection] = doc;
          return doc;
        }),
        read: jest.fn(async () => [{ id: 'sup_1', name: 'Venue' }]),
      },
      writeLimiter: (req, res, next) => next(),
      verifyAltcha: jest.fn(async () => ({ success: true })),
    });
    app = express();
    app.use(express.json());
    app.use('/api/v1', contact);
  });

  it("keeps an apostrophe and an ampersand as they were typed (no 'Can&#x27;t')", async () => {
    await request(app)
      .post('/api/v1/contact')
      .send({
        name: "Rhys O'Neil & Co",
        email: 'rhys@example.test',
        subject: "Can't make it <soon>",
        message: 'Tom & Jerry say "hi"',
      })
      .expect(200);

    expect(saved.contact_enquiries.senderName).toBe("Rhys O'Neil & Co");
    expect(saved.contact_enquiries.subject).toBe("Can't make it <soon>");
    expect(saved.contact_enquiries.message).toBe('Tom & Jerry say "hi"');
  });

  it('does the same for an enquiry to a supplier', async () => {
    await request(app)
      .post('/api/v1/contact-supplier')
      .send({
        name: "Ann O'Brien",
        email: 'ann@example.test',
        message: "We'd like a quote & a call",
        supplierId: 'sup_1',
      })
      .expect(200);

    expect(saved.enquiries.senderName).toBe("Ann O'Brien");
    expect(saved.enquiries.message).toBe("We'd like a quote & a call");
  });
});

describe('GET /api/admin/metrics counts new accounts, so Analytics does not download every user', () => {
  const daysAgo = days => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  it('reports sign-ups in the last 7 and 30 days', async () => {
    Object.keys(mockStore).forEach(key => delete mockStore[key]);
    mockStore.users = [
      { id: 'a', role: 'customer', createdAt: daysAgo(1) },
      { id: 'b', role: 'customer', createdAt: daysAgo(6) },
      { id: 'c', role: 'supplier', createdAt: daysAgo(20) },
      { id: 'd', role: 'customer', createdAt: daysAgo(90) },
      { id: 'e', role: 'customer' },
      { id: 'f', role: 'customer', createdAt: 'not a date' },
    ];
    const server = express();
    server.use(express.json());
    server.use('/api/admin', adminRoutes);
    const res = await request(server).get('/api/admin/metrics').expect(200);
    expect(res.body.counts.usersTotal).toBe(6);
    expect(res.body.counts.signupsLast7Days).toBe(2);
    expect(res.body.counts.signupsLast30Days).toBe(3);
  });

  it('counts only active service records and gives the same active set to the destination; aggregates all 37 recent signups', async () => {
    Object.keys(mockStore).forEach(key => delete mockStore[key]);
    mockStore.users = [
      ...Array.from({ length: 37 }, (_, i) => ({
        id: `recent-${i}`,
        role: 'customer',
        createdAt: daysAgo(i < 25 ? 2 : 20),
      })),
      { id: 'future', role: 'customer', createdAt: daysAgo(-3) },
      { id: 'old', role: 'customer', createdAt: daysAgo(31) },
    ];
    mockStore.packages = [
      { id: 'active-a', approved: true },
      { id: 'active-b', approved: true, status: 'active' },
      { id: 'pending', approved: false },
      { id: 'paused', approved: true, paused: true },
      { id: 'retired', approved: true, status: 'retired' },
      { id: 'archived', approved: true, archivedAt: daysAgo(1) },
      { id: 'fixture', approved: true, isTest: true },
    ];
    const server = express();
    server.use('/api/admin', adminRoutes);
    const metrics = await request(server).get('/api/admin/metrics').expect(200);
    expect(metrics.body.counts).toMatchObject({
      packagesTotal: 7,
      activePackages: 2,
      signupsLast7Days: 25,
      signupsLast30Days: 37,
    });
    const active = await request(server).get('/api/admin/packages?state=active').expect(200);
    expect(active.body.items.map(row => row.id)).toEqual(['active-a', 'active-b']);
    expect(active.body.items).toHaveLength(metrics.body.counts.activePackages);
    const all = await request(server).get('/api/admin/packages').expect(200);
    expect(all.body.items).toHaveLength(metrics.body.counts.packagesTotal);
  });

  it('counts only current messenger collections and preserves other totals if one count is unavailable', async () => {
    Object.keys(mockStore).forEach(key => delete mockStore[key]);
    mockStore.users = [{ id: 'fixture', role: 'customer' }];
    mockStore.messages = [{ id: 'legacy-duplicate' }, { id: 'legacy-only' }];
    mockStore.threads = [{ id: 'legacy-thread' }];
    mockStore.conversations_v4 = [{ messageCount: 2 }, { messageCount: 0 }, { messageCount: 1 }];
    mockStore.chat_messages_v4 = [
      { isDeleted: false },
      { isDeleted: true },
      { isDeleted: false },
      { isDeleted: false },
    ];
    const db = require('../../db-unified');
    db.read.mockClear();
    db.count.mockClear();
    const server = express();
    server.use('/api/admin', adminRoutes);
    const report = await request(server).get('/api/admin/metrics').expect(200);
    expect(report.body.counts).toMatchObject({ threadsTotal: 2, messagesTotal: 3, usersTotal: 1 });
    expect(db.read.mock.calls.map(([name]) => name)).not.toContain('messages');
    expect(db.read.mock.calls.map(([name]) => name)).not.toContain('threads');
    expect(db.count.mock.calls).toEqual([
      [
        'conversations_v4',
        { messageCount: { $gt: 0 } },
        { throwOnError: true, requireCurrent: true },
      ],
      ['chat_messages_v4', { isDeleted: false }, { throwOnError: true, requireCurrent: true }],
    ]);
    mockStore.failCount = 'chat_messages_v4';
    const partial = await request(server).get('/api/admin/metrics').expect(200);
    expect(partial.body.counts).toMatchObject({
      threadsTotal: 2,
      messagesTotal: null,
      usersTotal: 1,
    });
    delete mockStore.failCount;
    mockStore.chat_messages_v4 = [];
    const empty = await request(server).get('/api/admin/metrics').expect(200);
    expect(empty.body.counts.messagesTotal).toBe(0);
  });

  it('distinguishes effective Pro and Pro+ access and identifies billing, trial, grant and local evidence', async () => {
    Object.keys(mockStore).forEach(key => delete mockStore[key]);
    const future = daysAgo(-30),
      past = daysAgo(1);
    const { buildSupplierProGrantUpdate } = require('../../utils/supplierProGrant');
    const legacyGrant = buildSupplierProGrantUpdate({
      tier: 'pro',
      expiresAt: future,
      grantedBy: 'fixture-admin',
    });
    // Preserve the existing strict plan contract for old explicit, audited grants
    // whose tier is not the exact higher-tier label.
    legacyGrant.subscription.tier = 'legacy-plan';
    mockStore.suppliers = [
      { ownerUserId: 'lower' },
      { ownerUserId: 'higher', isPro: false },
      { ownerUserId: 'trial' },
      {
        ownerUserId: 'grant',
        ...buildSupplierProGrantUpdate({
          tier: 'pro_plus',
          expiresAt: future,
          grantedBy: 'fixture-admin',
        }),
      },
      { ownerUserId: 'legacy-grant', ...legacyGrant },
      { ownerUserId: 'local' },
      { ownerUserId: 'stale', isPro: true, subscriptionTier: 'pro_plus' },
      { ownerUserId: 'expired', isPro: true },
      { ownerUserId: 'revoked', isPro: true, subscription: { status: 'active', tier: 'pro_plus' } },
    ];
    const sub = (userId, plan, fields = {}) => ({
      userId,
      plan,
      status: 'active',
      stripeSubscriptionId: 'sub-fixture-' + userId,
      currentPeriodEnd: future,
      ...fields,
    });
    mockStore.subscriptions = [
      sub('lower', 'pro'),
      sub('higher', 'pro', { updatedAt: future }),
      sub('higher', 'pro_plus', { updatedAt: past }),
      sub('trial', 'pro_plus', { status: 'trialing', trialEnd: future }),
      sub('local', 'pro', { stripeSubscriptionId: null, currentPeriodEnd: null }),
      sub('expired', 'pro_plus', { currentPeriodEnd: past }),
      sub('revoked', 'pro_plus', { status: 'canceled' }),
    ];
    const server = express();
    server.use('/api/admin', adminRoutes);
    const result = await request(server).get('/api/admin/metrics').expect(200);
    expect(result.body.counts).toMatchObject({
      proSuppliers: 3,
      proPlusSuppliers: 3,
      supplierPlanBreakdown: {
        pro: { billing: 1, local: 1, trial: 0, grant: 1 },
        pro_plus: { billing: 1, local: 0, trial: 1, grant: 1 },
      },
    });
    mockStore.failRead = 'subscriptions';
    const partial = await request(server).get('/api/admin/metrics').expect(200);
    expect(partial.body.counts).toMatchObject({
      suppliersTotal: 9,
      proSuppliers: null,
      proPlusSuppliers: null,
      supplierPlanBreakdown: null,
    });
    delete mockStore.failRead;
  });

  it('keeps valid 14-day growth buckets with bad historical signup and plan dates', async () => {
    Object.keys(mockStore).forEach(key => delete mockStore[key]);
    const validDate = daysAgo(2);
    const bucket = validDate.slice(0, 10);
    mockStore.users = [
      { id: 'fixture-good', createdAt: validDate },
      { id: 'fixture-old', createdAt: daysAgo(90) },
      { id: 'fixture-bad-old', createdAt: '1999-not-a-date' },
      { id: 'fixture-missing' },
    ];
    mockStore.plans = [
      { id: 'fixture-plan-good-a', createdAt: validDate },
      { id: 'fixture-plan-good-b', createdAt: validDate },
      { id: 'fixture-plan-bad-old', createdAt: '2001-02-29' },
    ];
    const server = express();
    server.use('/api/admin', adminRoutes);
    const result = await request(server).get('/api/admin/metrics/timeseries').expect(200);
    expect(result.body.series).toHaveLength(14);
    expect(result.body.series.find(row => row.date === bucket)).toEqual({
      date: bucket,
      signups: 1,
      plans: 2,
    });
    expect(result.body.coverage).toEqual({
      timeZone: 'UTC',
      unknownSignupDates: 2,
      unknownPlanDates: 1,
    });
    expect(JSON.stringify(result.body)).not.toContain('fixture-');
  });

  it.each(['/metrics', '/metrics/timeseries'])(
    'fails an unavailable source on %s without manufacturing a healthy count',
    async route => {
      const db = require('../../db-unified');
      const server = express();
      server.use('/api/admin', adminRoutes);
      db.read.mockClear();
      db.readAdminReportFields.mockClear();
      db.readAdminReportFields.mockRejectedValueOnce(new Error('Unavailable fixture'));
      const res = await request(server)
        .get('/api/admin' + route)
        .expect(500);
      expect(res.body).not.toHaveProperty('counts');
      expect(db.read).not.toHaveBeenCalled();
      expect(db.readAdminReportFields).toHaveBeenCalledWith('platformUsers');
    }
  );

  it('uses one projected read for counts and growth, retaining exact attributable date buckets without fetching private records', async () => {
    Object.keys(mockStore).forEach(key => delete mockStore[key]);
    mockStore.users = [
      { role: 'customer', createdAt: daysAgo(1), privateFixture: 'irrelevant' },
      { role: 'supplier', createdAt: 'invalid' },
    ];
    mockStore.plans = [{ createdAt: daysAgo(1), privateFixture: 'irrelevant' }];
    const db = require('../../db-unified');
    db.read.mockClear();
    db.readAdminReportFields.mockClear();
    const server = express();
    server.use('/api/admin', adminRoutes);
    const result = await request(server).get('/api/admin/metrics').expect(200);
    expect(result.body.counts.usersTotal).toBe(2);
    expect(result.body.series).toHaveLength(14);
    expect(result.body.series.reduce((sum, row) => sum + row.signups, 0)).toBe(1);
    expect(result.body.series.reduce((sum, row) => sum + row.plans, 0)).toBe(1);
    expect(db.read).not.toHaveBeenCalled();
    expect(
      db.readAdminReportFields.mock.calls.filter(([name]) => name === 'platformUsers')
    ).toHaveLength(1);
    expect(
      db.readAdminReportFields.mock.calls.filter(([name]) => name === 'platformPlans')
    ).toHaveLength(1);
    const standalone = await request(server).get('/api/admin/metrics/timeseries').expect(200);
    expect(standalone.body.series).toEqual(result.body.series);
    expect(result.body.coverage).toEqual({
      timeZone: 'UTC',
      unknownSignupDates: 1,
      unknownPlanDates: 0,
    });
    expect(standalone.body.coverage).toEqual(result.body.coverage);
  });

  it('returns only current Overview queue counts with exact existing predicates and independent failures', async () => {
    Object.keys(mockStore).forEach(key => delete mockStore[key]);
    mockStore.photos = [
      { status: 'pending', unrelated: 'fixture body' },
      { status: 'pending', rejected: true },
      { status: 'pending', approved: true },
      { status: 'approved' },
    ];
    mockStore.reviews = [
      { flagged: true, unrelated: 'fixture body' },
      { flagged: true, rejected: true },
      { flagged: true, approved: true },
      { flagged: false },
    ];
    mockStore.reports = [{ status: 'pending' }, { status: 'resolved' }];
    mockStore.suppliers = [
      {},
      { verificationStatus: 'pending' },
      { verificationStatus: 'unverified' },
      { verificationStatus: 'pending_review' },
      { verificationStatus: 'rejected' },
      { verified: true },
      { verificationStatus: 'approved' },
    ];
    const db = require('../../db-unified');
    db.read.mockClear();
    db.readAdminReportFields.mockClear();
    const server = express();
    server.use('/api/admin', adminRoutes);
    const result = await request(server).get('/api/admin/overview/queue-counts').expect(200);
    expect(result.body).toEqual({ counts: { photos: 1, reviews: 1, reports: 1, suppliers: 4 } });
    expect(db.read).not.toHaveBeenCalled();
    expect(db.readAdminReportFields.mock.calls.flat()).toEqual([
      'overviewPhotos',
      'overviewReviews',
      'overviewReports',
      'overviewSuppliers',
    ]);
    mockStore.reports = [];
    mockStore.photos = [null];
    mockStore.failRead = 'reviews';
    const partial = await request(server).get('/api/admin/overview/queue-counts').expect(200);
    expect(partial.body).toEqual({
      counts: { photos: null, reviews: null, reports: 0, suppliers: 4 },
    });
    Object.keys(mockStore).forEach(key => delete mockStore[key]);
  });

  it('the Analytics page uses those counts and no longer fetches /api/admin/users', () => {
    const page = read(`${PAGES}admin-analytics-init.js`);
    expect(page).toContain('counts.signupsLast7Days');
    expect(page).toContain('counts.signupsLast30Days');
    expect(page).not.toContain("'/api/admin/users'");
  });

  it('"Open PostHog" is really hidden when PostHog is not set up', () => {
    const css = read('public/assets/css/admin-behaviour-analytics.css');
    expect(css).toMatch(/\.behaviour-posthog-link\[hidden\] \{\s*display: none !important;/);
  });
});

describe('trade overview published rating metrics', () => {
  const db = require('../../db-unified');
  const id = 'trade-metrics-fixture';
  const app = express();
  app.use('/api/admin', adminRoutes);

  beforeEach(() => {
    db.findOne.mockResolvedValueOnce({ id, name: 'Fixture trade', approved: true });
  });

  it('uses all published legacy and v2 reviews, not the first moderation page', async () => {
    const approved = Array.from({ length: 12 }, (_, i) => ({
      supplierId: id,
      rating: i < 6 ? 2 : 5,
      ...(i < 6 ? { approved: true } : { moderation: { state: 'approved' } }),
    }));
    db.find.mockResolvedValueOnce([
      ...approved,
      { supplierId: id, rating: 1, moderation: { state: 'pending' } },
      { supplierId: id, rating: 1, approved: true, moderation: { state: 'rejected' } },
      { supplierId: id, approved: true, rating: 9 },
    ]);
    const { body } = await request(app)
      .get('/api/admin/suppliers/' + id)
      .expect(200);
    expect(body.supplier.reviewMetrics).toEqual({ approvedCount: 13, averageRating: 3.5 });
    expect(db.find).toHaveBeenLastCalledWith(
      'reviews',
      { supplierId: id },
      {
        throwOnError: true,
        requireCurrent: true,
      }
    );
  });

  it('reports a genuinely empty review source as zero reviews but no rating', async () => {
    db.find.mockResolvedValueOnce([]);
    const { body } = await request(app)
      .get('/api/admin/suppliers/' + id)
      .expect(200);
    expect(body.supplier.reviewMetrics).toEqual({ approvedCount: 0, averageRating: null });
  });

  it('keeps the trade details available but reports an unavailable review source', async () => {
    db.find.mockRejectedValueOnce(new Error('Fixture source unavailable'));
    const { body } = await request(app)
      .get('/api/admin/suppliers/' + id)
      .expect(200);
    expect(body.supplier.id).toBe(id);
    expect(body.supplier.reviewMetrics).toBeNull();
  });
});

describe('links from other pages land on the right thing', () => {
  it('Packages reads ?supplierId, ?add and ?id once both lists are loaded', () => {
    const page = read(`${PAGES}admin-packages-init.js`);
    expect(page).toContain("params.get('supplierId')");
    expect(page).toContain("params.get('add') === '1'");
    expect(page).toContain("params.get('id')");
    expect(page).toContain("loadPackages({ selectedId: params.get('id') || '' })");
    expect(page).toContain('loadSuppliers()]).then(applyDeepLink)');
    expect(page).toContain('openPackageEditor(windowResult.selected)');
    expect(read('services/adminServiceEditorWindow.service.js')).toContain(
      'pkg.supplierId === options.supplier'
    );
    expect(read('public/admin-packages.html')).toContain('id="supplierFilterNote"');
  });

  it("the supplier page's Add New Package asks for the Add form, and its photo button says what it does", () => {
    const page = read(`${PAGES}admin-supplier-detail-init.js`);
    expect(page).toContain('&add=1');
    expect(read('public/admin-supplier-detail.html')).toContain(
      'id="uploadPhotoBtn">Review photos<'
    );
  });

  it('Photos shows only the linked supplier', () => {
    const page = read(`${PAGES}admin-photos-init.js`);
    expect(page).toContain("new URLSearchParams(window.location.search).get('supplierId')");
    expect(page).toMatch(/selectedSupplier = suppliers\.find\(s => s\.id === linkedSupplierId\)/);
  });

  it('Tickets opens ?ticket=ID once, and the tabs open from ?tab= or an older #contacts link', () => {
    const page = read(`${PAGES}admin-tickets-init.js`);
    expect(page).toContain("get('ticket')");
    expect(page).toContain('openLinkedTicket();');
    // the shared tab helper reads ?tab= and a matching #hash (older links ended #contacts)
    expect(page).toContain('window.AdminTabs.mount({');
    expect(read('public/assets/js/utils/admin-tabs.js')).toContain('nameFromAddress');
  });

  it('Cashout requests opens ?request=ID once', () => {
    const page = read(`${PAGES}admin-cashout-requests-init.js`);
    expect(page).toContain("get('request')");
    expect(page).toContain('openLinkedRequest();');
  });

  it('Cashout requests fetches a linked request that is older than the newest 100', () => {
    const page = read(`${PAGES}admin-cashout-requests-init.js`);
    expect(page).toContain('/api/v1/admin/cashout-requests/${encodeURIComponent(id)}');
    expect(page).toContain('openModal(id);');
    expect(page).toContain('payload.request?.id !== id');
    expect(page).toContain('res.status === 404');
  });

  it('the Email Centre opens ?logId=ID', () => {
    const page = read(`${PAGES}admin-emails-init.js`);
    expect(page).toContain("get('logId')");
    expect(page).toContain('openDetail(linkedLogId)');
  });

  it('the Media/Content overview no longer links to a tab that does not exist', () => {
    const overview = read(`${PAGES}admin-management-overhaul.js`);
    expect(overview).not.toContain('tab=homepage');
    expect(overview).toContain("href: '/admin-homepage'");
  });

  it('a recommendation that points at the page you are on is not an "Open" link', () => {
    const overview = read(`${PAGES}admin-management-overhaul.js`);
    expect(overview).toContain('function pointsAtThisPage(href)');
    expect(overview).toContain('if (pointsAtThisPage(task.href))');
  });
});

describe('SEO page', () => {
  const html = read('public/admin-seo.html');
  const page = read(`${PAGES}admin-seo-init.js`);

  it('asks before hiding a query and lets one be put back', () => {
    expect(page).toContain("title: 'Hide this query?'");
    expect(page).toContain("'DELETE'");
    expect(page).toContain('data-restore-query');
    expect(html).toContain('id="seo-noiseTable"');
  });

  it('hiding or restoring a query reloads every report built from the queries', () => {
    const reload = page.match(
      /async function reloadNoiseDependentReports\(\) \{[\s\S]*?\n {2}\}/
    )[0];
    for (const loader of [
      'loadFinancialEstimate',
      'loadContentGaps',
      'loadOverview',
      'loadNoise',
    ]) {
      expect(reload).toContain(`${loader}()`);
    }
    expect(page.match(/await reloadNoiseDependentReports\(\);/g)).toHaveLength(2);
  });

  it('checks the value per click before saving and asks before clearing it', () => {
    expect(html).toContain('max="100"');
    expect(page).toContain('valuePerClick > 100');
    expect(page).toContain("title: 'Clear the value per click?'");
  });

  it('has page margins and a skip link that is hidden until focused', () => {
    const css = read('public/assets/css/admin-workspace.css');
    expect(css).toMatch(/main\.admin-main,/);
    expect(css).toMatch(/\.efl-skip \{ position: absolute; left: -9999px;/);
    expect(css).toMatch(/\.efl-skip:focus \{ left: 1rem; top: 1rem; \}/);
  });
});

describe('Debug page', () => {
  it('tabs stay readable on hover and are not full-width on a phone', () => {
    const css = read('public/assets/css/admin-debug-mobile-improvements.css');
    expect(css).toMatch(/\.sc-tabs \.sc-tab-btn:hover,[\s\S]*?background: transparent;/);
    expect(css).toMatch(/\.sc-tab-btn \{[^}]*width: auto;/);
  });
});

describe('Locations page', () => {
  const html = read('public/admin-locations.html');
  const page = read(`${PAGES}admin-locations.js`);

  it('can be searched from the first page without rendering an outstanding filter result', () => {
    expect(html).toContain('id="efl-admin-search"');
    expect(page).toMatch(
      /searchEl\.addEventListener\('input',\s*\(\)\s*=>\s*\{\s*currentPage\s*=\s*1;\s*if\s*\(!loadingList\)\s*\{\s*renderList\(\);\s*\}\s*\}\);/
    );
  });

  it('can unpublish and retire a page, and restore a retired one', () => {
    expect(page).toContain("unpublish: { status: 'draft' }");
    expect(page).toContain("retire: { status: 'retired' }");
    expect(page).toContain("restore: { status: 'draft' }");
    expect(page).toContain('data-action="unpublish"');
    expect(page).toContain('data-action="retire"');
    expect(page).toContain('data-action="restore"');
  });

  it('asks before publishing, unpublishing or retiring', () => {
    expect(page).toContain('function confirmationFor(action, name)');
    expect(page).toMatch(/publish: \{\s*message: `Publish \$\{name\}\?/);
    expect(page).toContain('await adminConfirm(question.message, question.label)');
  });
});

describe('retired pages and version tags', () => {
  it('Stock Photos and Content Dates pages and their now-unused files are gone', () => {
    for (const file of [
      'public/admin-pexels.html',
      'public/admin-content-dates.html',
      'public/assets/js/pages/admin-pexels-init.js',
      'public/assets/css/admin-pexels.css',
    ]) {
      expect(fs.existsSync(path.join(ROOT, file))).toBe(false);
    }
    // the redirects stay, so old bookmarks still work
    const server = read('server-runtime.js');
    expect(server).toContain("['/admin-pexels', '/admin-pexels.html']");
    expect(server).toContain("['/admin-content-dates', '/admin-content-dates.html']");
  });

  it('every script and stylesheet an admin page loads from /assets carries a ?v= tag', () => {
    const missing = [];
    for (const name of fs.readdirSync(path.join(ROOT, 'public'))) {
      if (!/^admin.*\.html$/.test(name)) {
        continue;
      }
      const source = read(`public/${name}`);
      const references =
        source.match(/<(?:script[^>]*\ssrc|link[^>]*\shref)=["']\/assets\/[^"']+["']/g) || [];
      for (const reference of references) {
        const url = reference.match(/["'](\/assets\/[^"']+)["']/)[1];
        if (!url.includes('?v=') && !/\.(?:ico|svg|png|webmanifest)$/.test(url)) {
          missing.push(`${name}: ${url}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('Messenger status choices match what the server can answer', () => {
  it('the dashboard and the Messenger page offer Active, Closed, Archived and Deleted (not Blocked)', () => {
    for (const file of ['public/admin.html', 'public/admin-messenger.html']) {
      const html = read(file);
      for (const value of ['active', 'closed', 'archived', 'deleted']) {
        expect(html).toContain(`<option value="${value}">`);
      }
      expect(html).not.toContain('<option value="blocked">');
    }
  });

  it('the Messenger page shows the label the server worked out', () => {
    expect(read(`${PAGES}admin-messenger-init.js`)).toContain('conv.displayStatus || conv.status');
  });
});

describe('the reply to a contact-form enquiry reads normally', () => {
  it('turns old escaped names and subjects back before they go into the email', () => {
    const admin = read('routes/admin.js');
    expect(admin).toContain("validator.unescape(String(enquiry.senderName || ''))");
    expect(admin).toContain("validator.unescape(String(enquiry.subject || ''))");
  });
});


describe('read-only service editor windows', () => {
  const db = require('../../db-unified');
  const { readServiceEditorWindow } = require('../../services/adminServiceEditorWindow.service');
  const { isActiveAdminService } = require('../../services/adminDashboardMetrics.service');
  const captions = ['Welsh ŵ work', 'İstanbul', 'ΕΛΛΆΔΑ', 'straße', '😀 heat', '  spaced  '];
  const flags = [true, false, null, 0, 'false', undefined];
  function fixtures() {
    const rows = Array.from({ length: 251 }, (_, i) => ({
      id: `fixture-${251 - i}`,
      title: captions[i % captions.length],
      description: i % 2 ? 'Synthetic fixture' : captions[(i + 1) % captions.length],
      supplierId: i % 3 === 0 ? 'trade-a' : 'trade-b',
      supplier_id: i % 3 === 1 ? 'trade-a' : undefined,
      isTest: flags[i % flags.length],
      approved: i % 4 !== 1,
      status: i % 13 === 0 ? 'retired' : 'approved',
      image: 'fixture-image',
      price_display: '£25',
      privateFixture: 'not used by editor',
    }));
    rows.push(
      { id: 'test-alias', approved: true, company: '<b>test</b>', title: 'Ordinary' },
      { id: 'unclaimed', approved: true, ownershipStatus: 'unclaimed', acquisition: { source: 'supplier_bot' } },
      { id: 'markup-rejected', approved: true, verificationStatus: '<b>rejected</b>' }
    );
    return rows;
  }
  // Copy the current client-side filter semantics independently from the service.
  function oldFilter(rows, { state, filter, supplier, search }) {
    let items = state === 'active' ? rows.filter(isActiveAdminService) : rows;
    if (filter === 'test') {
      items = items.filter(pkg => pkg.isTest === true);
    } else if (filter === 'real') {
      items = items.filter(pkg => !pkg.isTest);
    }
    if (supplier) {
      items = items.filter(pkg => pkg.supplierId === supplier);
    }
    if (search?.trim()) {
      const query = search.toLowerCase();
      items = items.filter(pkg =>
        (pkg.title && pkg.title.toLowerCase().includes(query)) ||
        (pkg.description && pkg.description.toLowerCase().includes(query))
      );
    }
    return items;
  }
  beforeEach(() => {
    Object.keys(mockStore).forEach(key => delete mockStore[key]);
    mockStore.packages = fixtures();
    db.read.mockClear();
    db.readAdminReportFields.mockClear();
  });

  it('preserves source order, Unicode/whitespace and exact filtered totals without hidden cap', async () => {
    for (const state of ['', 'active']) {
      for (const filter of ['all', 'test', 'real']) {
        for (const search of ['', 'İ', 'ελ', 'ß', 'ŵ', '😀', ' spaced ', '    ', 'missing']) {
          for (const supplier of ['', 'trade-a']) {
            const options = { state, filter, search, supplier };
            const expected = oldFilter(mockStore.packages, options);
            const baseTotal = oldFilter(mockStore.packages, { state }).length;
            const first = await readServiceEditorWindow(db, options);
            expect(first.total).toBe(expected.length);
            expect(first.baseTotal).toBe(baseTotal);
            expect(first.pages).toBe(Math.max(1, Math.ceil(expected.length / 50)));
            const gathered = [...first.items];
            for (let page = 2; page <= first.pages; page++) {
              const next = await readServiceEditorWindow(db, { ...options, page: String(page), snapshot: first.snapshot });
              expect(next.restarted).toBe(false);
              expect(next.total).toBe(expected.length);
              gathered.push(...next.items);
            }
            expect(gathered.map(row => row.id)).toEqual(expected.map(row => row.id));
            expect(gathered.every(row => !Object.hasOwn(row, 'privateFixture'))).toBe(true);
          }
        }
      }
    }
    expect(db.read).not.toHaveBeenCalled();
    expect(db.readAdminReportFields.mock.calls.every(call => call[0] === 'serviceEditor')).toBe(true);
  });

  it('rejects invalid, missing, mixed and duplicate identities without coercion or default-list changes', async () => {
    const badSets = [
      [{ title: 'Missing identity' }],
      [{ id: null }],
      [{ id: '' }],
      [{ id: '   ' }],
      [{ id: 7 }],
      [{ id: 7 }, { id: '7' }],
      [{ id: 'duplicate' }, { id: 'duplicate' }],
      [{ id: { value: 'invalid' } }],
    ];
    const app = express();
    app.use('/api/admin', adminRoutes);
    for (const rows of badSets) {
      mockStore.packages = rows;
      await expect(readServiceEditorWindow(db, {})).rejects.toThrow('Service list could not be confirmed');
      const rejected = await request(app).get('/api/admin/packages?view=editor-window');
      expect(rejected.status).toBe(500);
      const legacy = await request(app).get('/api/admin/packages');
      expect(legacy.status).toBe(200);
      expect(legacy.body.items).toEqual(rows);
    }
    const ordinary = ['fixture-a', '7', '  exact label  ', 'fixture "& <label> \''];
    mockStore.packages = ordinary.map(id => ({ id, title: 'Synthetic service' }));
    const receipt = await readServiceEditorWindow(db, { selected: ordinary.at(-1) });
    expect(receipt.items.map(row => row.id)).toEqual(ordinary);
    expect(receipt.selected.id).toBe(ordinary.at(-1));
    expect(receipt.total).toBe(ordinary.length);
  });

  it('exact selected link is from the current base population, not visible page or client filter', async () => {
    const chosen = mockStore.packages[213];
    const filtered = await readServiceEditorWindow(db, {
      filter: 'test', supplier: 'missing', selected: chosen.id,
    });
    expect(filtered.items).toEqual([]);
    expect(filtered.selected).toMatchObject({ id: chosen.id, title: chosen.title, description: chosen.description });
    expect(filtered.selected).not.toHaveProperty('privateFixture');
    const absent = await readServiceEditorWindow(db, { state: 'active', selected: 'unclaimed' });
    expect(absent.selected).toBeNull();
    const unknown = await readServiceEditorWindow(db, { selected: 'not-here' });
    expect(unknown.selected).toBeNull();
    const all = await readServiceEditorWindow(db, { page: '9999' });
    expect(all.page).toBe(all.pages);
    expect(all.items.at(-1).id).toBe(mockStore.packages.at(-1).id);
  });

  it('restarts navigation when matching membership changes and distinguishes failed reads', async () => {
    const first = await readServiceEditorWindow(db, {});
    mockStore.packages.unshift({ id: 'new-fixture', title: 'New service' });
    const next = await readServiceEditorWindow(db, { page: '2', snapshot: first.snapshot });
    expect(next.restarted).toBe(true);
    expect(next.page).toBe(1);
    expect(next.items[0].id).toBe('new-fixture');
    expect(next.total).toBe(first.total + 1);
    mockStore.failRead = 'packages';
    await expect(readServiceEditorWindow(db, {})).rejects.toThrow('Synthetic source unavailable');
    delete mockStore.failRead;
    mockStore.packages = [];
    expect(await readServiceEditorWindow(db, { page: '999' })).toMatchObject({ items: [], total: 0, baseTotal: 0, page: 1, pages: 1 });
    for (const query of [{ page: '0' }, { filter: 'unknown' }, { snapshot: 'invalid' }, { state: 'unknown' }, { search: ['x', 'y'] }]) {
      await expect(readServiceEditorWindow(db, query)).rejects.toMatchObject({ status: 400 });
    }
  });

  it('compatibility route keeps the existing admin gate and full default list', async () => {
    const router = require('../../routes/packages');
    const pass = (_req, _res, next) => next();
    router.initializeDependencies({
      dbUnified: db,
      authRequired: (req, res, next) => {
        const role = req.get('x-fixture-role');
        if (!role) { return res.sendStatus(401); }
        req.user = { role };
        return next();
      },
      roleRequired: role => (req, res, next) => {
        if (req.user.role !== role) { return res.sendStatus(403); }
        return next();
      },
      requireVerifiedUser: pass, requireApprovedSupplier: pass, csrfProtection: pass,
      featureRequired: () => pass, writeLimiter: pass, photoUpload: {},
      uploadValidation: {}, logger: require('../../utils/logger'), uid: jest.fn(),
    });
    const app = express();
    app.use('/api', router);
    const url = '/api/admin/packages?view=editor-window';
    expect((await request(app).get(url)).status).toBe(401);
    expect((await request(app).get(url).set('x-fixture-role', 'supplier')).status).toBe(403);
    expect(db.readAdminReportFields).not.toHaveBeenCalled();
    const authorized = await request(app).get(url).set('x-fixture-role', 'admin');
    expect(authorized.status).toBe(200);
    expect(authorized.body.items).toHaveLength(50);
    expect(db.read).not.toHaveBeenCalled();
    expect(db.readAdminReportFields).toHaveBeenCalledWith('serviceEditor');
    const full = await request(app).get('/api/admin/packages').set('x-fixture-role', 'admin');
    expect(full.body.items[0]).toHaveProperty('privateFixture');
  });

  it('existing admin list default is full and explicit window is projected, bounded and strict', async () => {
    const app = express();
    app.use('/api/admin', adminRoutes);
    const full = await request(app).get('/api/admin/packages');
    expect(full.status).toBe(200);
    expect(full.body.items).toHaveLength(mockStore.packages.length);
    expect(full.body.items[0]).toHaveProperty('privateFixture');
    expect(db.readAdminReportFields).not.toHaveBeenCalled();
    db.read.mockClear();
    const window = await request(app).get('/api/admin/packages?view=editor-window&page=2');
    expect(window.status).toBe(200);
    expect(window.body.items).toHaveLength(50);
    expect(window.body.total).toBe(mockStore.packages.length);
    expect(window.body.items[0].id).toBe(mockStore.packages[50].id);
    expect(window.body.items[0]).not.toHaveProperty('privateFixture');
    expect(db.read).not.toHaveBeenCalled();
    expect(db.readAdminReportFields).toHaveBeenCalledWith('serviceEditor');
    expect((await request(app).get('/api/admin/packages?view=editor-window&page=0')).status).toBe(400);
    mockStore.failRead = 'packages';
    expect((await request(app).get('/api/admin/packages?view=editor-window')).status).toBe(500);
  });
});
