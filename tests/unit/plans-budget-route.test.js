'use strict';

const express = require('express');
const request = require('supertest');
const { createHash } = require('node:crypto');
const { stripHtml } = require('../../utils/helpers');
const { parseSource, importDeviceBudget } = require('../../services/deviceBudgetImport');

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'u1' };
    next();
  },
  requireVerifiedUser: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));

const plans = [{ id: 'p1', userId: 'u1', budgetItems: [] }];
jest.mock('../../db-unified', () => ({
  findOne: jest.fn(
    async (_c, q) => plans.find(p => p.id === q.id && p.userId === q.userId) || null
  ),
  updateOne: jest.fn(async (_c, q, u) => {
    Object.assign(
      plans.find(p => p.id === q.id),
      u.$set
    );
    return true;
  }),
}));
jest.mock('../../store', () => ({ uid: () => 'budget_new' }));

const router = require('../../routes/plans');

describe('POST /api/me/plans/:id/budget', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/me/plans', router);
  const plan = plans[0];
  const save = body => request(app).post('/api/me/plans/p1/budget').send(body);

  beforeEach(() => {
    plan.budgetItems = [];
    delete plan.budgetUpdatedAt;
  });

  test('reads older stored budget rows as currency totals without changing stored values', async () => {
    plan.budgetItems = [
      null,
      'old placeholder',
      { item: 'Timber', estimated: '0.10', paid: '3.12' },
      { item: 'Fixings', estimated: 0.2, actual: '2.05', paid: 'unknown' },
    ];
    const res = await request(app).get('/api/me/plans/p1/budget');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      count: 2,
      totalEstimated: 0.3,
      totalActual: 2.05,
      totalPaid: 3.12,
    });
    expect(res.body.budgetItems[0].estimated).toBe('0.10');
    expect(plan.budgetItems).toHaveLength(4);
  });

  test('amounts are clamped to sensible pounds and pence', async () => {
    const res = await save({
      budgetItems: [
        { item: 'Venue', estimated: '5000000000', actual: -5, paid: '12.345' },
        { item: 'Cake', estimated: 'abc', actual: '1e999' },
      ],
    });
    expect(res.status).toBe(200);
    const [venue, cake] = res.body.budgetItems;
    expect(venue.estimated).toBe(1000000000);
    expect(venue.actual).toBe(0);
    expect(venue.paid).toBe(12.35);
    expect(cake.estimated).toBe(0);
    expect(cake.actual).toBe(0);
  });

  test('refuses more items than a budget can hold', async () => {
    const budgetItems = Array.from({ length: 501 }, (_, i) => ({ item: `Item ${i}` }));
    const res = await save({ budgetItems });
    expect(res.status).toBe(400);
  });

  test('a list that was already over the cap can still be edited and shrunk, not grown', async () => {
    plan.budgetItems = Array.from({ length: 520 }, (_, i) => ({ id: `b${i}`, item: `Item ${i}` }));
    const same = await save({ budgetItems: plan.budgetItems });
    expect(same.status).toBe(200);
    const shrunk = await save({ budgetItems: plan.budgetItems.slice(0, 519) });
    expect(shrunk.status).toBe(200);
    expect(plan.budgetItems).toHaveLength(519);
    const grown = await save({
      budgetItems: [...plan.budgetItems, { item: 'one more' }, { item: 'and another' }],
    });
    expect(grown.status).toBe(400);
  });

  test('two saves from the same version cannot both win, even when they overlap', async () => {
    const [first, second] = await Promise.all([
      save({ budgetItems: [{ item: 'From tab one' }], baseVersion: '' }),
      save({ budgetItems: [{ item: 'From tab two' }], baseVersion: '' }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const winner = first.status === 200 ? first : second;
    expect(plan.budgetItems[0].item).toBe(winner.body.budgetItems[0].item);
    const loser = first.status === 409 ? first : second;
    expect(loser.body.budgetItems[0].item).toBe(plan.budgetItems[0].item);
  });

  test('a version that is not a string cannot be used to match other plans', async () => {
    await save({ budgetItems: [{ item: 'Venue' }], baseVersion: '' });
    const res = await save({ budgetItems: [{ item: 'Hacked' }], baseVersion: { $ne: '' } });
    expect(res.status).toBe(409);
    expect(plan.budgetItems[0].item).toBe('Venue');
  });

  test('a save made from the current version succeeds and moves the version on', async () => {
    const first = await save({
      budgetItems: [{ item: 'Venue', estimated: 1000 }],
      baseVersion: '',
    });
    expect(first.status).toBe(200);
    expect(first.body.budgetUpdatedAt).toBeTruthy();
    const second = await save({
      budgetItems: [{ item: 'Venue', estimated: 2000 }],
      baseVersion: first.body.budgetUpdatedAt,
    });
    expect(second.status).toBe(200);
    expect(plan.budgetItems[0].estimated).toBe(2000);
  });

  test('a save made from an old version is refused and nothing is overwritten', async () => {
    const first = await save({
      budgetItems: [{ item: 'Venue', estimated: 1000 }],
      baseVersion: '',
    });
    const stale = await save({ budgetItems: [{ item: 'Other', estimated: 5 }], baseVersion: '' });
    expect(stale.status).toBe(409);
    expect(stale.body.budgetItems[0].item).toBe('Venue');
    expect(stale.body.budgetUpdatedAt).toBe(first.body.budgetUpdatedAt);
    expect(plan.budgetItems[0].item).toBe('Venue');
  });

  test('items that are not objects are refused before anything is saved', async () => {
    for (const bad of [null, 'Venue', 5, [1]]) {
      const res = await save({ budgetItems: [{ item: 'Venue' }, bad] });
      expect(res.status).toBe(400);
    }
    expect(plan.budgetItems).toEqual([]);
  });

  test('an item id must be a short string, otherwise a new one is made', async () => {
    const res = await save({
      budgetItems: [
        { id: 'keep_me', item: 'A' },
        { id: { $ne: '' }, item: 'B' },
        { id: 42, item: 'C' },
        { id: '<b>tagged</b>', item: 'D' },
        { id: 'z'.repeat(500), item: 'E' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.budgetItems.map(i => i.id)).toEqual([
      'keep_me',
      'budget_new',
      'budget_new',
      'tagged',
      'z'.repeat(100),
    ]);
  });

  const comparisonRow = {
    id: '<5',
    item: 'Pipe gap > 5 mm and < 10 mm',
    category: 'Materials <= 4',
    notes: 'Price < £100, length >= 3 metres',
    estimated: 100,
    actual: 0,
    paid: 0,
  };
  const unsafeMarkup = {
    id: 'markup',
    item: '<b>Valve</b>',
    category: '<i>Plumbing</i>',
    notes: '<script>synthetic-marker</script><img src="x" onerror="synthetic-marker">',
    estimated: 1,
    actual: 0,
    paid: 0,
  };
  const expectedRows = [
    { ...comparisonRow, id: '5' },
    { ...unsafeMarkup, item: 'Valve', category: 'Plumbing', notes: 'synthetic-marker' },
  ];

  test('regular budget saves preserve numeric comparisons without preserving HTML tags or changing ID policy', async () => {
    const response = await save({ budgetItems: [comparisonRow, unsafeMarkup] });
    expect(response.status).toBe(200);
    expect(response.body.budgetItems).toMatchObject(expectedRows);
    expect(plan.budgetItems).toMatchObject(expectedRows);
  });

  test('device imports use the same safe plain-text comparison rules as a normal save', () => {
    const source = parseSource({
      requestId: '11111111-1111-4111-8111-111111111111',
      kind: 'current',
      total: 1000,
      items: [comparisonRow, unsafeMarkup],
    });
    expect(source.items).toEqual(expectedRows);
  });

  test('an old device receipt remains immutable and fails closed instead of importing a changed comparison again', async () => {
    const source = parseSource({
      requestId: '11111111-1111-4111-8111-111111111111',
      kind: 'current',
      total: 1000,
      items: [comparisonRow],
    });
    const oldSource = {
      ...source,
      items: source.items.map(row => ({
        ...row,
        item: stripHtml(row.item),
        category: stripHtml(row.category),
        notes: stripHtml(row.notes),
      })),
    };
    const receipt = {
      requestId: source.requestId,
      receipt: createHash('sha256').update(JSON.stringify(oldSource)).digest('hex'),
    };
    const stored = {
      id: 'p1',
      userId: 'u1',
      name: 'Inspection',
      budgetItems: oldSource.items,
      deviceBudgetReceipts: [receipt],
    };
    const db = {
      initializeDatabase: jest.fn(async () => 'local'),
      find: jest.fn(async () => [stored]),
      updateOne: jest.fn(),
    };
    const snapshot = JSON.stringify(stored);
    const result = await importDeviceBudget(db, 'u1', 'p1', source);
    expect(result.status).toBe(409);
    expect(db.updateOne).not.toHaveBeenCalled();
    expect(JSON.stringify(stored)).toBe(snapshot);
  });

  test('a failed database write is a 500, not a misleading version conflict', async () => {
    const db = require('../../db-unified');
    db.updateOne.mockResolvedValueOnce(false);
    const versioned = await save({ budgetItems: [{ item: 'Venue' }], baseVersion: '' });
    expect(versioned.status).toBe(500);
    db.updateOne.mockResolvedValueOnce(false);
    const unversioned = await save({ budgetItems: [{ item: 'Venue' }] });
    expect(unversioned.status).toBe(500);
    expect(plan.budgetItems).toEqual([]);
  });

  test('clients that send no version still save', async () => {
    await save({ budgetItems: [{ item: 'Venue' }] });
    const res = await save({ budgetItems: [{ item: 'Venue' }, { item: 'Cake' }] });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
  });
});
