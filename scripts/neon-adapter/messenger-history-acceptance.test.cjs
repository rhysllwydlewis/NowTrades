'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ObjectId } = require('mongodb');

let connection;
let db;
let service;
let previousFlag;
const ids = [];
const sentTo = [];
const run = randomUUID();
const account = suffix => `msg-fixture-${run}-${suffix}`;
const logger = { info() {}, warn() {}, error() {}, debug() {} };

before(async () => {
  assert.equal(process.env.CI, 'true');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.E2E_MODE, 'full');
  assert.equal(process.env.NOWTRADES_LOCAL_ACCEPTANCE, 'true');
  assert.equal(process.env.EMAIL_ENABLED, 'false');
  assert.ok(!process.env.REDIS_URL && !process.env.REDIS_URI, 'Use only the inert local queue');
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/nowtrades_e2e');
  assert.equal(url.search, '');
  previousFlag = process.env.MONGO_REPLICA_SET;
  delete process.env.MONGO_REPLICA_SET;
  connection = require('../../db');
  db = await connection.connect();
  require('../../services/queue').setQueueContext({
    db,
    logger,
    postmark: {
      sendMail: async message => {
        sentTo.push(message.to);
        // A synthetic acceptance receipt, never a real provider delivery.
        return { provider: 'postmark', PostmarkMessageID: randomUUID() };
      },
    },
  });
  const Messenger = require('../../services/messenger-v4-lifecycle-patch');
  service = new Messenger(db, logger);
});

after(async () => {
  if (previousFlag === undefined) delete process.env.MONGO_REPLICA_SET;
  else process.env.MONGO_REPLICA_SET = previousFlag;
  if (db && ids.length) {
    await db.collection('chat_messages_v4').deleteMany({ conversationId: { $in: ids } });
    await db.collection('conversations_v4').deleteMany({ _id: { $in: ids } });
    await db.collection('conversation_counters').deleteMany({ _id: { $in: ids } });
    await db.collection('notifications').deleteMany({ userId: account('racing-recipient') });
    await db.collection('users').deleteOne({ id: account('racing-recipient') });
  }
  await connection?.close();
});

async function conversation(a, b, changes = {}) {
  const _id = new ObjectId();
  ids.push(_id);
  const participant = (userId, role) => ({
    userId,
    role,
    displayName: role,
    unreadCount: 0,
    isMuted: true,
    isArchived: false,
    isDeleted: false,
  });
  await db.collection('conversations_v4').insertOne({
    _id,
    type: 'direct',
    status: 'active',
    createdAt: new Date(),
    updatedAt: new Date(),
    messageCount: 0,
    lastMessage: null,
    participants: [{ ...participant(a, 'customer'), ...changes }, participant(b, 'supplier')],
  });
  return _id;
}

test('message body search matches a literal phrase only within visible current and archived histories', async () => {
  const reader = account('reader');
  const trade = account('trade');
  const current = await conversation(reader, trade);
  const archived = await conversation(reader, account('trade-2'), { isArchived: true });
  const hidden = await conversation(reader, account('trade-3'), { isDeleted: true });
  const unrelated = await conversation(account('other'), trade);
  async function seed(conversationId, content, order, isDeleted = false) {
    const result = await db.collection('chat_messages_v4').insertOne({
      _id: new ObjectId(),
      senderId: trade,
      conversationId,
      content,
      isDeleted,
      createdAt: new Date(1730000000000 + order),
      seq: order,
    });
    return result.insertedId.toString();
  }
  const first = await seed(current, 'Quote for Part [A].', 1);
  const second = await seed(archived, 'Spare PART [a]. arrived', 2);
  await seed(current, 'Quote for Part AA.', 3);
  await seed(current, 'Part [a]. (deleted)', 4, true);
  await seed(hidden, 'Part [a].', 5);
  await seed(unrelated, 'Part [a].', 6);
  const matches = await service.searchMessages(reader, 'part [A].');
  assert.deepEqual(
    matches.map(m => m._id.toString()),
    [second, first]
  );
  assert.deepEqual(Object.keys(matches[0].conversation.participants[0]).sort(), [
    'avatar',
    'displayName',
    'role',
    'userId',
  ]);
  assert.deepEqual(
    (await service.searchMessages(reader, 'part [A].', 1)).map(m => m._id.toString()),
    [second]
  );
  assert.deepEqual(
    (await service.searchMessages(reader, 'part [A].', 20, current)).map(m => m._id.toString()),
    [first]
  );
  assert.deepEqual(await service.searchMessages(reader, 'part [A].', 20, hidden), []);
  assert.deepEqual(await service.searchMessages(reader, 'part [A].', 20, unrelated), []);
});

test('sending without a legacy Mongo flag rolls back the message, sequence, preview and unread as one unit; retry commits once', async () => {
  const a = account('sender');
  const b = account('recipient');
  const id = await conversation(a, b);
  const message = {
    senderId: a,
    senderName: 'Synthetic Customer',
    content: '',
    type: 'file',
    clientMessageId: randomUUID(),
    attachments: [
      {
        url: '/uploads/synthetic-example.txt',
        originalName: 'example.txt',
        mimeType: 'text/plain',
      },
    ],
  };
  await assert.rejects(
    service.sendMessage(id, { ...message, __simulateFailureAfterInsert: true }),
    /Simulated failure/
  );
  const history = db.collection('chat_messages_v4');
  const conv = () => db.collection('conversations_v4').findOne({ _id: id });
  assert.equal(await history.countDocuments({ conversationId: id }), 0);
  assert.equal(await db.collection('conversation_counters').findOne({ _id: id }), null);
  assert.equal((await conv()).messageCount, 0);
  assert.equal((await conv()).lastMessage, null);
  const sent = await service.sendMessage(id, message);
  assert.equal(sent.seq, 1);
  assert.equal((await history.findOne({ _id: sent._id })).attachments.length, 1);
  assert.equal((await conv()).lastMessage.type, 'file');
  assert.equal((await conv()).participants.find(p => p.userId === b).unreadCount, 1);
  let replays = 0;
  const replay = await service.sendMessage(id, message, { onReplay: () => replays++ });
  assert.equal(replay._id.toString(), sent._id.toString());
  assert.equal(replays, 1);
  assert.equal(await history.countDocuments({ conversationId: id }), 1);
  assert.equal((await conv()).messageCount, 1);
  assert.equal((await conv()).participants.find(p => p.userId === b).unreadCount, 1);
  await service.markAsRead(id, b, { upToSeq: sent.seq });
  assert.equal((await conv()).participants.find(p => p.userId === b).unreadCount, 0);
  assert.deepEqual(
    (await history.findOne({ _id: sent._id })).readBy.map(r => r.userId),
    [a, b]
  );
});

test('an immediate retry of the same logical text send recovers after rollback, without admitting independent duplicates', async () => {
  const a = account('retry-customer');
  const b = account('retry-trade');
  const id = await conversation(a, b);
  const message = {
    senderId: a,
    senderName: 'Synthetic Customer',
    content: 'Could we book Thursday?',
    clientMessageId: randomUUID(),
  };
  await assert.rejects(
    service.sendMessage(id, { ...message, __simulateFailureAfterInsert: true }),
    /Simulated failure/
  );
  const sent = await service.sendMessage(id, message);
  assert.equal(sent.seq, 1);
  await assert.rejects(
    service.sendMessage(id, { ...message, clientMessageId: randomUUID() }),
    /Duplicate message/
  );
  const otherId = await conversation(a, account('other-trade'));
  await assert.rejects(service.sendMessage(otherId, message), /Duplicate message/);
  assert.equal(await db.collection('chat_messages_v4').countDocuments({ conversationId: id }), 1);
  assert.equal(
    await db.collection('chat_messages_v4').countDocuments({ conversationId: otherId }),
    0
  );
});

test('retracting an unread message restores the recipient count and previous preview without losing other unread messages', async () => {
  const a = account('retract-customer');
  const b = account('retract-trade');
  const id = await conversation(a, b);
  const send = content =>
    service.sendMessage(id, { senderId: a, senderName: 'Synthetic Customer', content });
  const state = () => db.collection('conversations_v4').findOne({ _id: id });
  const unread = async () => (await state()).participants.find(p => p.userId === b).unreadCount;
  const earlier = await send('First appointment.');
  const later = await send('Another possible time.');
  assert.equal(await unread(), 2);
  await service.deleteMessage(later._id, a);
  assert.equal(await unread(), 1);
  assert.equal((await state()).lastMessage.content, earlier.content);
  await service.markAsRead(id, b);
  await service.deleteMessage(earlier._id, a);
  assert.equal(await unread(), 0);
  assert.equal((await state()).lastMessage, null);
});

test('concurrent copies of one send yield one sequence, one preview, one recipient unread and one persisted fanout', async () => {
  const senderId = account('racing-sender');
  const recipient = account('racing-recipient');
  const id = await conversation(senderId, recipient);
  const email = recipient + '@example.invalid';
  await db.collection('users').insertOne({ id: recipient, email });
  await db
    .collection('conversations_v4')
    .updateOne({ _id: id }, { $set: { 'participants.1.isMuted': false } });
  const message = {
    senderId,
    senderName: 'Synthetic Customer',
    content: 'Can you send a drawing?',
    clientMessageId: randomUUID(),
  };
  let replayed = 0;
  const send = () =>
    service.sendMessage(id, message, {
      onReplay() {
        replayed++;
      },
    });
  const [first, second] = await Promise.all([send(), send()]);
  assert.equal(replayed, 1);
  assert.equal(first._id.toString(), second._id.toString());
  assert.equal((await db.collection('conversation_counters').findOne({ _id: id })).seq, 1);
  assert.equal(await service.getUnreadCount(recipient), 1);
  const doc = await db.collection('conversations_v4').findOne({ _id: id });
  assert.equal(doc.messageCount, 1);
  assert.equal(doc.lastMessage.content, message.content);
  const success = () =>
    db.collection('chat_messages_v4').findOne({
      _id: first._id,
      'notificationFanout.status': 'processed',
    });
  let processed = await success();
  for (let i = 0; i < 20 && !processed; i++) {
    await new Promise(resolve => setTimeout(resolve, 30));
    processed = await success();
  }
  assert.ok(processed);
  assert.deepEqual(processed.notificationFanout.recipientIds, [recipient]);
  assert.equal(await db.collection('notifications').countDocuments({ userId: recipient }), 1);
  assert.deepEqual(sentTo, [email]);
});

test('retracting does not erase a separate unread message when counts have drifted, or alter a hidden participant', async () => {
  const senderId = account('drift-author');
  const recipient = account('drift-reader');
  const hidden = account('hidden-member');
  const id = await conversation(senderId, recipient);
  const conversations = db.collection('conversations_v4');
  await conversations.updateOne(
    { _id: id },
    { $push: { participants: { userId: hidden, isDeleted: true, isMuted: true, unreadCount: 0 } } }
  );
  const send = content =>
    service.sendMessage(id, { senderId, senderName: 'Synthetic Customer', content });
  const older = await send('Please check the kitchen tap.');
  const newer = await send('The photo can wait.');
  const state = () => conversations.findOne({ _id: id });
  assert.equal((await state()).participants[2].unreadCount, 0);
  // Two visible unread messages, but an old cached count of only one.
  // A historical hidden-member count also exists and is not part of an active inbox.
  await conversations.updateOne(
    { _id: id },
    { $set: { 'participants.1.unreadCount': 1, 'participants.2.unreadCount': 3 } }
  );
  await service.deleteMessage(newer._id, senderId);
  const result = await state();
  assert.equal(result.participants[1].unreadCount, 1);
  assert.equal(result.participants[2].unreadCount, 3);
  assert.equal(result.lastMessage.content, older.content);
});

test('a recipient who mutes or archives while send validation runs is reconciled from the write snapshot', async () => {
  const author = account('snapshot-author');
  const recipient = account('snapshot-reader');
  const threadId = await conversation(author, recipient);
  const threads = db.collection('conversations_v4');
  await threads.updateOne({ _id: threadId }, { $set: { 'participants.1.isMuted': false } });
  const metadata = await threads.findOne({ _id: threadId });
  const run = service._runRetryableTransaction;
  let changed = false;
  service._runRetryableTransaction = async function (op, collections, ...rest) {
    if (!changed && collections.includes('conversation_counters')) {
      changed = true;
      // A recipient mutes and archives this thread immediately before the send commits.
      // Order the members differently to exercise the recipient-to-counter mapping.
      const [sender, reader] = metadata.participants;
      await threads.updateOne(
        { _id: threadId },
        { $set: { participants: [{ ...reader, isMuted: true, isArchived: true }, sender] } }
      );
    }
    return run.call(this, op, collections, ...rest);
  };
  try {
    const sent = await service.sendMessage(threadId, {
      senderId: author,
      content: 'Could you confirm the appointment?',
      senderName: 'Synthetic',
    });
    const updated = await threads.findOne({ _id: threadId });
    const saved = await db.collection('chat_messages_v4').findOne({ _id: sent._id });
    assert.deepEqual(saved.notificationFanout.recipientIds, []);
    assert.equal(saved.notificationFanout.status, 'not_required');
    assert.equal(updated.participants.find(p => p.userId === author).unreadCount, 0);
    assert.equal(updated.participants.find(p => p.userId === recipient).unreadCount, 1);
    assert.deepEqual(sent._autoUnarchivedUserIds, [recipient]);
    assert.equal(updated.participants.find(p => p.userId === recipient).isArchived, false);
  } finally {
    service._runRetryableTransaction = run;
  }
});
