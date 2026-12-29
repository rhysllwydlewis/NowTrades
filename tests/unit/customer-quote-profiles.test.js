'use strict';

const express = require('express');
const request = require('supertest');
jest.mock('../../middleware/auth', () => ({
  getUserFromCookie: jest.fn(),
  getCurrentUserFromCookie: async req =>
    req.get('Fixture-User') ? { id: req.get('Fixture-User') } : null,
}));
jest.mock('../../db-unified', () => ({ find: jest.fn(), findOne: jest.fn() }));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({ writeLimiter: (_req, _res, next) => next() }));
jest.mock('../../services/supplierEnquiryNotifier', () => ({ notifySupplierOfEnquiry: jest.fn() }));
const db = require('../../db-unified');
const { buildPublicSupplierSlug } = require('../../services/publicSupplierSeo.service');
const app = express();
app.use(require('../../routes/quote-requests'));
const owner = 'homeowner';
const trades = [
  { id: 'live', ownerUserId: 'good', name: 'New Company Name', approved: true },
  { id: 'unapproved', ownerUserId: 'good', name: 'Draft', approved: false },
  { id: 'gone', ownerUserId: 'deleted', name: 'Orphan', approved: true },
  { id: 'onhold', ownerUserId: 'restricted', name: 'Suspended', approved: true },
];
const targets = [...trades.map(s => s.id), 'missing'].map(supplierId => ({
  supplierId,
  supplierName: `Historic ${supplierId}`,
  category: 'Plumbing',
  publicProfilePath: '/supplier/unrelated--1111111111111111',
  ownerEmail: 'must-not-leak',
}));
const one = {
  id: 'qr_one',
  userId: owner,
  notes: 'Private job',
  createdAt: '2026-11-04',
  suppliers: targets,
  retryScope: 'private-key',
  retryFingerprint: 'private-fingerprint',
};
const two = { ...one, id: 'qr_two', createdAt: '2026-12-05' };
const unrelated = { ...one, id: 'qr_other', userId: 'other', notes: 'Other owner' };
const get = path => request(app).get(path).set('Fixture-User', owner);
beforeEach(() => {
  db.find.mockReset();
  db.findOne.mockReset();
  db.find.mockImplementation(async (name, query) => {
    if (name === 'quoteRequests') {
      expect(query).toEqual({ userId: owner });
      return [one, two, unrelated];
    }
    if (name === 'suppliers') {
      expect(query.id.$in.sort()).toEqual(targets.map(t => t.supplierId).sort());
      return trades;
    }
    expect(name).toBe('users');
    expect(query.id.$in.sort()).toEqual(['deleted', 'good', 'restricted']);
    return [{ id: 'good' }, { id: 'restricted', suspended: true }];
  });
  db.findOne.mockImplementation(async (_collection, query) =>
    [one, two, unrelated].find(q => q.id === query.id)
  );
});

test('owned history uses two batched lookups, verified canonical destinations and historic names', async () => {
  const res = await get('/').set('X-Quote-Account', owner).expect(200);
  expect(res.headers['cache-control']).toContain('no-store');
  const { requests } = res.body.data;
  expect(requests.map(q => q.id)).toEqual(['qr_two', 'qr_one']);
  expect(db.find).toHaveBeenCalledTimes(3);
  for (const record of requests) {
    expect(record.suppliers[0]).toEqual({
      supplierId: 'live',
      supplierName: 'Historic live',
      category: 'Plumbing',
      publicProfilePath: `/supplier/${buildPublicSupplierSlug(trades[0])}`,
    });
    expect(record.suppliers.slice(1).every(s => s.publicProfilePath === null)).toBe(true);
    expect(record).not.toHaveProperty('retryScope');
    expect(record).not.toHaveProperty('retryFingerprint');
  }
  expect(res.text).not.toContain('must-not-leak');
  expect(res.text).not.toContain('Other owner');
});

test.each(['/', '/qr_one'])(
  'rejects a stale account before reading stored quotes: %s',
  async path => {
    await get(path)
      .set('X-Quote-Account', 'other')
      .expect(409)
      .expect(r => expect(r.body.code).toBe('SESSION_CHANGED'));
    await request(app).get(path).expect(401);
    expect(db.find).not.toHaveBeenCalled();
    expect(db.findOne).not.toHaveBeenCalled();
  }
);

test('detail verifies ownership before looking up profiles, but keeps historical receipts when lookups are offline', async () => {
  await get('/qr_other').expect(403);
  await get('/missing').expect(404);
  expect(db.find).not.toHaveBeenCalled();
  db.find.mockRejectedValueOnce(new Error('Profile index unavailable'));
  const res = await get('/qr_one').expect(200);
  expect(res.body.data.request.notes).toBe(one.notes);
  expect(res.body.data.request.suppliers.every(s => s.publicProfilePath === null)).toBe(true);
  expect(res.text).not.toContain('unrelated--');
});

test('an unavailable quote store is not an empty history, while customers with no quotes need no profile lookups', async () => {
  db.find.mockRejectedValueOnce(new Error('Unavailable'));
  await get('/').expect(500);
  db.find.mockResolvedValueOnce([]);
  const res = await get('/').expect(200);
  expect(res.body.data.requests).toEqual([]);
  expect(db.find).toHaveBeenCalledTimes(2);
});
