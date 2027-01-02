'use strict';

jest.mock('../../services/queue', () => ({
  enqueueNotificationJob: jest.fn(),
}));

const { ObjectId } = require('mongodb');
const { Query } = require('mingo');
const { createRequire } = require('node:module');
createRequire(__filename)('mingo/init/system');
const Messenger = require('../../services/messenger-v4.service');

const objectId = number => new ObjectId(number.toString(16).padStart(24, '0'));
const selected = objectId(100);
const unrelated = objectId(200);
const before = new Date('2026-12-31T12:00:00.000Z');
const tied = new Date('2026-12-31T12:00:00.001Z');
const after = new Date('2026-12-31T12:00:00.002Z');
const message = (number, createdAt, overrides = {}) =>
  Object.freeze({
    _id: objectId(number),
    conversationId: selected,
    createdAt,
    isDeleted: false,
    content: `Synthetic fixture ${number}`,
    ...overrides,
  });

// Shuffled read-only fixture, including more equal timestamps than one page.
const rows = Object.freeze([
  message(4, tied),
  message(6, after),
  message(1, before),
  message(2, tied),
  message(5, tied),
  message(3, tied),
  message(7, tied, { isDeleted: true }),
  message(8, tied, { conversationId: unrelated }),
]);

// Mirror the existing document adapter's BSON-to-query representation. The
// fixtures are preloaded in memory; there is no database or messaging write.
function plain(value) {
  if (value instanceof ObjectId) {
    return value.toHexString();
  }
  if (value instanceof Date || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, plain(field)]));
}

function readOnlyCollection(documents) {
  const find = jest.fn(filter => {
    const query = new Query(plain(filter), { scriptEnabled: false });
    const matching = documents.filter(doc => query.test(plain(doc)));
    let limit = matching.length;
    const cursor = {
      sort: jest.fn(spec => {
        matching.sort((a, b) => {
          for (const [key, direction] of Object.entries(spec)) {
            const x = plain(a[key]);
            const y = plain(b[key]);
            if (x < y) {
              return -direction;
            }
            if (x > y) {
              return direction;
            }
          }
          return 0;
        });
        return cursor;
      }),
      limit: jest.fn(value => {
        limit = value;
        return cursor;
      }),
      toArray: jest.fn(async () => matching.slice(0, limit)),
    };
    return cursor;
  });
  return {
    find,
    findOne: jest.fn(async filter => {
      const query = new Query(plain(filter), { scriptEnabled: false });
      return documents.find(doc => query.test(plain(doc))) || null;
    }),
  };
}

function fixture() {
  const conversation = Object.freeze({
    _id: selected,
    participants: Object.freeze([
      Object.freeze({ userId: 'synthetic-participant', unreadCount: 9 }),
    ]),
  });
  const conversations = readOnlyCollection([conversation, { _id: unrelated }]);
  const messages = readOnlyCollection(rows);
  const service = new Messenger(
    {
      collection: name => {
        if (name === 'conversations_v4') {
          return conversations;
        }
        if (name === 'chat_messages_v4') {
          return messages;
        }
        return Object.freeze({});
      },
    },
    { info() {}, warn() {}, error() {} }
  );
  return { service, messages, conversations, conversation };
}

const numbers = result => result.messages.map(row => Number.parseInt(row._id.toHexString(), 16));

describe('staff selected conversation history paging', () => {
  test.each([1, 2, 3])('all equal-timestamp rows appear once at page size %i', async limit => {
    const { service, conversation, messages } = fixture();
    let cursor;
    let stitched = [];
    const pages = Math.ceil(6 / limit);
    for (let page = 0; page < pages; page += 1) {
      const result = await service.getMessagesAsAdmin(selected.toString(), { limit, cursor });
      expect(result.messages.length).toBeGreaterThan(0);
      stitched = [...numbers(result), ...stitched];
      expect(result.hasMore).toBe(page < pages - 1);
      if (result.hasMore) {
        expect(result.nextCursor).toBe(result.messages[0]._id.toString());
        expect(result.nextCursor).not.toBe(cursor);
      } else {
        expect(result.nextCursor).toBeNull();
      }
      cursor = result.nextCursor;
    }
    expect(stitched).toEqual([1, 2, 3, 4, 5, 6]);
    expect(conversation.participants[0].unreadCount).toBe(9);
    expect(
      messages.find.mock.calls.every(
        ([filter]) =>
          String(filter.conversationId) === selected.toString() && filter.isDeleted === false
      )
    ).toBe(true);
  });

  test('the same selected cursor yields a deterministic next page', async () => {
    const { service } = fixture();
    const options = { limit: 2, cursor: objectId(5).toString() };
    const first = await service.getMessagesAsAdmin(selected.toString(), options);
    const second = await service.getMessagesAsAdmin(selected.toString(), options);
    expect(numbers(first)).toEqual([3, 4]);
    expect(second).toEqual(first);
    expect(first.nextCursor).toBe(objectId(3).toString());
  });

  test('a now-deleted previously issued cursor retains its position but deleted rows stay absent', async () => {
    const { service } = fixture();
    const result = await service.getMessagesAsAdmin(selected.toString(), {
      limit: 2,
      cursor: objectId(7).toString(),
    });
    expect(numbers(result)).toEqual([4, 5]);
    expect(result.nextCursor).toBe(objectId(4).toString());
  });

  test('empty selected history has no cursor', async () => {
    const { service } = fixture();
    // No visible record is older than the earliest stored message.
    const result = await service.getMessagesAsAdmin(selected.toString(), {
      limit: 2,
      cursor: objectId(1).toString(),
    });
    expect(result).toEqual({ messages: [], hasMore: false, nextCursor: null });
  });
});
