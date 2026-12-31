'use strict';

// Same query/aggregation implementation used by the PostgreSQL document adapter.
// No network, database connection, credentials or real user records.
require('node:module').createRequire(__filename)('mingo/init/system');
const { Query, Aggregator } = require('node:module').createRequire(__filename)('mingo');
jest.mock('../../db-unified', () => ({}));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
const db = require('../../db-unified');
const {
  BADGE_DEFINITIONS,
  publicBadgeView,
  calculateSupplierStats,
  evaluateSupplierBadges,
  evaluateAllSupplierBadges,
} = require('../../utils/badgeManagement');
const H = 3600000;
const now = Date.parse('2026-12-30T12:00:00Z');
let rows;
const copy = value => structuredClone(value);
let nextId;
const supplier = () => rows.suppliers[0];
const ids = async () => (await publicBadgeView(copy(supplier()), db)).badges;
function addConversation(
  delay,
  { age = 3 * 24, omit, type = 'enquiry', owner = 'trade', hidden = false } = {}
) {
  const n = ++nextId;
  const c = `c${n}`;
  const customer = `customer${n}`;
  const from = new Date(now - age * H);
  rows.conversations_v4.push({
    _id: c,
    type,
    createdAt: from,
    messageCount: 2,
    participants: [
      { userId: owner, role: 'supplier', isDeleted: hidden },
      { userId: customer, role: 'customer' },
    ],
  });
  rows.chat_messages_v4.push({
    conversationId: c,
    senderId: customer,
    type: 'text',
    createdAt: from,
  });
  if (delay !== null) {
    rows.chat_messages_v4.push({
      conversationId: c,
      senderId: owner,
      type: 'text',
      createdAt: new Date(+from + delay * H),
      ...omit,
    });
  }
  return c;
}
function rating(rating, eligibility, supplierId = 's') {
  rows.reviews.push({ id: `rev${++nextId}`, supplierId, rating, ...eligibility });
}
function fresh() {
  nextId = 0;
  rows = {
    suppliers: [
      { id: 's', ownerUserId: 'trade', completedEvents: 0, badges: ['founder', 'custom-manual'] },
    ],
    badges: [
      {
        id: 'custom-manual',
        type: 'custom',
        name: 'Showcase award',
        active: true,
        autoAssign: false,
      },
    ],
    reviews: [],
    conversations_v4: [],
    chat_messages_v4: [],
  };
  Object.assign(db, {
    getDatabaseType: () => 'mongodb',
    read: jest.fn(async name => copy(rows[name] || [])),
    findOne: jest.fn(async (name, filter) => {
      const query = new Query(filter);
      return copy((rows[name] || []).find(row => query.test(row)) || null);
    }),
    findWithOptions: jest.fn(async (name, filter, opts) =>
      copy(
        new Query(filter)
          .find(rows[name] || [])
          .sort(opts.sort)
          .limit(opts.limit)
          .all()
      )
    ),
    aggregate: jest.fn(async (name, pipeline) =>
      copy(new Aggregator(pipeline).run(rows[name] || []))
    ),
    updateOne: jest.fn(async (name, filter, update) => {
      const query = new Query(filter);
      const row = rows[name].find(value => query.test(value));
      if (!row) {
        return false;
      }
      Object.assign(row, copy(update.$set));
      return true;
    }),
  });
}
beforeEach(() => {
  fresh();
  jest.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => jest.restoreAllMocks());

test('only the highest recorded experience rank appears, including downgrade and loss', async () => {
  for (const [jobs, rank] of [
    [9, null],
    [10, 'established'],
    [24, 'established'],
    [25, 'experienced'],
    [50, 'experienced'],
    [51, 'expert'],
    [25, 'experienced'],
    [10, 'established'],
    [0, null],
  ]) {
    supplier().completedEvents = jobs;
    const expected = ['founder', 'custom-manual', ...(rank ? [rank] : [])];
    expect(await ids()).toEqual(expected);
    await evaluateSupplierBadges('s');
    expect(supplier().badges).toEqual(expected);
  }
  const writes = db.updateOne.mock.calls.length;
  expect(await evaluateSupplierBadges('s')).toEqual({ awarded: [], revoked: [] });
  expect(db.updateOne).toHaveBeenCalledTimes(writes);
});

test('moderated and legacy published whole stars count together, not imported averages, drafts or another listing', async () => {
  supplier().avgRating = 5;
  rating(5, { approved: true });
  rating('5', { moderation: { state: 'approved' } });
  rating(5, { approved: true, moderation: { state: 'pending' } });
  rating(5, { approved: true }, 'elsewhere');
  rating(6, { approved: true });
  rating(null, { approved: true });
  expect(await ids()).not.toContain('top-rated');
  rating(4, { approved: true });
  rating(4, { moderation: { state: 'approved' } });
  expect(await calculateSupplierStats('s')).toMatchObject({ reviews: 4, avgRating: 4.5 });
  expect(await ids()).toContain('top-rated');
  rows.reviews[0].moderation = { state: 'rejected' }; // Legacy approved bit must not revive a rejection.
  expect(await ids()).not.toContain('top-rated');
  expect(db.updateOne).not.toHaveBeenCalled(); // Public reads never persist a side effect.
});

test('no replies means unknown, not instant, and legacy/stale stats cannot manufacture Fast Responder', async () => {
  supplier().avgResponseTime = 0;
  for (let i = 0; i < 5; i++) {
    addConversation(null);
  }
  expect(await calculateSupplierStats('s')).toMatchObject({
    messages: 0,
    avgResponseTime: null,
    overdue: 5,
  });
  expect(await ids()).not.toContain('fast-responder');
  expect(db.findWithOptions.mock.calls.every(([name]) => name === 'conversations_v4')).toBe(true);
});

test('requires five real replies, strict 24h mean and no overdue unanswered enquiry, even if hidden', async () => {
  for (let i = 0; i < 4; i++) {
    addConversation(24);
  }
  expect(await ids()).not.toContain('fast-responder');
  const fifth = addConversation(24);
  expect(await ids()).not.toContain('fast-responder');
  const reply = rows.chat_messages_v4.find(
    m => m.conversationId === fifth && m.senderId === 'trade'
  );
  reply.createdAt = new Date(+reply.createdAt - 1);
  expect(await ids()).toContain('fast-responder');
  addConversation(null, { age: 24 - 1 / H, hidden: true });
  expect(await ids()).toContain('fast-responder');
  jest.spyOn(Date, 'now').mockReturnValue(now + 1);
  expect(await ids()).not.toContain('fast-responder');
});

test('outreach, internal/system events, deleted replies, support and out-of-window enquiries cannot qualify', async () => {
  for (let i = 0; i < 4; i++) {
    addConversation(1);
  }
  addConversation(-1);
  addConversation(1, { type: 'support' });
  addConversation(1, { owner: 'other' });
  addConversation(1, { age: 90 * 24 + 1 });
  addConversation(1, { omit: { type: 'system' }, age: 2 });
  addConversation(1, { omit: { isDeleted: true }, age: 2 });
  expect(await calculateSupplierStats('s')).toMatchObject({ messages: 4, overdue: 0 });
  expect(await ids()).not.toContain('fast-responder');
  addConversation(1, { age: 90 * 24 });
  expect(await ids()).toContain('fast-responder');
});

test('cannot assert no overdue replies if the bounded sample was exceeded', async () => {
  for (let i = 0; i < 1001; i++) {
    addConversation(1);
  }
  expect(await ids()).not.toContain('fast-responder');
  expect(db.aggregate.mock.calls.some(([name]) => name === 'chat_messages_v4')).toBe(false);
});

test('truncation cannot retract a stored response award or publish one from a partial sample', async () => {
  supplier().badges.push('fast-responder');
  for (let i = 0; i < 1001; i++) {addConversation(1);}
  expect(await ids()).not.toContain('fast-responder');
  expect(await evaluateSupplierBadges('s')).toEqual({ awarded: [], revoked: [] });
  expect(supplier().badges).toContain('fast-responder');
  // Once the source is complete again a real failed threshold does revoke it.
  rows.conversations_v4 = [];
  expect((await evaluateSupplierBadges('s')).revoked).toEqual(['fast-responder']);
});

test('a customised description, icon or criterion is not evidence of an original duplicate', async () => {
  const old = {
    ...BADGE_DEFINITIONS.EXPERT,
    description: 'Awarded for experience recorded on the platform',
    icon: '🎓',
  };
  for (const [i, change] of [
    { description: 'Staff curated' },
    { icon: '⭐' },
    { autoAssignCriteria: { completedEvents: { gte: 51 } } },
  ].entries()) {
    const id = `bdg_0123456789abcdef0000000${i}`;
    rows.badges.push({ ...old, ...change, id });
    supplier().badges.push(id);
  }
  supplier().completedEvents = 51;
  await evaluateSupplierBadges('s');
  expect(supplier().badges.filter(id => id.startsWith('bdg_'))).toHaveLength(3);
});

test('canonicalises exact historical seed duplicates only, preserves trust, paid, custom and historical facts', async () => {
  rows.badges.push(
    {
      ...BADGE_DEFINITIONS.EXPERT,
      description: 'Awarded for experience recorded on the platform',
      icon: '🎓',
      id: 'bdg_0123456789abcdef00000001',
    },
    {
      ...BADGE_DEFINITIONS.EXPERT,
      id: 'bdg_curated',
      name: 'Customer project award',
      displayOrder: 100,
      autoAssign: false,
    }
  );
  supplier().badges = [
    'bdg_0123456789abcdef00000001',
    'expert',
    'bdg_curated',
    'pro',
    'founding',
    'dbs-checked',
    'featured',
  ];
  supplier().completedEvents = 51;
  await evaluateSupplierBadges('s');
  expect(supplier().badges).toEqual([
    'expert',
    'bdg_curated',
    'pro',
    'founding',
    'dbs-checked',
    'featured',
  ]);
  supplier().completedEvents = 10;
  await evaluateSupplierBadges('s');
  expect(supplier().badges).toEqual([
    'bdg_curated',
    'pro',
    'founding',
    'dbs-checked',
    'featured',
    'established',
  ]);
});

test('concurrent manual change survives the reconcile; a store outage neither publishes a stale rank nor deletes one', async () => {
  supplier().completedEvents = 51;
  db.updateOne.mockImplementationOnce(async () => {
    supplier().badges.push('staff-honour');
    return false;
  });
  await evaluateSupplierBadges('s');
  expect(supplier().badges).toEqual(['founder', 'custom-manual', 'staff-honour', 'expert']);
  supplier().badges.push('top-rated');
  const stored = copy(supplier().badges);
  db.aggregate.mockRejectedValue(new Error('synthetic fixture unavailable'));
  const result = await publicBadgeView(copy(supplier()), db);
  expect(result.badges).not.toContain('top-rated');
  expect(result.badges).toContain('expert');
  expect(result.badges).toContain('founder');
  await expect(evaluateSupplierBadges('s')).rejects.toThrow('unavailable');
  expect(supplier().badges).toEqual(stored);
});

test('catalogue changes may tighten or disable earned rules but cannot weaken the public evidence', async () => {
  rows.badges.push(
    { ...BADGE_DEFINITIONS.EXPERT, autoAssignCriteria: { completedEvents: { gt: 0 } } },
    { ...BADGE_DEFINITIONS.FAST_RESPONDER, autoAssignCriteria: { minMessages: 0 } }
  );
  supplier().completedEvents = 1;
  expect(await ids()).toEqual(['founder', 'custom-manual']);
  supplier().completedEvents = 55;
  await evaluateSupplierBadges('s');
  expect(supplier().badges).toContain('expert');
  rows.badges[1].autoAssign = false;
  await evaluateSupplierBadges('s');
  expect(supplier().badges).not.toContain('expert');
  expect(supplier().badges).toContain('experienced');
});

test('a job-count correction between observation and write cannot persist an obsolete rank', async () => {
  supplier().completedEvents = 51;
  const original = db.updateOne.getMockImplementation();
  db.updateOne.mockImplementationOnce(async (...args) => {
    supplier().completedEvents = 25;
    return original(...args);
  });
  await evaluateSupplierBadges('s');
  expect(supplier().badges).toEqual(['founder', 'custom-manual', 'experienced']);
});

test('historical seeded document credentials remain on the designated staff evidence path', async () => {
  const { isDocumentaryBadge } = require('../../utils/badgeManagement');
  rows.badges.push({ ...BADGE_DEFINITIONS.DBS_CHECKED, id: 'bdg_0123456789abcdef00000002' });
  expect(await isDocumentaryBadge('bdg_0123456789abcdef00000002')).toBe(true);
  expect(await isDocumentaryBadge('custom-manual')).toBe(false);
});

test('configured batch reconciliation populates existing accounts, is idempotent, and keeps credential assignment separate', async () => {
  rows.badges.push({
    ...BADGE_DEFINITIONS.DBS_CHECKED,
    autoAssign: true,
    autoAssignCriteria: { minReviews: 0 },
  });
  supplier().completedEvents = 25;
  expect(await evaluateAllSupplierBadges()).toMatchObject({
    total: 1,
    evaluated: 1,
    awarded: 1,
    errors: 0,
  });
  expect(supplier().badges).not.toContain('dbs-checked');
  expect(await evaluateAllSupplierBadges()).toMatchObject({ awarded: 0, revoked: 0, errors: 0 });
});

test('daily reconciliation visits more than one bounded page once without loading full supplier records', async () => {
  for (let index = 0; index < 103; index++)
    {rows.suppliers.push({ id: `t-${String(index).padStart(3, '0')}`, badges: [] });}
  expect(await evaluateAllSupplierBadges()).toEqual({
    total: 104,
    evaluated: 104,
    awarded: 0,
    revoked: 0,
    errors: 0,
  });
  const pages = db.aggregate.mock.calls.filter(([name]) => name === 'suppliers');
  expect(pages.map(([, pipeline]) => pipeline.find(stage => stage.$limit).$limit)).toEqual([
    1, 100, 100,
  ]);
  expect(pages.every(([, pipeline]) => pipeline.some(stage => stage.$project?.id === 1))).toBe(
    true
  );
  expect(db.read.mock.calls.some(([name]) => name === 'suppliers')).toBe(false);
});

test.each([
  ['1', 1],
  ['97', 97],
  ['596', 596],
  ['597', 24],
  ['-1', 24],
  ['2.5', 24],
  ['1oops', 24],
  ['', 24],
])('safe reconciliation cadence for %s', (value, expected) => {
  expect(require('../../utils/badgeSchedule').badgeIntervalHours(value)).toBe(expected);
});
