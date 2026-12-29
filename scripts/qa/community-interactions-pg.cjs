'use strict';

// Usage: NODE_ENV=test CI=true E2E_MODE=full NOWTRADES_LOCAL_ACCEPTANCE=true
// DATABASE_URL=postgresql://...@127.0.0.1:<port>/nowtrades_e2e node scripts/qa/community-interactions-pg.cjs
// Never run on a shared database. The compatibility adapter validates local
// host and throwaway database name before either worker or test setup connects.
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const configuration = require('../neon-adapter/config');
if (!configuration().localAcceptance) {
  throw Error('Disposable loopback acceptance database required');
}
const db = require('../../db-unified');
const database = require('../../db');
const { COLLECTIONS: C } = require('../../models/CommunityContent');
const jwt = require('jsonwebtoken');

async function worker() {
  await db.initializeDatabase();
  const express = require('express');
  const app = express().use(express.json()).use(require('cookie-parser')());
  app.use('/api/v1/community', require('../../routes/community'));
  app.use('/api/v1/community', require('../../routes/community-interactions'));
  const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port));
  process.on('disconnect', () => {
    server.closeAllConnections();
    server.close(() => {
      database.close().catch(error => {
        console.error(error);
        process.exitCode = 1;
      });
    });
  });
}

async function test() {
  const stableId = randomBytes(7).toString('hex');
  const id = `discussion_${stableId}`;
  const replyId = `creply_${stableId}`;
  const category = {
    id: `ccat_${stableId}`,
    slug: `test-${stableId}`,
    visible: true,
    followerCount: 0,
  };
  const users = Object.fromEntries(
    ['owner', 'reader', 'staff'].map(kind => {
      const identifier = `${kind}_${stableId}`;
      return [
        kind,
        {
          id: identifier,
          role: kind === 'staff' ? 'admin' : 'customer',
          email: `${identifier}@example.invalid`,
          verified: true,
          adultDeclaration: true,
          communityHandle: identifier,
          createdAt: '2024-01-01T00:00:00Z',
        },
      ];
    })
  );
  const createdAt = new Date().toISOString();
  const base = '/api/v1/community';
  const route = `${base}/discussions/${stableId}`;
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  const children = [];
  const ports = [];
  try {
    await database.connect();
    for (const person of Object.values(users)) {
      await db.insertOne('users', person, { throwOnError: true });
    }
    await db.insertOne(C.categories, category, { throwOnError: true });
    await db.insertOne(
      C.discussions,
      {
        id,
        stableId,
        title: 'Local fixture',
        slug: 'test-fixture',
        state: 'published',
        categorySlug: category.slug,
        authorId: users.owner.id,
        author: { handle: 'owner' },
        createdAt,
        lastActivityAt: createdAt,
        poll: {
          options: [
            { id: 'left', label: 'First' },
            { id: 'right', label: 'Second' },
          ],
        },
        participants: [],
        saveCount: 0,
      },
      { throwOnError: true }
    );
    await db.insertOne(
      C.replies,
      {
        id: replyId,
        discussionId: id,
        authorId: users.reader.id,
        state: 'published',
        author: { handle: 'reader' },
        bodyText: 'Fixture reply',
        createdAt,
      },
      { throwOnError: true }
    );
    for (let i = 0; i < 2; i++) {
      const child = fork(__filename, ['worker'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
      children.push(child);
      ports.push(
        await new Promise((resolve, reject) => {
          child.once('message', resolve);
          child.once('error', reject);
          child.once('exit', code => reject(Error(`Worker exited: ${code}`)));
        })
      );
    }
    const request = async (i, method, path, actor, body) => {
      const token = jwt.sign(
        { id: actor.id, role: actor.role, email: actor.email },
        process.env.JWT_SECRET,
        { expiresIn: '10m' }
      );
      const response = await fetch(`http://127.0.0.1:${ports[i % 2]}${path}`, {
        method,
        headers: {
          // Connections are independent; leave no idle pooled socket between rounds.
          Connection: 'close',
          cookie: `token=${token}`,
          'X-Community-Account': actor.id,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(45000),
      });
      return { status: response.status, body: await response.json() };
    };
    const repeat = (method, path, actor, body) =>
      Promise.all(Array.from({ length: 6 }, (_, i) => request(i, method, path, actor, body)));
    const assertAll = results =>
      assert.ok(
        results.every(r => r.status === 200),
        JSON.stringify(results)
      );
    const by = (name, filter) => db.find(name, filter, { throwOnError: true });
    assertAll(
      await repeat('POST', `${base}/posts/${replyId}/reactions`, users.owner, {
        reaction: 'helpful',
      })
    );
    assert.equal((await by(C.reactions, { targetId: replyId })).length, 1);
    assert.equal((await by(C.userStats, { userId: users.reader.id }))[0].helpfulVotesReceived, 1);
    assertAll(await repeat('POST', `${route}/save`, users.reader, {}));
    assertAll(await repeat('POST', `${route}/follow`, users.reader, {}));
    assertAll(await repeat('POST', `${base}/categories/${category.id}/follow`, users.reader, {}));
    assert.equal((await by(C.bookmarks, { discussionId: id })).length, 1);
    assert.equal((await by(C.follows, { targetId: id })).length, 1);
    assert.equal((await by(C.follows, { targetId: category.id })).length, 1);
    assert.equal((await by(C.discussions, { id }))[0].saveCount, 1);
    assert.equal((await by(C.categories, { id: category.id }))[0].followerCount, 1);
    const ballots = await repeat('POST', `${route}/poll-vote`, users.reader, { optionId: 'right' });
    assert.deepEqual(ballots.map(x => x.status).sort(), [200, 409, 409, 409, 409, 409]);
    assert.equal((await by(C.pollVotes, { discussionId: id })).length, 1);
    assert.equal(
      (await request(0, 'GET', `${route}?trackView=false`, users.reader)).body.viewerState.myVote,
      'right'
    );
    assert.equal(
      (await request(1, 'GET', `${route}?trackView=false`, users.owner)).body.viewerState.myVote,
      null
    );
    assertAll(await repeat('POST', `${route}/solve`, users.owner, { replyId }));
    assertAll(await repeat('POST', `${route}/official-answer`, users.staff, { replyId }));
    let stats = (await by(C.userStats, { userId: users.reader.id }))[0];
    assert.equal(stats.helpfulAnswers, 1);
    assert.equal(stats.officialAnswers, 1);
    assert.equal((await by(C.moderationActions, { targetId: replyId })).length, 1);
    assertAll(
      await repeat('POST', `${route}/official-answer`, users.staff, { replyId, official: false })
    );
    assertAll(await repeat('POST', `${route}/solve`, users.owner, {}));
    assertAll(await repeat('DELETE', `${base}/posts/${replyId}/reactions/helpful`, users.owner));
    stats = (await by(C.userStats, { userId: users.reader.id }))[0];
    assert.equal(stats.helpfulAnswers, 0);
    assert.equal(stats.officialAnswers, 0);
    assert.equal(stats.helpfulVotesReceived, 0);
    assert.equal((await by(C.moderationActions, { targetId: replyId })).length, 2);
    // Exercise the same stats collection from a different process and
    // outside interaction transactions, as ordinary discussion writers do.
    const reputation = require('../../services/community.service');
    const firstCredits = Array.from({ length: 8 }, () =>
      reputation.bumpUserStats(users.owner.id, { replies: 1 })
    );
    await Promise.all(firstCredits);
    const ownerStats = await by(C.userStats, { userId: users.owner.id });
    assert.equal(ownerStats.length, 1);
    assert.equal(ownerStats[0].replies, 8);
    const reactUrl = `${base}/posts/${replyId}/reactions`;
    assert.equal(
      (await request(0, 'POST', reactUrl, users.owner, { reaction: 'helpful' })).status,
      200
    );
    const [undo] = await Promise.all([
      request(1, 'DELETE', `${reactUrl}/helpful`, users.owner),
      ...Array.from({ length: 8 }, () =>
        reputation.bumpUserStats(users.reader.id, { helpfulVotesReceived: 1 })
      ),
    ]);
    assert.equal(undo.status, 200);
    assert.equal((await by(C.userStats, { userId: users.reader.id }))[0].helpfulVotesReceived, 8);

    // Exercise a real DB write failure through the API; scope the trigger to this
    // synthetic reply only, in the disposable database explicitly required above.
    const probe = new (require('pg').Client)({ connectionString: process.env.DATABASE_URL });
    await probe.connect();
    const trigger = `qa_community_${stableId}`;
    try {
      await probe.query(`CREATE FUNCTION ${trigger}() RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN IF NEW.name = 'community_moderation_actions'
        AND NEW.documents -> -1 ->> 'targetId' = '${replyId}' AND NEW.documents <> OLD.documents
        THEN RAISE EXCEPTION 'synthetic moderation journal write fault'; END IF; RETURN NEW; END; $$`);
      await probe.query(
        `CREATE TRIGGER ${trigger} BEFORE UPDATE ON nowtrades_collections FOR EACH ROW EXECUTE FUNCTION ${trigger}()`
      );
      // A best-effort secondary write may catch its own SQL error. PostgreSQL
      // then reports ROLLBACK as the final command instead of rejecting COMMIT.
      // A previously staged business change must not get acknowledged either.
      await assert.rejects(
        db.withTransaction(
          async () => {
            await db.updateOne(
              C.replies,
              { id: replyId },
              { $set: { qaCommitMarker: stableId } },
              { throwOnError: true }
            );
            await db
              .insertOne(
                C.moderationActions,
                { id: `local_${stableId}`, targetId: replyId },
                { throwOnError: true }
              )
              .catch(() => null);
            return { accepted: true };
          },
          { requireRollback: true }
        ),
        { code: 'TRANSACTION_ROLLED_BACK' }
      );
      assert.ok(!Object.hasOwn((await by(C.replies, { id: replyId }))[0], 'qaCommitMarker'));

      const failed = await request(1, 'POST', `${route}/official-answer`, users.staff, { replyId });
      assert.equal(failed.status, 500);
      assert.equal((await by(C.replies, { id: replyId }))[0].isOfficialAnswer, false);
      assert.equal((await by(C.userStats, { userId: users.reader.id }))[0].officialAnswers, 0);
      assert.equal((await by(C.moderationActions, { targetId: replyId })).length, 2);
    } finally {
      await probe.query(`DROP TRIGGER IF EXISTS ${trigger} ON nowtrades_collections`);
      await probe.query(`DROP FUNCTION IF EXISTS ${trigger}()`);
      await probe.end();
    }
    console.log(
      'PASS: two HTTP workers, real PostgreSQL, six concurrent requests per action, confirmed stored counts, recorded vote and atomic rollback on audit failure.'
    );
  } finally {
    for (const child of children) {
      if (child.connected) {
        child.disconnect();
      }
    }
    for (const person of Object.values(users)) {
      await db.deleteMany(C.userStats, { userId: person.id }, { throwOnError: true });
      await db.deleteMany('notifications', { userId: person.id }, { throwOnError: true });
      await db.deleteOne('users', { id: person.id }, { throwOnError: true });
    }
    for (const [table, filter] of [
      [C.reactions, { targetId: replyId }],
      [C.pollVotes, { discussionId: id }],
      [C.moderationActions, { targetId: replyId }],
      [C.bookmarks, { discussionId: id }],
      [C.follows, { targetId: id }],
      [C.follows, { targetId: category.id }],
      [C.replies, { id: replyId }],
      [C.discussions, { id }],
      [C.categories, { id: category.id }],
    ]) {
      await db.deleteMany(table, filter, { throwOnError: true });
    }
    await database.close();
  }
}
(process.argv[2] === 'worker' ? worker() : test()).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
