'use strict';

const t = process.env.ADMIN_TRADE_VERIFICATION_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../utils/postmark', () => ({
  sendMail: jest.fn(async () => ({ provider: 'outbox', status: 'disabled' })),
}));
jest.mock('../../services/catalogCache', () => ({ invalidate: jest.fn(async () => null) }));

t(
  'native PostgreSQL verification decisions persist exactly one attributed rejection and roll back on audit failure',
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
    const database = require('../../db-unified');
    const db = require('../../db');
    const mail = require('../../utils/postmark');
    const previousEmailSetting = process.env.EMAIL_ENABLED;
    process.env.EMAIL_ENABLED = 'true'; // Inert provider stub above; never an actual delivery.
    const { bulkVerificationDecision } = require('../../routes/supplier-admin');
    const { lifecycleBlockReason } = require('../../services/seoRecordLifecycle.util');
    const actorId = `qa-verification-${randomUUID()}`;
    const ids = ['reject', 'approve', 'rollback'].map(suffix => `${actorId}-${suffix}`);
    const snapshot = '2026-12-31T12:00:00.000Z';
    const app = express()
      .use(express.json())
      .use((req, _res, next) => {
        req.user = { id: actorId, email: `${actorId}@example.invalid` };
        next();
      });
    app.post('/reject', bulkVerificationDecision(database, 'reject'));
    app.post('/approve', bulkVerificationDecision(database, 'approve'));
    await database.initializeDatabase();
    try {
      for (const id of ids) {
        await database.insertOne(
          'suppliers',
          {
            id,
            name: `Synthetic Trade ${id.slice(-9)}`,
            email: `${id}@example.invalid`,
            verificationStatus: 'pending_review',
            approved: false,
            verified: false,
            verificationRejectionCount: 1,
            updatedAt: snapshot,
          },
          { throwOnError: true }
        );
      }
      const body = {
        supplierIds: [ids[0]],
        notes: 'Synthetic review incomplete',
        revisions: [{ id: ids[0], updatedAt: snapshot }],
      };
      const concurrent = await Promise.all([
        request(app).post('/reject').send(body),
        request(app).post('/reject').send(body),
      ]);
      expect(concurrent.every(response => response.status === 200)).toBe(true);
      expect(concurrent.reduce((total, response) => total + response.body.count, 0)).toBe(1);
      const saved = await database.findOne('suppliers', { id: ids[0] }, { throwOnError: true });
      expect(saved).toMatchObject({
        verificationStatus: 'rejected',
        approved: false,
        verified: false,
        verificationRejectionCount: 2,
        rejectedBy: actorId,
      });
      expect(lifecycleBlockReason(saved)).not.toBeNull();
      expect(
        await database.count(
          'audit_logs',
          { targetId: ids[0], adminId: actorId, action: 'supplier_rejected' },
          { throwOnError: true }
        )
      ).toBe(1);
      expect(mail.sendMail).toHaveBeenCalledTimes(1);
      const repeat = await request(app).post('/reject').send(body).expect(200);
      expect(repeat.body.results[0]).toMatchObject({
        decision: 'unchanged',
        notification: 'not_repeated',
      });
      expect(await database.findOne('suppliers', { id: ids[0] })).toEqual(saved);
      const approve = await request(app)
        .post('/approve')
        .send({ supplierIds: [ids[1]] })
        .expect(200);
      expect(approve.body.results[0]).toMatchObject({
        decision: 'saved',
        notification: 'not_sent',
      });
      const publicRow = await database.findOne('suppliers', { id: ids[1] });
      expect(publicRow).toMatchObject({
        approved: true,
        verified: true,
        verificationStatus: 'approved',
        verifiedBy: actorId,
      });
      expect(lifecycleBlockReason(publicRow)).toBeNull();

      const originalInsert = database.insertOne;
      const failAuditOnce = jest
        .spyOn(database, 'insertOne')
        .mockImplementation((collection, row, options) => {
          if (collection === 'audit_logs' && row.targetId === ids[2]) {
            return Promise.resolve(null);
          }
          return originalInsert(collection, row, options);
        });
      try {
        const failed = await request(app)
          .post('/reject')
          .send({ supplierIds: [ids[2]], notes: 'Synthetic rollback' })
          .expect(200);
        expect(failed.body.results[0]).toMatchObject({
          decision: 'failed',
          notification: 'not_attempted',
        });
        expect(await database.findOne('suppliers', { id: ids[2] })).toMatchObject({
          verificationStatus: 'pending_review',
          verificationRejectionCount: 1,
        });
        expect(
          await database.count('audit_logs', { targetId: ids[2] }, { throwOnError: true })
        ).toBe(0);
        expect(mail.sendMail).toHaveBeenCalledTimes(2);
      } finally {
        failAuditOnce.mockRestore();
      }
    } finally {
      if (previousEmailSetting === undefined) {delete process.env.EMAIL_ENABLED;}
      else {process.env.EMAIL_ENABLED = previousEmailSetting;}
      await database.deleteMany(
        'audit_logs',
        { targetId: { $in: ids }, adminId: actorId },
        { throwOnError: true }
      );
      await database.deleteMany('suppliers', { id: { $in: ids } }, { throwOnError: true });
      await db.close();
    }
  },
  60000
);
