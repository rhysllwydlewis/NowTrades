'use strict';

/**
 * PATCH /api/me/plans/:id — the event date lives in `eventDate` and, on every plan made here, also
 * in the older `date`. Readers take `eventDate || date`, so a change that touched only one of them
 * brought the old date back (a cleared date could never be cleared).
 */

const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'u1' };
    next();
  },
  requireVerifiedUser: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));

const plans = [];
const mockUpdateOne = jest.fn(async (_collection, filter, update) => {
  const plan = plans.find(p => p.id === filter.id && p.userId === filter.userId);
  if (!plan) {
    return false;
  }
  Object.assign(plan, update.$set);
  return true;
});
jest.mock('../../db-unified', () => ({
  initializeDatabase: jest.fn(async () => 'mongodb'),
  insertIfAbsent: jest.fn(async () => ({ document: { _id: 'admission' } })),
  withTransaction: jest.fn(async work => work()),
  find: jest.fn(async (_c, query) => plans.filter(p => p.userId === query.userId)),
  findOne: jest.fn(
    async (_c, query) => plans.find(p => p.id === query.id && p.userId === query.userId) || null
  ),
  deleteOne: jest.fn(),
  insertOne: jest.fn(async (_collection, plan) => plans.push(plan)),
  updateOne: (...args) => mockUpdateOne(...args),
}));
jest.mock('../../store', () => ({ uid: () => 'plan_new' }));

const router = require('../../routes/plans');

describe('PATCH /api/me/plans/:id event date', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/me/plans', router);
  const patch = body => request(app).patch('/api/me/plans/p1').send(body);

  beforeEach(() => {
    plans.length = 0;
    plans.push({
      id: 'p1',
      userId: 'u1',
      name: 'Our wedding',
      eventDate: '2027-06-19',
      date: '2027-06-19',
    });
    mockUpdateOne.mockClear();
  });

  test('a failed edit cannot return success', async () => {
    mockUpdateOne.mockResolvedValueOnce(false);
    const res = await patch({ location: 'Bristol' });
    expect(res.status).toBe(500);
    expect(res.body.success).not.toBe(true);
  });

  test.each(['', '   ', '<b></b>', null, {}])(
    'rejects an invalid project name (%p) without saving',
    async name => {
      const res = await patch({ name });
      expect(res.status).toBe(400);
      expect(mockUpdateOne).not.toHaveBeenCalled();
      expect(plans[0].name).toBe('Our wedding');
    }
  );

  test('delete requires the owner at write time and reports a lost match', async () => {
    const db = require('../../db-unified');
    db.deleteOne.mockResolvedValueOnce(false);
    const res = await request(app).delete('/api/me/plans/p1');
    expect(db.deleteOne).toHaveBeenCalledWith(
      'plans',
      { id: 'p1', userId: 'u1' },
      { throwOnError: true }
    );
    expect(res.status).toBe(404);
  });

  test('changing the date changes the older `date` with it', async () => {
    const res = await patch({ eventDate: '2027-08-07' });
    expect(res.status).toBe(200);
    expect(plans[0].eventDate).toBe('2027-08-07');
    expect(plans[0].date).toBe('2027-08-07');
    expect(res.body.plan.date).toBe('2027-08-07');
  });

  test('clearing the date clears both, so the old date does not come back', async () => {
    const res = await patch({ eventDate: null });
    expect(res.status).toBe(200);
    expect(plans[0].eventDate).toBeNull();
    expect(plans[0].date).toBeNull();
    expect(plans[0].eventDate || plans[0].date).toBeFalsy();
  });

  test('an empty string clears the date too', async () => {
    await patch({ eventDate: '' });
    expect(plans[0].eventDate).toBeNull();
    expect(plans[0].date).toBeNull();
  });

  test.each(['not a date', '2027-02-31', '2027-02-31T08:00:00Z', {}, false])(
    'rejects malformed date %p without clearing either saved date field',
    async eventDate => {
      const res = await patch({ eventDate, location: 'Bristol' });
      expect(res.status).toBe(400);
      expect(mockUpdateOne).not.toHaveBeenCalled();
      expect(plans[0].eventDate).toBe('2027-06-19');
      expect(plans[0].date).toBe('2027-06-19');
    }
  );

  test('creation rejects malformed dates for both fields and accepts the valid legacy alias', async () => {
    const newPlan = body =>
      request(app)
        .post('/api/me/plans')
        .send({ name: 'New project', ...body });
    const db = require('../../db-unified');
    await newPlan({ eventDate: '2027-02-31' }).expect(400);
    await newPlan({ date: 'not a date' }).expect(400);
    expect(db.insertOne).not.toHaveBeenCalled();
    const res = await newPlan({ date: '2024-02-29T08:00:00Z' }).expect(200);
    expect(res.body.plan).toMatchObject({
      eventDate: '2024-02-29T08:00:00Z',
      date: '2024-02-29T08:00:00Z',
    });
  });

  test('a change that does not mention the date leaves both alone', async () => {
    await patch({ location: 'Bristol' });
    expect(plans[0].eventDate).toBe('2027-06-19');
    expect(plans[0].date).toBe('2027-06-19');
    expect(plans[0].location).toBe('Bristol');
  });

  test.each(['timeline', 'checklist'])(
    'preserves existing %s unless explicitly given a replacement array',
    async field => {
      const original = [{ id: 'saved', title: 'Existing item' }];
      plans[0][field] = original;
      for (const malformed of [null, {}, 'not a list', false]) {
        const res = await patch({ [field]: malformed, notes: 'Should not persist' });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe(`${field} must be an array`);
        expect(mockUpdateOne).not.toHaveBeenCalled();
        expect(plans[0][field]).toEqual(original);
        expect(plans[0].notes).toBeUndefined();
      }

      await patch({ notes: 'Keep the list' }).expect(200);
      expect(plans[0][field]).toEqual(original);

      const items = [{ id: 'new', title: 'Replacement' }];
      await patch({ [field]: items }).expect(200);
      expect(plans[0][field]).toEqual(items);

      await patch({ [field]: [] }).expect(200);
      expect(plans[0][field]).toEqual([]);
    }
  );

  test('the update is limited to the signed-in owner as well as the plan id', async () => {
    await patch({ location: 'Bristol' });
    expect(mockUpdateOne).toHaveBeenCalledWith(
      'plans',
      { id: 'p1', userId: 'u1' },
      expect.objectContaining({ $set: expect.objectContaining({ location: 'Bristol' }) })
    );
  });

  test("another customer's plan is not found", async () => {
    plans[0].userId = 'someone-else';
    const res = await patch({ eventDate: null });
    expect(res.status).toBe(404);
    expect(plans[0].eventDate).toBe('2027-06-19');
  });
});

describe('GET /api/me/plans', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/me/plans', router);

  test('reports how many plans a customer may have, so a page can say so before the wizard does', async () => {
    plans.length = 0;
    plans.push({ id: 'p1', userId: 'u1', name: 'Our wedding' });
    const res = await request(app).get('/api/me/plans');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.limit).toBe(3);
  });
});

describe('project creation admission and read truthfulness', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/me/plans', router);
  const db = require('../../db-unified');
  const create = () =>
    request(app).post('/api/me/plans').send({ name: 'New home project', eventType: 'Plumbing' });
  beforeEach(() => {
    plans.length = 0;
    jest.clearAllMocks();
  });
  test('three simultaneous creates cannot exceed the owner project cap and legacy shortlist rows do not count', async () => {
    plans.push(
      { id: 'legacy', userId: 'u1', supplierId: 'trade-1' },
      { id: 'p1', userId: 'u1', name: 'Kitchen' },
      { id: 'p2', userId: 'u1', name: 'Roof' }
    );
    const responses = await Promise.all([create(), create(), create()]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 403, 403]);
    expect(db.withTransaction).toHaveBeenCalledTimes(3);
    expect(db.insertIfAbsent).toHaveBeenCalledWith(
      'plan_creation_serialisation',
      { _id: 'admission' },
      { _id: 'admission' }
    );
    const list = await request(app).get('/api/me/plans').expect(200);
    expect(list.body.count).toBe(3);
    expect(list.body.plans.some(p => p.id === 'legacy')).toBe(false);
    await request(app).get('/api/me/plans/legacy').expect(404);
  });
  test('fails closed if the count or lock cannot be obtained instead of creating another project', async () => {
    db.find.mockRejectedValueOnce(new Error('DB unavailable'));
    await create().expect(500);
    expect(db.insertOne).not.toHaveBeenCalled();
    db.insertIfAbsent.mockResolvedValueOnce({ document: null });
    await create().expect(500);
    expect(db.insertOne).not.toHaveBeenCalled();
    db.find.mockRejectedValueOnce(new Error('DB unavailable'));
    await request(app).get('/api/me/plans').expect(500);
    expect(db.find).toHaveBeenLastCalledWith('plans', { userId: 'u1' }, { throwOnError: true });
  });
});
