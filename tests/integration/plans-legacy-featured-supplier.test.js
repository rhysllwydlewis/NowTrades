'use strict';

const express = require('express');
const request = require('supertest');

describe('GET /api/v1/plan enriches suppliers with featuredSupplier', () => {
  test('joins the packages collection the same way routes/suppliers.js does', async () => {
    const plansLegacy = require('../../routes/plans-legacy');

    const suppliers = [
      {
        id: 'sup_featured',
        name: 'Featured Co',
        approved: true,
        subscriptionTier: 'pro',
        email: 'not-public@example.invalid',
        privateMysteryField: 'not-for-users',
      },
      { id: 'sup_plain', name: 'Plain Co', approved: true, subscriptionTier: 'pro' },
    ];
    const packages = [
      { id: 'pkg_1', supplierId: 'sup_featured', featured: true },
      { id: 'pkg_2', supplierId: 'sup_plain', featured: false },
    ];
    const plans = [
      { id: 'plan_1', userId: 'user_1', supplierId: 'sup_featured' },
      { id: 'plan_2', userId: 'user_1', supplierId: 'sup_plain' },
      {
        id: 'project',
        userId: 'user_1',
        supplierId: 'project-supplier',
        name: 'My actual project',
        eventType: 'Plumbing',
      },
      { id: 'other', userId: 'user_2', supplierId: 'private-other' },
    ];

    const dbUnified = {
      find: jest.fn(async (collection, query) => {
        if (collection === 'plans') {
          return plans.filter(p => p.userId === query.userId);
        }
        if (collection === 'suppliers') {
          return suppliers.filter(
            s => query.id.$in.includes(s.id) && s.approved === query.approved
          );
        }
        if (collection === 'packages') {
          return packages.filter(
            p => query.supplierId.$in.includes(p.supplierId) && p.featured === query.featured
          );
        }
        return [];
      }),
    };

    plansLegacy.initializeDependencies({
      dbUnified,
      authRequired: (req, res, next) => {
        req.user = { id: 'user_1', role: 'customer' };
        next();
      },
      csrfProtection: (req, res, next) => next(),
      roleRequired: () => (req, res, next) => next(),
      uid: () => 'generated_id',
    });

    const app = express();
    app.use(express.json());
    app.use('/api/v1', plansLegacy);

    const res = await request(app).get('/api/v1/plan');

    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.items.map(s => [s.id, s]));
    expect(byId.sup_featured.featuredSupplier).toBe(true);
    expect(byId.sup_plain.featuredSupplier).toBe(false);
    expect(byId.sup_featured.publicProfilePath).toMatch(/^\/supplier\/featured-co--[a-f0-9]{16}$/);
    expect(byId.sup_featured.email).toBeUndefined();
    expect(byId.sup_featured.privateMysteryField).toBeUndefined();
    expect(dbUnified.find).toHaveBeenCalledWith(
      'suppliers',
      { id: { $in: ['sup_featured', 'sup_plain'] }, approved: true },
      { throwOnError: true }
    );
    expect(res.headers['cache-control']).toBe('private, no-store');

    const stale = await request(app).get('/api/v1/plan').set('X-Project-Account', 'user_2');
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('SESSION_CHANGED');

    dbUnified.find.mockRejectedValueOnce(new Error('unavailable'));
    const unavailable = await request(app).get('/api/v1/plan');
    expect(unavailable.status).toBe(500);
    expect(unavailable.body.items).toBeUndefined();
  });
});
