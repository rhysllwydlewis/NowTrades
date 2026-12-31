'use strict';

// Actual application routes, real local PostgreSQL, synthetic members only.
// No mail clients, live notification workers or external services are started.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
if (!require('../neon-adapter/config')().localAcceptance || process.env.EMAIL_ENABLED !== 'false') {
  throw Error('Disposable loopback acceptance database with email disabled required');
}
process.env.JWT_SECRET ||= randomBytes(32).toString('hex');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const db = require('../../db-unified');
const database = require('../../db');
const community = require('../../services/community.service');
const { COLLECTIONS: C } = require('../../models/CommunityContent');
const notificationRouter = require('../../routes/notifications');
const { authRequired, JWT_SECRET } = require('../../middleware/auth');
const { csrfProtection } = require('../../middleware/csrf');
const logger = require('../../utils/logger');
const express = require('express');
const app = express().use(express.json()).use(require('cookie-parser')());
notificationRouter.initializeDependencies({
  authRequired,
  csrfProtection,
  logger,
  mongoDb: database,
  getWebSocketServer: () => null,
});
const notifications = '/api/v1/notifications';
const settings = '/api/me/settings';
const forum = '/api/v1/community';
app.use(notifications, notificationRouter);
app.use(settings, require('../../routes/settings'));
app.use(forum, require('../../routes/community-discovery'));
app.use(forum, require('../../routes/community-interactions'));

async function main() {
  const suffix = randomBytes(6).toString('hex');
  const id = name => name + '_' + suffix;
  const users = Object.fromEntries(
    ['author', 'member', 'follower', 'quiet', 'muteduser', 'mutedcat', 'mutedthread'].map(name => [
      name,
      {
        id: id(name),
        communityHandle: id(name),
        name,
        role: 'customer',
        verified: true,
        email: id(name) + '@example.invalid',
        adultDeclaration: true,
        createdAt: '2022-01-01T00:00:00Z',
      },
    ])
  );
  const thread = {
    id: id('thread'),
    stableId: suffix,
    slug: 'fixture-discussion',
    title: 'Choosing a finish',
    state: 'published',
    categorySlug: id('trade'),
    authorId: users.member.id,
    participants: [],
    createdAt: new Date().toISOString(),
    author: { handle: users.member.communityHandle },
  };
  const category = {
    id: id('category'),
    slug: thread.categorySlug,
    name: 'Carpentry',
    visible: true,
  };
  const strict = { throwOnError: true };
  const call = async (method, path, actor, body, status = 200) => {
    const token = jwt.sign({ id: actor.id, role: actor.role, email: actor.email }, JWT_SECRET, {
      expiresIn: '5m',
    });
    let r = request(app)
      [method](path)
      .set('Cookie', 'token=' + token)
      .set('X-Community-Account', actor.id)
      .set('X-Settings-Account', actor.id)
      .set('X-Notification-Account', actor.id);
    if (body !== undefined) {
      r = r.send(body);
    }
    const res = await r;
    assert.equal(res.status, status, method + ' ' + path + ' ' + JSON.stringify(res.body));
    return res.body;
  };
  const get = (route, actor = users.member) => call('get', route, actor);
  const rows = actor => db.find('notifications', { userId: actor.id }, strict);
  await db.initializeDatabase();
  try {
    for (const user of Object.values(users)) {
      await db.insertOne('users', user, strict);
    }
    await db.insertOne(C.categories, category, strict);
    await db.insertOne(C.discussions, thread, strict);
    for (const user of Object.values(users)) {
      await db.insertOne(
        C.follows,
        {
          id: id('follow_' + user.name),
          targetType: 'discussion',
          targetId: thread.id,
          userId: user.id,
        },
        strict
      );
    }
    // Save one preference at a time. A second view or a sound-only save cannot enrol recipients by default.
    assert.equal((await get(settings, users.quiet)).communityDigestCadence, 'none');
    await call('patch', forum + '/me/profile', users.quiet, {
      notificationPreferences: { inApp: false },
    });
    await call('patch', forum + '/me/profile', users.quiet, {
      notificationPreferences: { email: 'daily' },
    });
    await call('post', settings, users.quiet, { communityDigestCadence: 'weekly' });
    await call('post', settings, users.quiet, { communityDigestCadence: 'weekly' });
    await call('post', settings, users.quiet, { notify: 'false' }, 400);
    await call('post', settings, users.quiet, { communityDigestCadence: 'immediate' }, 400);
    assert.deepEqual((await get(forum + '/me', users.quiet)).notificationPreferences, {
      inApp: false,
      email: 'weekly',
    });

    for (const [who, kind, targetId] of [
      [users.muteduser, 'user', users.author.id],
      [users.mutedcat, 'category', category.id],
      [users.mutedthread, 'discussion', thread.stableId],
    ]) {
      await call('post', forum + '/me/mutes', who, { kind, targetId });
    }
    const mentions = ['member', 'quiet', 'muteduser', 'mutedcat', 'mutedthread']
      .map(k => '@' + users[k].communityHandle)
      .join(' ');
    const answer = await call(
      'post',
      forum + '/discussions/' + thread.stableId + '/replies',
      users.author,
      { body: 'For this timber, use a sample of the finish on an offcut first. ' + mentions },
      201
    );
    assert.equal(answer.pendingReview, false);
    const [mention] = await rows(users.member);
    assert.equal(
      (await rows(users.member)).length,
      1,
      'one notification for mentioned thread author/follower'
    );
    assert.equal(mention.type, 'community_mention');
    assert.equal(mention.isRead, false);
    assert.ok(mention.actionUrl.endsWith('#reply-' + answer.reply.id));
    assert.deepEqual(
      (await rows(users.follower)).map(x => x.type),
      ['community_reply']
    );
    for (const who of ['quiet', 'muteduser', 'mutedcat', 'mutedthread', 'author']) {
      assert.equal((await rows(users[who])).length, 0, 'no optional alert for ' + who);
    }
    const required = {
      id: id('decision'),
      userId: users.quiet.id,
      type: 'community_moderation',
      title: 'Moderator decision',
      actionUrl: '/community/help',
    };
    await Promise.all(
      Array.from({ length: 4 }, () => community.createNotification(required, { required: true }))
    );
    assert.equal(
      (await rows(users.quiet)).length,
      1,
      'required notice stays deliverable and idempotent'
    );

    // Existing read/expired/dismissed/staff rows must not move or inflate the member bell.
    const records = {
      oldUnread: { read: false },
      oldRead: { read: true },
      modernRead: { isRead: true, read: false },
      missed: { isRead: false },
      expired: { isRead: false, expiresAt: '2000-01-01T00:00:00Z' },
      hidden: { isRead: false, isDismissed: true },
      staff: { isRead: false, category: 'admin' },
    };
    for (const [key, flags] of Object.entries(records)) {
      await db.insertOne(
        'notifications',
        {
          id: id(key),
          userId: users.member.id,
          type: 'system',
          category: 'community',
          title: key,
          createdAt: new Date().toISOString(),
          ...flags,
        },
        strict
      );
    }
    let list = await get(notifications);
    assert.equal(list.unreadCount, 3);
    assert.equal((await get(notifications + '/unread-count')).count, 3);
    assert.equal((await get(notifications + '?unreadOnly=true')).notifications.length, 3);
    const readRows = (await get(notifications + '?readOnly=true')).notifications;
    assert.deepEqual(readRows.map(x => x.id).sort(), [id('oldRead'), id('modernRead')].sort());
    assert.ok(readRows.every(x => x.isRead === true));
    await call('put', notifications + '/' + id('oldUnread') + '/read', users.member);
    const firstRead = (await db.findOne('notifications', { id: id('oldUnread') }, strict)).readAt;
    await call('put', notifications + '/' + id('oldUnread') + '/read', users.member);
    assert.equal(
      (await db.findOne('notifications', { id: id('oldUnread') }, strict)).readAt,
      firstRead
    );
    assert.equal((await call('put', notifications + '/mark-all-read', users.member)).count, 2);
    assert.equal((await call('put', notifications + '/mark-all-read', users.member)).count, 0);
    assert.equal((await get(notifications + '/unread-count')).count, 0);
    for (const name of ['expired', 'hidden', 'staff']) {
      assert.equal((await db.findOne('notifications', { id: id(name) }, strict)).isRead, false);
    }
    assert.equal((await get(notifications + '/unread-count', users.follower)).count, 1);
    await call('put', notifications + '/' + mention.id + '/dismiss', users.member);
    list = await get(notifications);
    assert.ok(!list.notifications.some(row => row.id === mention.id));
    await call('delete', notifications + '/' + id('oldRead'), users.member);
    assert.equal(await db.findOne('notifications', { id: id('oldRead') }, strict), null);
    console.log(
      'PASS: real reply -> one mention / one follower alert; 3 mutes + opt-out + no self-alert; required notice exactly once on four attempts; saved choices; legacy/current read filters, badge, retry timestamp, bulk, dismissal and deletion.'
    );
  } finally {
    for (const user of Object.values(users)) {
      for (const name of [C.follows, C.restrictions, C.userStats, 'notifications']) {
        await db.deleteMany(name, { userId: user.id }, strict);
      }
      await db.deleteOne('users', { id: user.id }, strict);
    }
    await db.deleteMany(C.replies, { discussionId: thread.id }, strict);
    await db.deleteOne(C.discussions, { id: thread.id }, strict);
    await db.deleteOne(C.categories, { id: category.id }, strict);
    await database.close();
  }
}
main().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
