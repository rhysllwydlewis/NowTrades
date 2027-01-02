'use strict';

/**
 * The public review list and rating figures show a review when its own moderation approves it,
 * whichever of the two storage schemes wrote it. A review approved under the newer scheme used to
 * be invisible on the supplier's public page (it has no `approved` flag), while the supplier's
 * own dashboard counted it.
 */

const mockStore = { reviews: [], suppliers: [] };

jest.mock('../../db-unified', () => ({
  read: jest.fn(async name => mockStore[name] || []),
  insertOne: jest.fn(),
  updateOne: jest.fn(),
  deleteOne: jest.fn(),
  find: jest.fn(async () => []),
  findOne: jest.fn(async () => null),
}));
jest.mock('../../store', () => ({ uid: jest.fn(prefix => `${prefix}_x`) }));

const reviews = require('../../reviews');

const legacyApproved = {
  id: 'legacy-ok',
  supplierId: 'sup-1',
  userId: 'cust-1',
  userName: 'Sam T.',
  rating: 4,
  title: 'Great',
  comment: 'Older form review.',
  approved: true,
  approvedBy: 'system',
  ipAddress: '10.0.0.1',
  createdAt: '2026-05-01T12:00:00.000Z',
};
const legacyPending = {
  ...legacyApproved,
  id: 'legacy-pending',
  approved: false,
  approvedBy: null,
};
const v2Approved = {
  _id: 'v2-ok',
  supplierId: 'sup-1',
  authorId: 'cust-2',
  authorName: 'Dana V.',
  rating: 5,
  title: 'Perfect',
  text: 'Newer scheme review.',
  moderation: { state: 'approved', moderatorId: 'mod-1', notes: 'internal note' },
  verification: { status: 'verified' },
  response: { text: 'Thank you Dana', respondedAt: '2026-06-02T12:00:00.000Z' },
  createdAt: '2026-06-01T12:00:00.000Z',
};
const v2Pending = { ...v2Approved, _id: 'v2-pending', moderation: { state: 'pending' } };
const v2Rejected = { ...v2Approved, _id: 'v2-rejected', moderation: { state: 'rejected' } };
const otherSupplier = { ...v2Approved, _id: 'v2-other', supplierId: 'sup-2' };

beforeEach(() => {
  mockStore.suppliers = [];
  mockStore.reviews = [
    legacyApproved,
    legacyPending,
    v2Approved,
    v2Pending,
    v2Rejected,
    otherSupplier,
  ];
});

describe('getSupplierReviews', () => {
  it('lists every approved review of the supplier, newest first, from either scheme', async () => {
    const { reviews: listed, pagination } = await reviews.getSupplierReviews('sup-1');
    expect(listed.map(r => r.id)).toEqual(['v2-ok', 'legacy-ok']);
    expect(pagination.total).toBe(2);
  });

  it('shows a newer-scheme review under the names the public page reads', async () => {
    const { reviews: listed } = await reviews.getSupplierReviews('sup-1');
    expect(listed[0]).toMatchObject({
      userName: 'Dana V.',
      comment: 'Newer scheme review.',
      title: 'Perfect',
      rating: 5,
      verified: true,
      supplierResponse: { text: 'Thank you Dana' },
    });
  });

  it('never exposes moderation internals, IP data or the raw moderation object', async () => {
    const { reviews: listed } = await reviews.getSupplierReviews('sup-1');
    const text = JSON.stringify(listed);
    expect(text).not.toContain('internal note');
    expect(text).not.toContain('moderatorId');
    expect(text).not.toContain('10.0.0.1');
    expect(text).not.toContain('approvedBy');
    expect(listed.every(r => !('moderation' in r))).toBe(true);
  });

  it('does not list pending or rejected reviews of either scheme', async () => {
    const { reviews: listed } = await reviews.getSupplierReviews('sup-1');
    const ids = listed.map(r => r.id);
    expect(ids).not.toContain('legacy-pending');
    expect(ids).not.toContain('v2-pending');
    expect(ids).not.toContain('v2-rejected');
  });

  it('does not mark a pending newer-scheme review as approved when unapproved ones are asked for', async () => {
    const { reviews: listed } = await reviews.getSupplierReviews('sup-1', { approvedOnly: false });
    const byId = Object.fromEntries(listed.map(r => [r.id, r.approved]));
    expect(byId['v2-ok']).toBe(true);
    expect(byId['v2-pending']).toBe(false);
    expect(byId['v2-rejected']).toBe(false);
  });

  it('filters by rating and by verified across both schemes', async () => {
    const high = await reviews.getSupplierReviews('sup-1', { minRating: 5 });
    expect(high.reviews.map(r => r.id)).toEqual(['v2-ok']);
    const verified = await reviews.getSupplierReviews('sup-1', { verifiedOnly: true });
    expect(verified.reviews.map(r => r.id)).toEqual(['v2-ok']);
  });

  it('sorts by helpfulness without choking on a review that has no count', async () => {
    const { reviews: listed } = await reviews.getSupplierReviews('sup-1', { sortBy: 'helpful' });
    expect(listed).toHaveLength(2);
  });
});

describe('rating figures', () => {
  it('count approved reviews of both schemes', async () => {
    const { distribution, total, average } = await reviews.getRatingDistribution('sup-1');
    expect(total).toBe(2);
    expect(distribution[4]).toBe(1);
    expect(distribution[5]).toBe(1);
    expect(average).toBeCloseTo(4.5, 5);
  });
});

describe('trade admin review history', () => {
  const db = require('../../db-unified');
  const express = require('express');
  const request = require('supertest');
  const router = require('../../routes/reviews');
  const pass = (_req, _res, next) => next();
  const app = express().use('/api', router);

  beforeEach(() => {
    db.find.mockImplementation((name, query) =>
      Promise.resolve((mockStore[name] || []).filter(row => row.supplierId === query.supplierId))
    );
    router.initializeDependencies({
      dbUnified: db,
      authRequired: pass,
      roleRequired: () => pass,
      requireVerifiedUser: pass,
      featureRequired: () => pass,
      csrfProtection: pass,
      reviewsSystem: reviews,
    });
  });

  it.each([0, 10, 11, 25])('pages %i mixed-state reviews by stable date and ID', async total => {
    const states = ['approved', 'pending', 'rejected', 'disputed'];
    mockStore.reviews = Array.from({ length: total }, (_, n) => ({
      ...v2Approved,
      _id: `fixture-${String(total - 1 - n).padStart(2, '0')}`,
      moderation: { state: states[(total - 1 - n) % 4], notes: 'private fixture note' },
      createdAt: '2027-01-01T00:00:00Z',
    }));
    mockStore.reviews.push(otherSupplier);
    const endpoint = '/api/admin/reviews?supplierId=sup-1';
    const first = await request(app).get(endpoint).expect(200);
    expect(first.body.pagination).toMatchObject({
      total,
      page: 1,
      totalPages: Math.max(1, Math.ceil(total / 10)),
    });
    expect(first.body.reviews).toHaveLength(Math.min(10, total));
    expect(first.headers['cache-control']).toContain('no-store');
    const all = [...first.body.reviews];
    for (let page = 2; page <= first.body.pagination.totalPages; page++) {
      const response = await request(app)
        .get(`${endpoint}&page=${page}`)
        .expect(200);
      all.push(...response.body.reviews);
    }
    expect(all.map(row => row.id)).toEqual(
      Array.from({ length: total }, (_, n) => `fixture-${String(n).padStart(2, '0')}`)
    );
    for (const [n, row] of all.entries()) {
      expect(row.moderationState).toBe(states[n % 4]);
      expect(row.approved).toBe(states[n % 4] === 'approved');
      expect(row).not.toHaveProperty('moderation');
    }
    expect(first.text).not.toContain('private fixture note');
    expect(db.find).toHaveBeenCalledWith(
      'reviews',
      { supplierId: 'sup-1' },
      { throwOnError: true, requireCurrent: true }
    );
  });

  it('keeps a legacy rejected decision distinct from an undecided review and fails closed on unavailable data', async () => {
    mockStore.reviews = [
      { ...legacyPending, id: 'legacy-rejected', approvedBy: 'fixture-mod' },
      legacyPending,
    ];
    const response = await request(app).get('/api/admin/reviews?supplierId=sup-1').expect(200);
    expect(
      Object.fromEntries(response.body.reviews.map(row => [row.id, row.moderationState]))
    ).toEqual({
      'legacy-rejected': 'rejected',
      'legacy-pending': 'pending',
    });
    expect(response.text).not.toContain('fixture-mod');
    db.find.mockRejectedValueOnce(new Error('offline'));
    await request(app).get('/api/admin/reviews?supplierId=sup-1').expect(500);
  });
});
