'use strict';

const t = process.env.ADMIN_COMMUNITY_DECISIONS_TEST_POSTGRES === '1' ? test : test.skip;

// The existing API suite covers the real middleware. This fixture isolates the
// transaction and persistence contract using a fixed synthetic moderator.
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => next(),
  userExtractionMiddleware: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/community', () => ({
  requireCommunityEnabled: jest.requireActual('../../middleware/community').requireCommunityEnabled,
  attachViewer: (req, _res, next) => {
    req.viewer = { user: req.user };
    next();
  },
  requireModerator: (_req, _res, next) => next(),
  requireSeniorModerator: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({
  apiLimiter: (_req, _res, next) => next(),
  writeLimiter: (_req, _res, next) => next(),
}));

t(
  'native isolated PostgreSQL commits one upheld report and held approval, rolls back notices/audit on failure',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(process.env.NODE_ENV).toBe('test');
    expect(process.env.CI).toBe('true');
    expect(process.env.NOWTRADES_LOCAL_ACCEPTANCE).toBe('true');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { randomUUID } = require('node:crypto');
    const express = require('express');
    const request = require('supertest');
    const db = require('../../db-unified');
    const adapter = require('../../db');
    const C = require('../../models/CommunityContent').COLLECTIONS;
    const prefix = `qa-community-moderation-${randomUUID()}`;
    const actor = `${prefix}-moderator`;
    const author = `${prefix}-author`;
    const reporter = `${prefix}-reporter`;
    const reports = [`${prefix}-report`, `${prefix}-report-rollback`];
    const posts = [`${prefix}-held`, `${prefix}-held-rollback`];
    const version = '2026-12-01T10:00:00.000Z';
    const strict = { throwOnError: true, requireCurrent: true };
    const app = express()
      .use(express.json())
      .use((req, _res, next) => {
        req.user = { id: actor, role: 'admin' };
        next();
      })
      .use('/admin', require('../../routes/admin-community'));
    const uphold = id =>
      request(app)
        .patch(`/admin/reports/${id}`)
        .send({ status: 'actioned', expectedUpdatedAt: version });
    const approve = id =>
      request(app)
        .post(`/admin/content/discussion/${id}/action`)
        .send({ action: 'approve', expectedUpdatedAt: version });
    await db.initializeDatabase();
    try {
      for (const id of reports) {
        await db.insertOne(
          C.reports,
          {
            id,
            status: 'open',
            reportedUserId: author,
            reporterId: reporter,
            createdAt: version,
            updatedAt: version,
          },
          strict
        );
      }
      for (const id of posts) {
        await db.insertOne(
          C.discussions,
          {
            id,
            authorId: author,
            state: 'quarantined',
            title: 'Synthetic held post',
            bodyText: 'Inert fixture',
            createdAt: version,
            updatedAt: version,
          },
          strict
        );
      }
      const outcomes = await Promise.all([uphold(reports[0]), uphold(reports[0])]);
      expect(outcomes.map(res => res.status)).toEqual([200, 200]);
      expect(outcomes.map(res => res.body.changed).sort()).toEqual([false, true]);
      expect(await db.findOne(C.userStats, { userId: author }, strict)).toMatchObject({
        upheldReports: 1,
      });
      expect(await db.count(C.moderationActions, { targetId: reports[0] }, strict)).toBe(1);
      expect(await db.count('notifications', { userId: reporter }, strict)).toBe(1);
      const missingRevision = await request(app)
        .post(`/admin/content/discussion/${posts[0]}/action`)
        .send({ action: 'approve' });
      expect(missingRevision.status).toBe(409);
      expect(await db.findOne(C.discussions, { id: posts[0] }, strict)).toMatchObject({
        state: 'quarantined',
      });
      expect(await db.count(C.moderationActions, { targetId: posts[0] }, strict)).toBe(0);
      expect(await db.count('notifications', { userId: author }, strict)).toBe(0);
      const content = await Promise.all([approve(posts[0]), approve(posts[0])]);
      expect(content.map(res => res.status).sort()).toEqual([200, 409]);
      expect(await db.findOne(C.discussions, { id: posts[0] }, strict)).toMatchObject({
        state: 'published',
      });
      expect(await db.count(C.moderationActions, { targetId: posts[0] }, strict)).toBe(1);
      expect(await db.count('notifications', { userId: author }, strict)).toBe(1);
      expect(await db.findOne('notifications', { userId: author }, strict)).toMatchObject({
        title: 'Your post is now published',
        message: 'Your post was approved and is now visible in the community.',
        actionUrl: '/community',
        actionText: 'View community',
      });
      const originalInsert = db.insertOne;
      const failedAudit = jest
        .spyOn(db, 'insertOne')
        .mockImplementation((collection, row, options) =>
          collection === C.moderationActions && row.targetId === posts[1]
            ? Promise.resolve(false)
            : originalInsert(collection, row, options)
        );
      try {
        expect((await approve(posts[1])).status).toBe(500);
        expect(await db.findOne(C.discussions, { id: posts[1] }, strict)).toMatchObject({
          state: 'quarantined',
          updatedAt: version,
        });
        expect(await db.count(C.moderationActions, { targetId: posts[1] }, strict)).toBe(0);
        expect(await db.count('notifications', { userId: author }, strict)).toBe(1);
      } finally {
        failedAudit.mockRestore();
      }
      const originalAbsent = db.insertIfAbsent;
      const failedNotice = jest
        .spyOn(db, 'insertIfAbsent')
        .mockImplementation((collection, filter, row) =>
          collection === 'notifications' && row.id === `cnotif_report_${reports[1]}`
            ? Promise.resolve({ inserted: false })
            : originalAbsent(collection, filter, row)
        );
      try {
        expect((await uphold(reports[1])).status).toBe(500);
        expect(await db.findOne(C.reports, { id: reports[1] }, strict)).toMatchObject({
          status: 'open',
          updatedAt: version,
        });
        expect(await db.findOne(C.userStats, { userId: author }, strict)).toMatchObject({
          upheldReports: 1,
        });
        expect(await db.count(C.moderationActions, { targetId: reports[1] }, strict)).toBe(0);
        expect(await db.count('notifications', { userId: reporter }, strict)).toBe(1);
      } finally {
        failedNotice.mockRestore();
      }
      const retry = await uphold(reports[1]);
      expect(retry.status).toBe(200);
      expect(await db.findOne(C.userStats, { userId: author }, strict)).toMatchObject({
        upheldReports: 2,
      });
    } finally {
      await db.deleteMany(
        C.moderationActions,
        { targetId: { $in: [...reports, ...posts] } },
        strict
      );
      await db.deleteMany(C.reports, { id: { $in: reports } }, strict);
      await db.deleteMany(C.discussions, { id: { $in: posts } }, strict);
      await db.deleteMany(C.userStats, { userId: author }, strict);
      await db.deleteMany('notifications', { userId: { $in: [author, reporter] } }, strict);
      await adapter.close();
    }
  },
  60000
);
