/**
 * Integration tests for the EventFlow Community admin and moderation centre.
 *
 * Every endpoint is exercised through the real middleware chain, including the
 * moderator and senior-moderator gates and the error paths.
 */

'use strict';

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-secret-key-for-testing-only-minimum-32-characters-long';

const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const store = new Map();

/**
 * Match a record against the small subset of Mongo operators these routes use.
 * @param {Object} record Stored record.
 * @param {Object} filter Filter document.
 * @returns {boolean} True when the record matches.
 */
function matches(record, filter) {
  return Object.entries(filter || {}).every(([key, expected]) => {
    const actual = key.includes('.')
      ? key
          .split('.')
          .reduce(
            (value, part) => (value === null || value === undefined ? value : value[part]),
            record
          )
      : record[key];
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      if ('$exists' in expected) {
        return (actual !== undefined) === expected.$exists;
      }
      if ('$in' in expected) {
        return expected.$in.includes(actual);
      }
      if ('$gte' in expected) {
        return actual >= expected.$gte;
      }
      if ('$type' in expected) {
        return actual !== undefined;
      }
    }
    return actual === expected;
  });
}

let transactionTail = Promise.resolve();
const mockDb = {
  withTransaction: jest.fn(work => {
    const result = transactionTail.then(async () => {
      const snapshot = structuredClone([...store]);
      try {
        return await work();
      } catch (error) {
        store.clear();
        for (const [key, value] of snapshot) {
          store.set(key, value);
        }
        throw error;
      }
    });
    transactionTail = result.catch(() => {});
    return result;
  }),
  insertIfAbsent: jest.fn(async (collection, filter, document) => {
    const existing = await mockDb.findOne(collection, filter);
    if (existing) {
      return { inserted: false, document: existing };
    }
    await mockDb.insertOne(collection, document);
    return { inserted: true, document };
  }),
  reset() {
    store.clear();
  },
  seed(collection, records) {
    store.set(
      collection,
      records.map(record => ({ ...record }))
    );
  },
  all(collection) {
    return store.get(collection) || [];
  },
  find: jest.fn(async (collection, filter) =>
    mockDb.all(collection).filter(item => matches(item, filter))
  ),
  findOne: jest.fn(
    async (collection, filter) => mockDb.all(collection).find(item => matches(item, filter)) || null
  ),
  insertOne: jest.fn(async (collection, record) => {
    const records = mockDb.all(collection);
    records.push({ ...record });
    store.set(collection, records);
    return true;
  }),
  updateOne: jest.fn(async (collection, filter, update) => {
    const record = mockDb.all(collection).find(item => matches(item, filter));
    if (!record) {
      return false;
    }
    Object.assign(record, update.$set || {});
    Object.entries(update.$inc || {}).forEach(([key, value]) => {
      record[key] = Number(record[key] || 0) + Number(value);
    });
    return true;
  }),
  deleteOne: jest.fn(async () => true),
  read: jest.fn(async collection => mockDb.all(collection)),
};

jest.mock('../../db-unified', () => mockDb);
jest.mock('../../middleware/csrf', () => ({
  csrfProtection: (req, res, next) => next(),
  getToken: () => 'test-token',
  generateToken: () => 'test-token',
}));
jest.mock('../../middleware/rateLimits', () => {
  const passthrough = (req, res, next) => next();
  return {
    writeLimiter: passthrough,
    apiLimiter: passthrough,
    searchLimiter: passthrough,
    publicReadLimiter: passthrough,
  };
});

const community = require('../../services/community.service');

const users = {
  member: {
    id: 'u-member',
    email: 'member@example.com',
    role: 'customer',
    verified: true,
    adultDeclaration: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    communityHandle: 'sam',
  },
  moderator: {
    id: 'u-mod',
    email: 'mod@example.com',
    role: 'customer',
    communityRole: 'moderator',
    verified: true,
    createdAt: '2024-01-01T00:00:00.000Z',
    communityHandle: 'modsam',
  },
  admin: {
    id: 'u-admin',
    email: 'admin@example.com',
    role: 'admin',
    verified: true,
    createdAt: '2023-01-01T00:00:00.000Z',
    communityHandle: 'eventflowteam',
  },
};

/**
 * Build an auth cookie for a fixture user.
 * @param {Object} user User fixture.
 * @returns {string} Cookie header value.
 */
function cookie(user) {
  return `token=${jwt.sign(
    { id: user.id, email: user.email, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  )}`;
}

const discussion = {
  id: 'd-1',
  stableId: 'aaaabbbbcccc',
  slug: 'marquee-hire',
  title: 'Marquee hire in Kent',
  bodyHtml: '<p>Original body</p>',
  bodyText: 'Original body',
  excerpt: 'Original body',
  authorId: users.member.id,
  author: { handle: 'sam', displayName: 'Sam' },
  categorySlug: 'venues',
  categoryName: 'Venues',
  state: 'published',
  replyCount: 1,
  createdAt: '2026-07-01T00:00:00.000Z',
  lastActivityAt: '2026-07-05T00:00:00.000Z',
  riskScore: 10,
  riskSignals: ['internal_signal'],
};

const reply = {
  id: 'r-1',
  discussionId: 'd-1',
  discussionStableId: 'aaaabbbbcccc',
  authorId: users.member.id,
  author: { handle: 'sam', displayName: 'Sam' },
  bodyHtml: '<p>A reply</p>',
  bodyText: 'A reply',
  state: 'published',
  createdAt: '2026-07-05T00:00:00.000Z',
  reactionCounts: { helpful: 2 },
  isOfficialAnswer: false,
};

let app;

beforeEach(() => {
  mockDb.reset();
  community.invalidateSettingsCache();
  mockDb.seed('users', Object.values(users));
  mockDb.seed('community_categories', [
    {
      id: 'cat-venues',
      slug: 'venues',
      name: 'Venues',
      description: 'Venues',
      order: 10,
      visible: true,
      archived: false,
    },
  ]);
  mockDb.seed('community_discussions', [discussion]);
  mockDb.seed('community_replies', [reply]);
  mockDb.seed('community_reports', []);
  mockDb.seed('community_appeals', []);
  mockDb.seed('community_restrictions', []);
  mockDb.seed('community_moderation_actions', []);
  mockDb.seed('community_settings', []);
  mockDb.seed('community_user_stats', []);
  mockDb.seed('notifications', []);

  app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/v1/admin/community', require('../../routes/admin-community'));
  app.use('/api/v1/community', require('../../routes/community-discovery'));
});

describe('admin dashboard', () => {
  it('computes responsiveness from real reply timings', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/dashboard')
      .set('Cookie', cookie(users.admin));
    expect(res.status).toBe(200);
    expect(res.body.responsiveness.medianHoursToFirstReply).toBeGreaterThan(0);
    expect(res.body.content.answeredPercentage).toBe(100);
  });

  it('reports no median when nothing has been answered', async () => {
    mockDb.seed('community_replies', []);
    const res = await request(app)
      .get('/api/v1/admin/community/dashboard')
      .set('Cookie', cookie(users.admin));
    expect(res.body.responsiveness.medianHoursToFirstReply).toBeNull();
    expect(res.body.content.unanswered).toBe(1);
  });

  it('keeps urgent unresolved cases and counts only effective staff restrictions', async () => {
    const now = Date.now();
    mockDb.seed('community_reports', [
      { id: 'open', status: 'open', priority: 'urgent' },
      { id: 'review', status: 'in_review', priority: 'urgent' },
      { id: 'escalated', status: 'escalated', priority: 'urgent' },
      { id: 'resolved', status: 'resolved', priority: 'urgent' },
    ]);
    mockDb.seed('community_restrictions', [
      { id: 'past', type: 'warned', active: true, expiresAt: new Date(now - 60000).toISOString() },
      {
        id: 'future',
        type: 'read_only',
        active: true,
        expiresAt: new Date(now + 86400000).toISOString(),
      },
      { id: 'indefinite', type: 'suspended', active: true },
      { id: 'lifted', type: 'suspended', active: false },
      { id: 'preference', type: 'warned', active: true, selfApplied: true },
    ]);
    const res = await request(app)
      .get('/api/v1/admin/community/dashboard')
      .set('Cookie', cookie(users.admin));
    expect(res.status).toBe(200);
    expect(res.body.safety).toMatchObject({
      openReports: 3,
      urgentReports: 3,
      escalatedReports: 1,
      activeRestrictions: 2,
    });
  });

  it('does not report urgent work as zero when current authority is malformed', async () => {
    const original = mockDb.find.getMockImplementation();
    mockDb.find.mockImplementation((collection, filter, options) => {
      if (collection === 'community_reports') {
        expect(options).toEqual({ throwOnError: true, requireCurrent: true });
        return null;
      }
      return original(collection, filter, options);
    });
    try {
      const res = await request(app)
        .get('/api/v1/admin/community/dashboard')
        .set('Cookie', cookie(users.admin));
      expect(res.status).toBe(500);
      expect(res.body).not.toHaveProperty('safety');
    } finally {
      mockDb.find.mockImplementation(original);
    }
  });

  it('is open to a community moderator, not only a global admin', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/dashboard')
      .set('Cookie', cookie(users.moderator));
    expect(res.status).toBe(200);
  });
});

describe('admin categories', () => {
  it('lists categories including hidden ones', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/categories')
      .set('Cookie', cookie(users.moderator));
    expect(res.status).toBe(200);
    expect(res.body.categories).toHaveLength(1);
  });

  it('creates a category', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/categories')
      .set('Cookie', cookie(users.admin))
      .send({ name: 'Transport', description: 'Getting people there', icon: '🚐', order: 5 });
    expect(res.status).toBe(201);
    expect(res.body.category.slug).toBe('transport');
  });

  it('rejects a category without a usable name', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/categories')
      .set('Cookie', cookie(users.admin))
      .send({ name: 'x' });
    expect(res.status).toBe(400);
  });

  it('rejects a duplicate category address', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/categories')
      .set('Cookie', cookie(users.admin))
      .send({ name: 'Venues' });
    expect(res.status).toBe(409);
  });

  it('refuses category creation to a plain moderator', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/categories')
      .set('Cookie', cookie(users.moderator))
      .send({ name: 'Transport' });
    expect(res.status).toBe(403);
  });

  it('updates, hides and archives a category', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/categories/cat-venues')
      .set('Cookie', cookie(users.admin))
      .send({
        name: 'Venues and spaces',
        description: 'Updated',
        rules: 'Be specific',
        icon: '🏰',
        order: 3,
        visible: false,
        archived: true,
      });
    expect(res.status).toBe(200);
    const updated = mockDb.all('community_categories')[0];
    expect(updated.name).toBe('Venues and spaces');
    expect(updated.visible).toBe(false);
    expect(updated.archived).toBe(true);
  });

  it('404s an unknown category', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/categories/nope')
      .set('Cookie', cookie(users.admin))
      .send({ name: 'Nope' });
    expect(res.status).toBe(404);
  });
});

describe('selected held evidence', () => {
  const revision = '2026-10-01T14:22:00.000Z';
  const parentText = 'Fixture parent context. '.repeat(18) + 'Decision-critical parent sentence.';
  const replyText = 'Fixture held reply. '.repeat(18) + 'Decision-critical reply sentence.';

  beforeEach(() => {
    mockDb.seed('community_discussions', [{ ...discussion, state: 'quarantined', updatedAt: revision,
      bodyText: parentText, bodyHtml: `<p>${parentText}</p>` }]);
    mockDb.seed('community_replies', [{ ...reply, state: 'quarantined', updatedAt: revision,
      bodyText: replyText, bodyHtml: `<p>${replyText}</p>` }]);
    mockDb.insertOne.mockClear();
    mockDb.updateOne.mockClear();
    mockDb.deleteOne.mockClear();
  });

  const readEvidence = (type, id, selectedRevision = revision) => request(app)
    .get(`/api/v1/admin/community/content/${type}/${id}/evidence`)
    .query({ revision: selectedRevision }).set('Cookie', cookie(users.moderator));

  it('retains queue excerpts but gives the same staff viewer exact selected text beyond 240 characters and minimum parent context', async () => {
    const queue = await request(app).get('/api/v1/admin/community/content')
      .query({ state: 'quarantined', type: 'all' }).set('Cookie', cookie(users.moderator)).expect(200);
    expect(queue.body.items).toHaveLength(2);
    expect(JSON.stringify(queue.body)).not.toContain('Decision-critical');
    expect(queue.body.items.every(item => !Object.hasOwn(item, 'text'))).toBe(true);

    const selected = await readEvidence('discussion', discussion.id).expect(200);
    expect(selected.headers['cache-control']).toBe('private, no-store');
    expect(selected.body).toEqual({ id: discussion.id, kind: 'discussion', state: 'quarantined', updatedAt: revision,
      title: discussion.title, text: parentText, parent: null });
    const selectedReply = await readEvidence('reply', reply.id).expect(200);
    expect(selectedReply.body).toEqual({ id: reply.id, kind: 'reply', state: 'quarantined', updatedAt: revision,
      title: null, text: replyText, parent: { title: discussion.title, text: parentText } });
    expect(mockDb.findOne).toHaveBeenCalledWith('community_replies', { id: reply.id, state: 'quarantined' },
      { throwOnError: true, requireCurrent: true });
    expect(mockDb.findOne).toHaveBeenCalledWith('community_discussions', { id: discussion.id },
      { throwOnError: true, requireCurrent: true });
    expect(mockDb.insertOne).not.toHaveBeenCalled();
    expect(mockDb.updateOne).not.toHaveBeenCalled();
    expect(mockDb.deleteOne).not.toHaveBeenCalled();
  });

  it('does not present old revision, absent parent or inconsistent historical text as reviewed evidence', async () => {
    await readEvidence('reply', reply.id, 'previous-revision').expect(409);
    mockDb.seed('community_discussions', []);
    await readEvidence('reply', reply.id).expect(503);
    mockDb.seed('community_discussions', [{ ...discussion, state: 'quarantined', updatedAt: revision,
      bodyText: 'Different historical text', bodyHtml: '<p>Visible body</p>' }]);
    await readEvidence('discussion', discussion.id).expect(503);
    expect(mockDb.insertOne).not.toHaveBeenCalled();
    expect(mockDb.updateOne).not.toHaveBeenCalled();
  });
});

describe('admin content review', () => {
  it('lists discussions with their risk signals', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/content?state=published')
      .set('Cookie', cookie(users.moderator));
    expect(res.body.items[0].riskSignals).toContain('internal_signal');
  });

  it('lists replies when asked', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/content?type=reply')
      .set('Cookie', cookie(users.moderator));
    expect(res.body.type).toBe('reply');
    expect(res.body.items).toHaveLength(1);
  });

  it('supports free-text search over content', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/content?q=marquee')
      .set('Cookie', cookie(users.moderator));
    expect(res.body.items).toHaveLength(1);

    const miss = await request(app)
      .get('/api/v1/admin/community/content?q=zzzznothing')
      .set('Cookie', cookie(users.moderator));
    expect(miss.body.items).toHaveLength(0);
  });

  it('pages the combined held discussion and reply queue beyond 100, filters by type and excludes all other states', async () => {
    const held = Array.from({ length: 65 }, (_, index) => ({
      ...discussion,
      id: `held-${String(index).padStart(3, '0')}`,
      state: 'quarantined',
      createdAt: '2026-07-01T00:00:00.000Z',
    }));
    mockDb.seed('community_discussions', [...held].reverse().concat(discussion));
    mockDb.seed(
      'community_replies',
      [...held]
        .reverse()
        .map(item => ({
          ...reply,
          id: item.id,
          state: 'quarantined',
          createdAt: item.createdAt,
        }))
        .concat(reply)
    );
    const fetchPage = (type, page) =>
      request(app)
        .get(`/api/v1/admin/community/content?state=quarantined&type=${type}&page=${page}&limit=20`)
        .set('Cookie', cookie(users.moderator))
        .expect(200);
    const seen = [];
    for (let page = 1; page <= 7; page += 1) {
      const response = await fetchPage('all', page);
      expect(response.body.type).toBe('all');
      expect(response.body.state).toBe('quarantined');
      expect(response.body.pagination).toEqual({ page, limit: 20, total: 130, totalPages: 7 });
      expect(response.body.items.every(item => item.state === 'quarantined')).toBe(true);
      seen.push(...response.body.items.map(item => `${item.kind}:${item.id}`));
    }
    expect(new Set(seen).size).toBe(130);
    expect(seen[20]).toBe('discussion:held-020');
    expect(seen[129]).toBe('reply:held-064');
    const replyPage = await fetchPage('reply', 2);
    expect(replyPage.body.pagination).toEqual({ page: 2, limit: 20, total: 65, totalPages: 4 });
    expect(replyPage.body.items[0]).toMatchObject({ kind: 'reply', id: 'held-020' });
    const clamped = await fetchPage('discussion', 99);
    expect(clamped.body.pagination.page).toBe(4);
    expect(clamped.body.items).toHaveLength(5);
    // Invalid combinations must not accidentally broaden to all content.
    for (const query of [
      'type=all',
      'type=all&state=published',
      'type=invalid&state=quarantined',
      'type=reply&state=invalid',
    ]) {
      await request(app)
        .get(`/api/v1/admin/community/content?${query}`)
        .set('Cookie', cookie(users.moderator))
        .expect(400);
    }
  });

  it('does not show an empty combined held queue when one authoritative read fails', async () => {
    const original = mockDb.find.getMockImplementation();
    mockDb.find.mockImplementation((collection, filter, options) => {
      if (collection === 'community_replies') {
        expect(options).toEqual({ throwOnError: true, requireCurrent: true });
        throw new Error('synthetic storage error');
      }
      return original(collection, filter, options);
    });
    try {
      await request(app)
        .get('/api/v1/admin/community/content?state=quarantined&type=all')
        .set('Cookie', cookie(users.moderator))
        .expect(500);
    } finally {
      mockDb.find.mockImplementation(original);
    }
  });

  const stateActions = [
    ['hide', 'hidden'],
    ['remove', 'removed'],
    ['quarantine', 'quarantined'],
    ['approve', 'published'],
    ['restore', 'published'],
    ['archive', 'archived'],
    ['mark_spam', 'removed'],
  ];

  it.each(stateActions)('applies %s and moves the state to %s', async (action, state) => {
    const res = await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action, reason: 'testing', publicReason: 'A reason' });
    expect(res.status).toBe(200);
    expect(mockDb.all('community_discussions')[0].state).toBe(state);
  });

  const flagActions = [
    ['lock', 'locked', true],
    ['unlock', 'locked', false],
    ['pin', 'pinned', true],
    ['unpin', 'pinned', false],
    ['feature', 'featured', true],
    ['unfeature', 'featured', false],
  ];

  it.each(flagActions)('applies %s and sets %s to %s', async (action, field, value) => {
    await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action });
    expect(mockDb.all('community_discussions')[0][field]).toBe(value);
  });

  it('requires a reviewed nullable revision before publishing held content', async () => {
    mockDb.seed('community_discussions', [{ ...discussion, state: 'quarantined' }]);
    const approve = body =>
      request(app)
        .post('/api/v1/admin/community/content/discussion/d-1/action')
        .set('Cookie', cookie(users.moderator))
        .send({ action: 'approve', ...body });
    const omitted = await approve({});
    expect(omitted.status).toBe(409);
    expect(mockDb.all('community_discussions')[0].state).toBe('quarantined');
    expect(mockDb.all('community_moderation_actions')).toHaveLength(0);
    expect(mockDb.all('notifications')).toHaveLength(0);
    const accepted = await approve({ expectedUpdatedAt: null });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ changed: true, state: 'published' });
    expect(mockDb.all('notifications')).toEqual([
      expect.objectContaining({
        title: 'Your post is now published',
        message: 'Your post was approved and is now visible in the community.',
        actionUrl: community.discussionPath(discussion),
        actionText: 'View discussion',
        metadata: {},
      }),
    ]);
  });

  it('links the confirmed publication notice to the approved reply', async () => {
    mockDb.seed('community_replies', [{ ...reply, state: 'quarantined' }]);
    const accepted = await request(app)
      .post('/api/v1/admin/community/content/reply/r-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'approve', expectedUpdatedAt: null });
    expect(accepted.status).toBe(200);
    expect(mockDb.all('community_replies')[0].state).toBe('published');
    expect(mockDb.all('notifications')).toEqual([
      expect.objectContaining({
        message: 'Your post was approved and is now visible in the community.',
        actionUrl: `${community.discussionPath(discussion)}#reply-${reply.id}`,
        actionText: 'View discussion',
        metadata: {},
      }),
    ]);
  });

  it('commits held approval only once and includes the reviewed revision', async () => {
    const reviewed = '2026-07-10T00:00:00.000Z';
    mockDb.seed('community_discussions', [
      { ...discussion, state: 'quarantined', updatedAt: reviewed },
    ]);
    const queue = await request(app)
      .get('/api/v1/admin/community/content?state=quarantined')
      .set('Cookie', cookie(users.moderator));
    expect(queue.body.items[0].updatedAt).toBe(reviewed);
    const approve = expectedUpdatedAt =>
      request(app)
        .post('/api/v1/admin/community/content/discussion/d-1/action')
        .set('Cookie', cookie(users.moderator))
        .send({ action: 'approve', expectedUpdatedAt });
    const results = await Promise.all([approve(reviewed), approve(reviewed)]);
    expect(results.map(res => res.status).sort()).toEqual([200, 409]);
    expect(results.find(res => res.status === 200).body).toMatchObject({
      changed: true,
      state: 'published',
    });
    expect(mockDb.all('community_discussions')[0].state).toBe('published');
    expect(mockDb.all('community_moderation_actions')).toHaveLength(1);
    expect(mockDb.all('notifications')).toHaveLength(1);
    const fresh = mockDb.all('community_discussions')[0].updatedAt;
    expect((await approve(fresh)).body).toMatchObject({ changed: false, state: 'published' });
    expect(mockDb.all('notifications')).toHaveLength(1);
  });

  it.each(['write', 'audit', 'notice'])(
    'does not publish or tell the author when %s cannot persist',
    async failedStep => {
      const updatedAt = '2026-07-10T00:00:00.000Z';
      mockDb.seed('community_discussions', [{ ...discussion, state: 'quarantined', updatedAt }]);
      const write = mockDb.updateOne.getMockImplementation();
      const insert = mockDb.insertOne.getMockImplementation();
      const insertAbsent = mockDb.insertIfAbsent.getMockImplementation();
      if (failedStep === 'write') {
        mockDb.updateOne.mockImplementation((collection, filter, update, options) =>
          collection === 'community_discussions' && update.$set?.state === 'published'
            ? Promise.resolve(false)
            : write(collection, filter, update, options)
        );
      }
      if (failedStep === 'audit') {
        mockDb.insertOne.mockImplementation((collection, doc, options) =>
          collection === 'community_moderation_actions'
            ? Promise.resolve(false)
            : insert(collection, doc, options)
        );
      }
      if (failedStep === 'notice') {
        mockDb.insertIfAbsent.mockImplementation((collection, filter, doc) =>
          collection === 'notifications'
            ? Promise.resolve({ inserted: false })
            : insertAbsent(collection, filter, doc)
        );
      }
      try {
        const res = await request(app)
          .post('/api/v1/admin/community/content/discussion/d-1/action')
          .set('Cookie', cookie(users.moderator))
          .send({ action: 'approve', expectedUpdatedAt: updatedAt });
        expect(res.status).toBe(failedStep === 'write' ? 409 : 500);
        expect(res.body.applied).toBeUndefined();
        expect(mockDb.all('community_discussions')[0]).toMatchObject({
          state: 'quarantined',
          updatedAt,
        });
        expect(mockDb.all('community_moderation_actions')).toHaveLength(0);
        expect(mockDb.all('notifications')).toHaveLength(0);
      } finally {
        mockDb.updateOne.mockImplementation(write);
        mockDb.insertOne.mockImplementation(insert);
        mockDb.insertIfAbsent.mockImplementation(insertAbsent);
      }
    }
  );

  it('does not claim a held reply is published while its parent is held', async () => {
    mockDb.seed('community_discussions', [{ ...discussion, state: 'quarantined' }]);
    mockDb.seed('community_replies', [{ ...reply, state: 'quarantined' }]);
    const result = await request(app)
      .post('/api/v1/admin/community/content/reply/r-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'approve', expectedUpdatedAt: null });
    expect(result.status).toBe(409);
    expect(mockDb.all('community_replies')[0].state).toBe('quarantined');
    expect(mockDb.all('notifications')).toHaveLength(0);
  });

  it('moves a discussion to another category', async () => {
    mockDb.seed('community_categories', [
      ...mockDb.all('community_categories'),
      { id: 'cat-chat', slug: 'general-event-chat', name: 'General event chat', visible: true },
    ]);
    const res = await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'move', categorySlug: 'general-event-chat' });
    expect(res.status).toBe(200);
    expect(mockDb.all('community_discussions')[0].categoryName).toBe('General event chat');
  });

  it('rejects a move to an unknown category', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'move', categorySlug: 'does-not-exist' });
    expect(res.status).toBe(400);
  });

  it('supersedes a discussion with a canonical replacement', async () => {
    mockDb.seed('community_discussions', [
      discussion,
      { ...discussion, id: 'd-2', stableId: 'ddddeeeeffff', slug: 'newer' },
    ]);
    const res = await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'supersede', canonicalStableId: 'ddddeeeeffff' });
    expect(res.status).toBe(200);
    const updated = mockDb.all('community_discussions')[0];
    expect(updated.state).toBe('superseded');
    expect(updated.locked).toBe(true);
    expect(mockDb.all('community_canonical_links')).toHaveLength(1);
  });

  it('rejects a supersede with an unknown canonical discussion', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'supersede', canonicalStableId: 'ffffffffffff' });
    expect(res.status).toBe(400);
  });

  it('redacts personal information from a post', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'redact', body: 'Contact details removed by a moderator.' });
    expect(res.status).toBe(200);
    const updated = mockDb.all('community_discussions')[0];
    expect(updated.bodyText).toBe('Contact details removed by a moderator.');
    expect(updated.redactedAt).toBeTruthy();
  });

  it('rejects a redaction with no replacement text', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'redact' });
    expect(res.status).toBe(400);
  });

  it('sets a moderator notice on a discussion', async () => {
    await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'lock', moderatorNotice: 'Locked while we check the facts.' });
    expect(mockDb.all('community_discussions')[0].moderatorNotice).toContain('Locked while');
  });

  it('acts on a reply as well as a discussion', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/content/reply/r-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'hide' });
    expect(res.status).toBe(200);
    expect(mockDb.all('community_replies')[0].state).toBe('hidden');
  });

  it('404s unknown content', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/content/discussion/nope/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'hide' });
    expect(res.status).toBe(404);
  });

  it('refuses a member', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.member))
      .send({ action: 'hide' });
    expect(res.status).toBe(403);
  });
});

describe('admin reports', () => {
  const report = {
    id: 'rep-1',
    targetType: 'discussion',
    targetId: 'd-1',
    discussionStableId: 'aaaabbbbcccc',
    reportedUserId: users.member.id,
    reporterId: 'u-reporter',
    reason: 'spam',
    reasonLabel: 'Spam or unwanted promotion',
    detail: 'Posted five times',
    priority: 'normal',
    status: 'open',
    snapshot: { title: 'Marquee hire in Kent', body: 'Original body' },
    createdAt: '2026-07-06T00:00:00.000Z',
  };

  beforeEach(() => {
    mockDb.seed('community_reports', [
      report,
      { ...report, id: 'rep-2', priority: 'urgent', reason: 'child_safety', status: 'escalated' },
    ]);
  });

  it('orders the queue by priority then age', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/reports')
      .set('Cookie', cookie(users.moderator));
    expect(res.body.reports[0].priority).toBe('urgent');
  });

  it('filters by status', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/reports?status=open')
      .set('Cookie', cookie(users.moderator));
    expect(res.body.reports).toHaveLength(1);
  });

  it('searches report detail', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/reports?q=five')
      .set('Cookie', cookie(users.moderator));
    expect(res.body.reports).toHaveLength(2);
  });

  it('pages the entire pending queue in stable global priority/age/ID order and excludes resolved reports', async () => {
    const statuses = ['open', 'in_review', 'escalated'];
    const entries = Array.from({ length: 135 }, (_, index) => ({
      ...report,
      id: `report-${String(index).padStart(3, '0')}`,
      priority: index % 2 === 0 ? 'normal' : 'high',
      status: statuses[index % 3],
      createdAt: '2026-07-06T00:00:00.000Z',
    }));
    mockDb.seed(
      'community_reports',
      [...entries]
        .reverse()
        .concat(
          { ...report, id: 'resolved', status: 'actioned', priority: 'urgent' },
          { ...report, id: 'dismissed', status: 'dismissed', priority: 'urgent' }
        )
    );
    const fetchPage = (status, page) =>
      request(app)
        .get(`/api/v1/admin/community/reports?status=${status}&page=${page}&limit=20`)
        .set('Cookie', cookie(users.moderator))
        .expect(200);
    const seen = [];
    for (let page = 1; page <= 7; page += 1) {
      const result = await fetchPage('pending', page);
      expect(result.body.status).toBe('pending');
      expect(result.body.pagination).toEqual({ page, limit: 20, total: 135, totalPages: 7 });
      expect(result.body.reports.every(item => statuses.includes(item.status))).toBe(true);
      seen.push(...result.body.reports.map(item => item.id));
    }
    expect(new Set(seen).size).toBe(135);
    expect(seen[20]).toBe('report-041');
    expect(seen[134]).toBe('report-134');
    const filtered = await fetchPage('escalated', 2);
    expect(filtered.body.pagination).toEqual({ page: 2, limit: 20, total: 45, totalPages: 3 });
    expect(filtered.body.reports.every(item => item.status === 'escalated')).toBe(true);
    const clamped = await fetchPage('pending', 99);
    expect(clamped.body.pagination.page).toBe(7);
    expect(clamped.body.reports).toHaveLength(15);
    // Simulate a queue shrinking while the final page is open using fixture data only.
    mockDb.seed('community_reports', entries.slice(0, 20));
    const shortened = await fetchPage('pending', 7);
    expect(shortened.body.pagination).toEqual({ page: 1, limit: 20, total: 20, totalPages: 1 });
    await request(app)
      .get('/api/v1/admin/community/reports?status=invalid')
      .set('Cookie', cookie(users.moderator))
      .expect(400);
  });

  it('reports a storage failure rather than a fabricated empty report queue', async () => {
    const original = mockDb.find.getMockImplementation();
    mockDb.find.mockImplementation((collection, filter, options) => {
      if (collection === 'community_reports') {
        expect(options).toEqual({ throwOnError: true, requireCurrent: true });
        throw new Error('synthetic storage error');
      }
      return original(collection, filter, options);
    });
    try {
      await request(app)
        .get('/api/v1/admin/community/reports?status=pending')
        .set('Cookie', cookie(users.moderator))
        .expect(500);
    } finally {
      mockDb.find.mockImplementation(original);
    }
  });

  it('assigns a report to the acting moderator', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/reports/rep-1')
      .set('Cookie', cookie(users.moderator))
      .send({ assignToMe: true });
    expect(res.status).toBe(200);
    expect(res.body.report.assignedTo).toBe(users.moderator.id);
    expect(res.body.report.status).toBe('in_review');
  });

  it('dismisses a report and tells the reporter', async () => {
    await request(app)
      .patch('/api/v1/admin/community/reports/rep-1')
      .set('Cookie', cookie(users.moderator))
      .send({ status: 'dismissed', decision: 'No breach', decisionReason: 'Within guidelines' });
    const notification = mockDb.all('notifications').find(item => item.userId === 'u-reporter');
    expect(notification.message).toContain('did not break');
  });

  it('upholds once across repeated/concurrent requests and does not reopen a final report', async () => {
    const uphold = () =>
      request(app)
        .patch('/api/v1/admin/community/reports/rep-1')
        .set('Cookie', cookie(users.moderator))
        .send({ status: 'actioned', decision: 'Report upheld' });
    const responses = await Promise.all([uphold(), uphold()]);
    expect(responses.map(res => res.body.changed).sort()).toEqual([false, true]);
    expect(
      mockDb.all('community_user_stats').find(row => row.userId === users.member.id).upheldReports
    ).toBe(1);
    expect(mockDb.all('notifications')).toHaveLength(1);
    expect(mockDb.all('notifications')[0].message).toContain('upheld your report');
    const audits = mockDb.all('community_moderation_actions');
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: 'report_upheld',
      targetId: 'rep-1',
      moderatorId: users.moderator.id,
    });
    expect(mockDb.all('community_reports')[0].decisionHistory).toEqual([
      expect.objectContaining({
        auditId: audits[0].id,
        from: 'open',
        to: 'actioned',
        action: 'report_upheld',
      }),
    ]);
    const conflict = await request(app)
      .patch('/api/v1/admin/community/reports/rep-1')
      .set('Cookie', cookie(users.moderator))
      .send({ status: 'dismissed' });
    expect(conflict.status).toBe(409);
    expect(mockDb.all('notifications')).toHaveLength(1);
  });

  it('records real assign, escalate and dismiss actions instead of restore', async () => {
    const update = body =>
      request(app)
        .patch('/api/v1/admin/community/reports/rep-1')
        .set('Cookie', cookie(users.admin))
        .send(body);
    expect((await update({ assignToMe: true })).status).toBe(200);
    expect((await update({ status: 'escalated' })).status).toBe(200);
    expect((await update({ status: 'dismissed', decision: 'No breach' })).status).toBe(200);
    const actions = mockDb.all('community_moderation_actions');
    expect(actions.map(row => row.action)).toEqual([
      'report_assigned',
      'report_escalated',
      'report_dismissed',
    ]);
    expect(
      mockDb
        .all('community_reports')[0]
        .decisionHistory.map(row => [row.action, row.auditId, row.to])
    ).toEqual([
      ['report_assigned', actions[0].id, 'in_review'],
      ['report_escalated', actions[1].id, 'escalated'],
      ['report_dismissed', actions[2].id, 'dismissed'],
    ]);
  });

  it('rolls back report, penalty and audit if the outcome notice cannot be persisted', async () => {
    const insertAbsent = mockDb.insertIfAbsent.getMockImplementation();
    mockDb.insertIfAbsent.mockImplementation((collection, filter, doc) =>
      collection === 'notifications'
        ? Promise.resolve({ inserted: false })
        : insertAbsent(collection, filter, doc)
    );
    try {
      const res = await request(app)
        .patch('/api/v1/admin/community/reports/rep-1')
        .set('Cookie', cookie(users.moderator))
        .send({ status: 'actioned' });
      expect(res.status).toBe(500);
      expect(mockDb.all('community_reports')[0].status).toBe('open');
      expect(mockDb.all('community_moderation_actions')).toHaveLength(0);
      expect(
        mockDb.all('community_user_stats').find(row => row.userId === users.member.id)
          ?.upheldReports || 0
      ).toBe(0);
      expect(mockDb.all('notifications')).toHaveLength(0);
    } finally {
      mockDb.insertIfAbsent.mockImplementation(insertAbsent);
    }
  });

  it('will not let a plain moderator resolve an escalated report', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/reports/rep-2')
      .set('Cookie', cookie(users.moderator))
      .send({ status: 'actioned' });
    expect(res.status).toBe(403);
  });

  it('lets a senior moderator resolve an escalated report', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/reports/rep-2')
      .set('Cookie', cookie(users.admin))
      .send({ status: 'actioned', actionTaken: 'removed' });
    expect(res.status).toBe(200);
  });

  it('404s an unknown report', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/reports/nope')
      .set('Cookie', cookie(users.admin))
      .send({ status: 'dismissed' });
    expect(res.status).toBe(404);
  });
});

describe('admin members and restrictions', () => {
  it('shows a member’s posts, reports and standing without contact details', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/members/sam')
      .set('Cookie', cookie(users.moderator));
    expect(res.status).toBe(200);
    expect(res.body.posts.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body)).not.toContain('member@example.com');
  });

  it('404s a member with no community activity', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/members/nobody')
      .set('Cookie', cookie(users.moderator));
    expect(res.status).toBe(404);
  });

  const restrictionTypes = ['warned', 'read_only', 'link_blocked'];

  it.each(restrictionTypes)('applies a %s restriction and notifies the member', async type => {
    const res = await request(app)
      .post('/api/v1/admin/community/restrictions')
      .set('Cookie', cookie(users.moderator))
      .send({
        userId: users.member.id,
        type,
        reason: 'Repeated promotion',
        publicReason: 'Repeated promotional posts',
        days: 7,
      });
    expect(res.status).toBe(201);
    expect(res.body.restriction.expiresAt).toBeTruthy();
    const notification = mockDb.all('notifications').find(item => item.userId === users.member.id);
    expect(notification.actionUrl).toContain('/community/help');
  });

  it('will not let a plain moderator suspend an account', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/restrictions')
      .set('Cookie', cookie(users.moderator))
      .send({ userId: users.member.id, type: 'suspended' });
    expect(res.status).toBe(403);
  });

  it('lets a senior moderator suspend an account indefinitely', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/restrictions')
      .set('Cookie', cookie(users.admin))
      .send({ userId: users.member.id, type: 'suspended' });
    expect(res.status).toBe(201);
    expect(res.body.restriction.expiresAt).toBeNull();
  });

  it('rejects an unknown restriction type', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/restrictions')
      .set('Cookie', cookie(users.admin))
      .send({ userId: users.member.id, type: 'banished' });
    expect(res.status).toBe(400);
  });

  it('404s a restriction on an unknown member', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/restrictions')
      .set('Cookie', cookie(users.admin))
      .send({ userId: 'nobody', type: 'warned' });
    expect(res.status).toBe(404);
  });

  it('lifts a restriction', async () => {
    mockDb.seed('community_restrictions', [
      { id: 'res-1', userId: users.member.id, type: 'read_only', active: true, selfApplied: false },
    ]);
    const res = await request(app)
      .delete('/api/v1/admin/community/restrictions/res-1')
      .set('Cookie', cookie(users.moderator));
    expect(res.status).toBe(200);
    expect(mockDb.all('community_restrictions')[0].active).toBe(false);
  });

  it('will not lift a member’s own mute through the admin route', async () => {
    mockDb.seed('community_restrictions', [
      {
        id: 'mute-1',
        userId: users.member.id,
        type: 'muted_user',
        active: true,
        selfApplied: true,
      },
    ]);
    const res = await request(app)
      .delete('/api/v1/admin/community/restrictions/mute-1')
      .set('Cookie', cookie(users.moderator));
    expect(res.status).toBe(404);
  });
});

describe('admin appeals', () => {
  beforeEach(() => {
    mockDb.seed('community_appeals', [
      {
        id: 'app-1',
        userId: users.member.id,
        targetType: 'content',
        targetId: 'd-1',
        message: 'I do not think this broke the guidelines because it was on topic.',
        status: 'open',
        createdAt: '2026-07-07T00:00:00.000Z',
      },
    ]);
  });

  it('lists appeals for a senior moderator', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/appeals')
      .set('Cookie', cookie(users.admin));
    expect(res.status).toBe(200);
    expect(res.body.appeals).toHaveLength(1);
  });

  it('refuses the appeals queue to a plain moderator', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/appeals')
      .set('Cookie', cookie(users.moderator));
    expect(res.status).toBe(403);
  });

  const memberAppeal = async () => {
    const notice = mockDb.all('notifications').at(-1);
    const submitted = await request(app)
      .post('/api/v1/community/me/appeals')
      .set('Cookie', cookie(users.member))
      .send({ noticeId: notice.id, message: 'Please review the context of this decision.' })
      .expect(201);
    return `/api/v1/admin/community/appeals/${submitted.body.appealId}`;
  };
  const staffPatch = (url, body) =>
    request(app).patch(url).set('Cookie', cookie(users.admin)).send(body);
  const restrict = () =>
    request(app)
      .post('/api/v1/admin/community/restrictions')
      .set('Cookie', cookie(users.moderator))
      .send({ userId: users.member.id, type: 'read_only', publicReason: 'Original public reason' })
      .expect(201);

  it('connects the member notice to a senior review, deliberate single restriction lift, outcome and audit', async () => {
    await restrict();
    const url = await memberAppeal();
    await restrict();
    const detail = await request(app).get(url).set('Cookie', cookie(users.admin)).expect(200);
    expect(detail.body.context).toMatchObject({
      kind: 'restriction',
      state: 'Active',
      originalReviewer: users.moderator.id,
      reversed: false,
    });
    const outcome = {
      status: 'overturned',
      decisionReason: 'The original restriction was applied in error.',
    };
    await staffPatch(url, outcome).expect(409);
    const response = await staffPatch(url, { ...outcome, liftRestriction: true }).expect(200);
    expect(response.body.appeal.status).toBe('overturned');
    await staffPatch(url, { ...outcome, liftRestriction: true }).expect(200);
    expect(mockDb.all('community_restrictions').map(item => item.active)).toEqual([false, true]);
    const notices = mockDb.all('notifications').filter(n => n.type === 'community_appeal_outcome');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ userId: users.member.id, message: outcome.decisionReason });
    const audit = await request(app)
      .get('/api/v1/admin/community/audit')
      .set('Cookie', cookie(users.moderator))
      .expect(200);
    const decisions = audit.body.actions.filter(a => a.action === 'appeal_overturned');
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      targetId: response.body.appeal.id,
      moderatorId: users.admin.id,
      note: 'restriction_lifted',
    });
    expect(JSON.stringify(decisions)).not.toContain(outcome.decisionReason);
    expect(JSON.stringify(decisions)).not.toContain('Please review the context');
    expect(response.body.appeal.decisionReason).toBe(outcome.decisionReason);
  });

  it('keeps content untouched; overturn confirms only after a separate human restoration', async () => {
    const original = '/api/v1/admin/community/content/discussion/d-1/action';
    const moderate = action =>
      request(app)
        .post(original)
        .set('Cookie', cookie(users.moderator))
        .send({ action, publicReason: 'A review of this discussion was requested.' })
        .expect(200);
    await moderate('hide');
    const url = await memberAppeal();
    const outcome = {
      status: 'overturned',
      decisionReason: 'The original post has been separately restored.',
    };
    await staffPatch(url, outcome).expect(409);
    expect(mockDb.all('community_discussions')[0].state).toBe('hidden');
    await moderate('restore');
    await staffPatch(url, outcome).expect(200);
    expect(mockDb.all('community_discussions')[0].state).toBe('published');
  });

  it('keeps a spam mark manual after publication since its ranking penalty still applies', async () => {
    const path = '/api/v1/admin/community/content/discussion/d-1/action';
    await request(app)
      .post(path)
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'mark_spam' })
      .expect(200);
    const entry = mockDb
      .all('community_moderation_actions')
      .find(item => item.action === 'mark_spam');
    const notice = mockDb.all('notifications').at(-1);
    expect(notice.metadata.appealActionId).toBeUndefined();
    await request(app)
      .post(path)
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'restore' })
      .expect(200);
    const record = mockDb.all('community_discussions')[0];
    expect(record).toMatchObject({ state: 'published', moderationPenalty: 1 });

    // A briefly linked or historic manual record must not be offered as a new
    // automatic remedy or closed as successfully reversed based on publication alone.
    notice.metadata = { appealActionId: entry.id };
    const own = await request(app)
      .get('/api/v1/community/me/appeals')
      .set('Cookie', cookie(users.member))
      .expect(200);
    expect(own.body.notices).toEqual([]);
    mockDb.seed('community_appeals', [
      {
        id: 'manual-spam',
        userId: users.member.id,
        status: 'open',
        source: {
          kind: 'discussion',
          id: record.id,
          action: 'mark_spam',
          actor: users.moderator.id,
          auditId: entry.id,
        },
        notice: { id: notice.id, title: notice.title },
        message: 'Please reconsider the original mark.',
      },
    ]);
    const url = '/api/v1/admin/community/appeals/manual-spam';
    const detail = await request(app).get(url).set('Cookie', cookie(users.admin)).expect(200);
    expect(detail.body.context).toBeNull();
    await staffPatch(url, {
      status: 'overturned',
      decisionReason: 'This item is published again.',
    }).expect(409);
    expect(mockDb.all('community_appeals')[0].status).toBe('open');
    expect(record.moderationPenalty).toBe(1);
  });

  it('upholds a linked decision with the reason and leaves the restriction in place', async () => {
    await restrict();
    const url = await memberAppeal();
    const reason = 'The original restriction remains appropriate.';
    await staffPatch(url, { status: 'upheld', decisionReason: reason }).expect(200);
    expect(mockDb.all('community_restrictions')[0].active).toBe(true);
    const own = await request(app)
      .get('/api/v1/community/me/appeals')
      .set('Cookie', cookie(users.member))
      .expect(200);
    expect(own.body.appeals).toContainEqual(
      expect.objectContaining({ status: 'upheld', decisionReason: reason })
    );
  });

  it('rolls the entire resolution back if its outcome notice cannot be stored', async () => {
    await restrict();
    const url = await memberAppeal();
    const insert = mockDb.insertOne.getMockImplementation();
    const failed = jest
      .spyOn(mockDb, 'insertOne')
      .mockImplementation((collection, document, options) =>
        collection === 'notifications'
          ? Promise.reject(new Error('Synthetic receipt failure'))
          : insert(collection, document, options)
      );
    try {
      await staffPatch(url, {
        status: 'overturned',
        decisionReason: 'Our review found an error.',
        liftRestriction: true,
      }).expect(503);
    } finally {
      failed.mockImplementation(insert);
    }
    expect(mockDb.all('community_restrictions')[0].active).toBe(true);
    expect(mockDb.all('community_appeals').at(-1).status).toBe('open');
    expect(
      mockDb.all('community_moderation_actions').some(item => item.action === 'appeal_overturned')
    ).toBe(false);
  });

  it('rejects an unknown appeal status', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/appeals/app-1')
      .set('Cookie', cookie(users.admin))
      .send({ status: 'ignored' });
    expect(res.status).toBe(400);
  });

  it('404s an unknown appeal', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/appeals/nope')
      .set('Cookie', cookie(users.admin))
      .send({ status: 'upheld' });
    expect(res.status).toBe(404);
  });
});

describe('admin settings and audit', () => {
  it('reads the effective settings', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/settings')
      .set('Cookie', cookie(users.admin));
    expect(res.status).toBe(200);
    expect(res.body.settings.requireAdultDeclaration).toBe(true);
  });

  it('refuses settings to a plain moderator', async () => {
    const res = await request(app)
      .get('/api/v1/admin/community/settings')
      .set('Cookie', cookie(users.moderator));
    expect(res.status).toBe(403);
  });

  it('updates booleans and numbers', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/settings')
      .set('Cookie', cookie(users.admin))
      .send({
        quarantineLowTrustLinks: false,
        requireAdultDeclaration: false,
        autoArchiveDays: 500,
        maxRepliesPerHour: 5,
      });
    expect(res.status).toBe(200);
    expect(res.body.settings.autoArchiveDays).toBe(500);
    expect(res.body.settings.quarantineLowTrustLinks).toBe(false);
  });

  it('ignores a non-numeric value for a numeric setting', async () => {
    const res = await request(app)
      .patch('/api/v1/admin/community/settings')
      .set('Cookie', cookie(users.admin))
      .send({ autoArchiveDays: 'soon' });
    expect(res.body.settings.autoArchiveDays).toBe(1095);
  });

  it('updates an existing settings document rather than inserting a second', async () => {
    await request(app)
      .patch('/api/v1/admin/community/settings')
      .set('Cookie', cookie(users.admin))
      .send({ maxDiscussionsPerDay: 3 });
    await request(app)
      .patch('/api/v1/admin/community/settings')
      .set('Cookie', cookie(users.admin))
      .send({ maxDiscussionsPerDay: 4 });
    expect(mockDb.all('community_settings')).toHaveLength(1);
  });

  it('returns the audit trail, newest first', async () => {
    await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'hide', reason: 'spam' });
    const res = await request(app)
      .get('/api/v1/admin/community/audit')
      .set('Cookie', cookie(users.moderator));
    expect(res.status).toBe(200);
    expect(res.body.actions[0].action).toBe('hide');
  });

  it('searches the audit trail', async () => {
    await request(app)
      .post('/api/v1/admin/community/content/discussion/d-1/action')
      .set('Cookie', cookie(users.moderator))
      .send({ action: 'hide', reason: 'spam' });
    const res = await request(app)
      .get('/api/v1/admin/community/audit?q=zzzz')
      .set('Cookie', cookie(users.moderator));
    expect(res.body.actions).toHaveLength(0);
  });

  it('seeds categories on demand', async () => {
    const res = await request(app)
      .post('/api/v1/admin/community/seed-categories')
      .set('Cookie', cookie(users.admin));
    expect(res.status).toBe(200);
    expect(res.body.created).toBeGreaterThan(0);
  });
});
