'use strict';

const t = process.env.ADMIN_PARTNER_APPEAL_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'fixture-reviewer', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));

t(
  'disposable PostgreSQL confirms one reviewed appeal revision without account-access effects',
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
    const app = express()
      .use(express.json())
      .use('/review', require('../../routes/admin-partner-abuse'));
    const id = `qa-appeal-${randomUUID()}`;
    const strict = { throwOnError: true, requireCurrent: true };
    const initial = '2027-01-01T00:00:00.000Z';
    await db.initializeDatabase();
    try {
      await db.insertOne(
        'partner_abuse_appeals',
        {
          id,
          email: 'fixture@example.invalid',
          message: 'Synthetic reviewed appeal.',
          status: 'open',
          createdAt: initial,
          updatedAt: initial,
        },
        strict
      );
      const route = `/review/workbench/appeals/${id}`;
      const decide = status =>
        request(app).patch(route).send({
          status,
          expectedStatus: 'open',
          expectedUpdatedAt: initial,
          internalNote: 'Reviewed the fixture submission only.',
        });
      const results = await Promise.all([decide('accepted'), decide('rejected')]);
      expect(results.map(response => response.status).sort()).toEqual([200, 409]);
      const receipt = results.find(response => response.status === 200).body.appeal;
      const persisted = await db.findOne('partner_abuse_appeals', { id }, strict);
      expect(persisted).toMatchObject({
        status: receipt.status,
        reviewedBy: 'fixture-reviewer',
        reviewedAt: receipt.reviewedAt,
        updatedAt: receipt.updatedAt,
        internalNote: receipt.internalNote,
      });
      expect(receipt.updatedAt).not.toBe(initial);
      expect((await request(app).get(route).expect(200)).body.appeal).toEqual(receipt);
      expect(await db.count('partner_abuse_overrides', { id }, strict)).toBe(0);
    } finally {
      await db.deleteMany('partner_abuse_appeals', { id }, strict);
      await adapter.close();
    }
  },
  60000
);
