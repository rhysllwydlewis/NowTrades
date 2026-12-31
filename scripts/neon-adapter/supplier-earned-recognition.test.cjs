'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

// This opt-in runs only against the already-provisioned loopback fixture used
// by the backend acceptance workflow; never load an ambient app database.
test(
  'recorded jobs, moderated ratings and actual replies change current and stored trade recognition',
  { skip: process.env.NOWTRADES_LOCAL_ACCEPTANCE !== 'true' },
  async () => {
    assert.equal(require('./config')().localAcceptance, true, 'Private test database required');
    const db = require('../../db');
    const store = require('../../db-unified');
    const {
      evaluateSupplierBadges,
      publicBadgeView,
      initializeDefaultBadges,
      BADGE_DEFINITIONS,
    } = require('../../utils/badgeManagement');
    const key = `badge-qa-${randomUUID()}`;
    const id = `${key}-supplier`;
    const owner = `${key}-trade`;
    const strict = { throwOnError: true };
    const insert = (collection, body) =>
      store.insertOne(collection, { ...body, badgeFixture: key }, strict);
    const read = () => store.findOne('suppliers', { id }, strict);
    const visible = async () => (await publicBadgeView(await read(), store)).badges.sort();
    const when = new Date(Date.now() - 2 * 86400000);
    const replyAt = new Date(+when + 3600000);
    try {
      await initializeDefaultBadges();
      await initializeDefaultBadges();
      const builtins = Object.values(BADGE_DEFINITIONS)
        .map(b => b.id)
        .sort();
      const rows = await store.find('badges', { id: { $in: builtins } }, strict);
      assert.deepEqual(rows.map(b => b.id).sort(), builtins);
      await insert('suppliers', {
        id,
        ownerUserId: owner,
        completedEvents: 51,
        badges: ['founder'],
      });
      for (const [n, state] of [
        { approved: true },
        { moderation: { state: 'approved' } },
        { approved: true },
      ].entries()) {
        await insert('reviews', {
          id: `${key}-r${n}`,
          supplierId: id,
          rating: n ? 5 : 4,
          ...state,
        });
      }
      for (let n = 0; n < 6; n++) {
        const conv = `${key}-c${n}`;
        const customer = `${key}-u${n}`;
        await insert('conversations_v4', {
          id: conv,
          _id: conv,
          type: 'enquiry',
          createdAt: when,
          messageCount: n === 5 ? 1 : 2,
          participants: [
            { userId: owner, role: 'supplier', isDeleted: n === 5 },
            { userId: customer, role: 'customer' },
          ],
        });
        await insert('chat_messages_v4', {
          id: `${conv}-ask`,
          conversationId: conv,
          senderId: customer,
          type: 'text',
          createdAt: when,
        });
        if (n < 5)
          await insert('chat_messages_v4', {
            id: `${conv}-reply`,
            conversationId: conv,
            senderId: owner,
            type: 'text',
            createdAt: replyAt,
          });
      }
      assert.deepEqual(await visible(), ['expert', 'founder', 'top-rated']);
      assert.deepEqual((await read()).badges, ['founder']);
      await insert('chat_messages_v4', {
        id: `${key}-c5-reply`,
        conversationId: `${key}-c5`,
        senderId: owner,
        type: 'text',
        createdAt: replyAt,
      });
      assert.deepEqual(await visible(), ['expert', 'fast-responder', 'founder', 'top-rated']);
      assert.deepEqual((await evaluateSupplierBadges(id)).awarded.sort(), [
        'expert',
        'fast-responder',
        'top-rated',
      ]);
      assert.deepEqual(await evaluateSupplierBadges(id), { awarded: [], revoked: [] });
      await store.updateOne(
        'reviews',
        { id: `${key}-r0` },
        { $set: { moderation: { state: 'rejected' } } },
        strict
      );
      await store.updateOne(
        'chat_messages_v4',
        { id: `${key}-c0-reply` },
        { $set: { isDeleted: true } },
        strict
      );
      await store.updateOne('suppliers', { id }, { $set: { completedEvents: 50 } }, strict);
      assert.deepEqual(await visible(), ['experienced', 'founder']);
      const change = await evaluateSupplierBadges(id);
      assert.deepEqual(change.revoked.sort(), ['expert', 'fast-responder', 'top-rated']);
      assert.deepEqual(change.awarded, ['experienced']);
    } finally {
      for (const collection of ['chat_messages_v4', 'conversations_v4', 'reviews', 'suppliers'])
        await store.deleteMany(collection, { badgeFixture: key }, strict);
      await db.close();
    }
  }
);
