'use strict';

const t = process.env.ADMIN_CALENDAR_DECISIONS_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../middleware/auth', () => {
  const pass = (_req, _res, next) => next();
  const admin = (req, _res, next) => {
    req.user = { id: 'fixture-calendar-staff', role: 'admin', email: 'staff@example.invalid' };
    next();
  };
  return {
    authRequired: admin,
    userExtractionMiddleware: admin,
    roleRequired: () => pass,
    requireApprovedSupplier: pass,
    requireVerifiedUser: pass,
  };
});
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({
  writeLimiter: (_req, _res, next) => next(),
  apiLimiter: (_req, _res, next) => next(),
}));

t(
  'native disposable PostgreSQL serializes pending requests and confirms override audit/rollback',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(process.env.NODE_ENV).toBe('test');
    expect(process.env.CI).toBe('true');
    expect(process.env.NOWTRADES_LOCAL_ACCEPTANCE).toBe('true');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { randomUUID } = require('node:crypto');
    const express = require('express');
    const request = require('supertest');
    const db = require('../../db-unified');
    const adapter = require('../../db');
    const auth = require('../../middleware/auth');
    const supplierRoute = require('../../routes/supplier-admin');
    const pass = (_req, _res, next) => next();
    supplierRoute.initializeDependencies({
      dbUnified: db,
      authRequired: auth.authRequired,
      roleRequired: auth.roleRequired,
      csrfProtection: pass,
      supplierIsProActive: () => false,
      AI_ENABLED: false,
    });
    const app = express()
      .use(express.json())
      .use('/calendar', require('../../routes/public-calendar'))
      .use('/admin', supplierRoute);
    const key = `qa-calendar-${randomUUID()}`;
    const strict = { requireCurrent: true, throwOnError: true };
    const initial = '2027-01-01T00:00:00.000Z';
    const supplierId = `${key}-trade`;
    const requestId = `${key}-request`;
    const decision = (action, expectedUpdatedAt = initial) =>
      request(app)
        .post(`/calendar/publisher-requests/${requestId}/${action}`)
        .send({ expectedUpdatedAt, reason: 'Fixture decision' });
    const override = (value, current, revision) =>
      request(app)
        .put(`/admin/suppliers/${supplierId}/calendar-override`)
        .send({ override: value, expectedOverride: current, expectedUpdatedAt: revision });
    await db.initializeDatabase();
    try {
      await db.insertOne(
        'suppliers',
        { id: supplierId, name: 'Synthetic trade', category: 'Building', updatedAt: initial },
        strict
      );
      await db.insertOne(
        'public_calendar_publisher_requests',
        {
          id: requestId,
          supplierId,
          supplierName: 'Synthetic trade',
          reason: 'Fixture request',
          status: 'pending',
          updatedAt: initial,
          createdAt: initial,
        },
        strict
      );
      // Simultaneous equivalent decisions yield exactly one new approval.
      const outcomes = await Promise.all([decision('approve'), decision('approve')]);
      expect(outcomes.map(r => r.status)).toEqual([200, 200]);
      expect(outcomes.map(r => r.body.changed).sort()).toEqual([false, true]);
      expect(outcomes.every(r => r.body.canPublish)).toBe(true);
      expect((await decision('reject')).status).toBe(409);
      const granted = await db.findOne('suppliers', { id: supplierId }, strict);
      expect(granted.publicCalendarPublisherOverride).toBe(true);
      // Two staff tabs sharing one revision cannot overwrite one another.
      const concurrent = await Promise.all([
        override(false, true, granted.updatedAt),
        override(null, true, granted.updatedAt),
      ]);
      expect(concurrent.map(r => r.status).sort()).toEqual([200, 409]);
      const committed = await db.findOne('suppliers', { id: supplierId }, strict);
      expect([false, null]).toContain(committed.publicCalendarPublisherOverride);
      expect(
        await db.count(
          'audit_logs',
          { targetId: supplierId, action: 'SUPPLIER_CALENDAR_OVERRIDE_UPDATED' },
          strict
        )
      ).toBe(1);
      // Approved request replay never re-grants a permission deliberately withdrawn later.
      const replay = await decision('approve');
      expect(replay.body).toMatchObject({
        ok: true,
        changed: false,
        canPublish: false,
        request: { status: 'approved' },
      });
      expect(await db.findOne('suppliers', { id: supplierId }, strict)).toEqual(committed);
      // An unconfirmed audit write must roll back the actual permission write.
      const originalInsert = db.insertOne;
      const failedAudit = jest
        .spyOn(db, 'insertOne')
        .mockImplementation((collection, doc, options) =>
          collection === 'audit_logs' && doc.targetId === supplierId
            ? Promise.resolve(null)
            : originalInsert(collection, doc, options)
        );
      try {
        const failed = await override(
          true,
          committed.publicCalendarPublisherOverride,
          committed.updatedAt
        );
        expect(failed.status).toBe(500);
        expect(await db.findOne('suppliers', { id: supplierId }, strict)).toEqual(committed);
        expect(await db.count('audit_logs', { targetId: supplierId }, strict)).toBe(1);
      } finally {
        failedAudit.mockRestore();
      }
      const enabled = await override(
        true,
        committed.publicCalendarPublisherOverride,
        committed.updatedAt
      );
      expect(enabled.body).toMatchObject({
        ok: true,
        changed: true,
        canPublish: true,
        publicCalendarPublisherOverride: true,
      });
      expect(await db.count('audit_logs', { targetId: supplierId }, strict)).toBe(2);
    } finally {
      await db.deleteMany('audit_logs', { targetId: supplierId }, strict);
      await db.deleteMany('public_calendar_publisher_requests', { id: requestId }, strict);
      await db.deleteMany('suppliers', { id: supplierId }, strict);
      await adapter.close();
    }
  },
  60000
);
