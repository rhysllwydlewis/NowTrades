'use strict';

const request = require('supertest');
const express = require('express');
const router = require('../../routes/plans-legacy');

describe('Project ownership and notes', () => {
  const pending = { id: 'project', userId: null, isGuestPlan: true, guestToken: 'fixture' };
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  const db = {};
  const nextOnly = (_req, _res, next) => next();
  beforeEach(() => {
    db.findOne = jest.fn().mockResolvedValueOnce({ ...pending });
    db.find = jest.fn().mockResolvedValue([]);
    db.initializeDatabase = jest.fn(async () => 'mongodb');
    db.withTransaction = jest.fn(async work => work());
    db.insertIfAbsent = jest.fn(async () => ({ document: { _id: 'admission' } }));
    db.updateOne = jest.fn();
    db.upsertOne = jest.fn();
    router.initializeDependencies({
      authRequired(req, _res, next) {
        req.user = { id: 'customer', role: 'customer' };
        next();
      },
      csrfProtection: nextOnly,
      roleRequired: () => nextOnly,
      uid: () => 'note',
      dbUnified: db,
    });
  });
  const claim = () => request(app).post('/api/me/plans/claim').send({ token: 'fixture' });
  it('retires singleton project URLs without reading or overwriting any projects', async () => {
    db.insertOne = jest.fn();
    await request(app).get('/api/me/plan').expect(410);
    await request(app)
      .post('/api/me/plan/save')
      .send({ plan: { title: 'Replacement' } })
      .expect(410);
    expect(db.findOne).not.toHaveBeenCalled();
    expect(db.insertOne).not.toHaveBeenCalled();
    expect(db.updateOne).not.toHaveBeenCalled();
  });

  it('only updates an unowned project and consumes its single-use token', async () => {
    db.updateOne.mockResolvedValueOnce(true);
    const response = await claim();
    expect(response.status).toBe(200);
    expect(response.body.plan).not.toHaveProperty('guestToken');
    expect(db.updateOne).toHaveBeenCalledWith(
      'plans',
      pending,
      {
        $set: expect.objectContaining({ userId: 'customer', isGuestPlan: false }),
        $unset: { guestToken: '' },
      },
      { throwOnError: true }
    );
  });
  it('legacy saved-trade rows do not block claiming a real project', async () => {
    db.find.mockResolvedValue([{ userId: 'customer', supplierId: 'legacy' }]);
    db.updateOne.mockResolvedValueOnce(true);
    await claim().expect(200);
  });
  it('an existing named project prevents a guest claim', async () => {
    db.find.mockResolvedValue([{ userId: 'customer', id: 'existing', name: 'Existing project' }]);
    await claim().expect(400);
    expect(db.updateOne).not.toHaveBeenCalled();
  });
  it('returns no project when another claim won the write', async () => {
    db.updateOne.mockResolvedValueOnce(false);
    const response = await claim();
    expect(response.status).toBe(404);
    expect(response.body).not.toHaveProperty('plan');
  });
  it('requires a successful atomic note save before acknowledging a write', async () => {
    db.upsertOne.mockResolvedValueOnce(false);
    const response = await request(app).post('/api/notes').send({ text: 'Quote' });
    expect(response.status).toBe(500);
    expect(db.upsertOne).toHaveBeenCalledWith(
      'notes',
      { userId: 'customer' },
      expect.objectContaining({ text: 'Quote' }),
      expect.objectContaining({ id: 'note' })
    );
  });
});
