'use strict';

const t = process.env.ADMIN_PARTNER_CREDIT_TEST_POSTGRES === '1' ? test : test.skip;

t(
  'native isolated ledger serializes adjustments, replays exact receipts and rolls back absent audit',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(process.env.NODE_ENV).toBe('test');
    expect(process.env.CI).toBe('true');
    expect(process.env.NOWTRADES_LOCAL_ACCEPTANCE).toBe('true');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);

    const { randomUUID } = require('node:crypto');
    const db = require('../../db-unified');
    const adapter = require('../../db');
    const {
      runAdminCreditAdjustment,
    } = require('../../services/adminPartnerCreditAdjustment.service');
    const partnerId = `qa-partner-credit-${randomUUID()}`;
    const actorId = `${partnerId}-staff`;
    const strict = { throwOnError: true, requireCurrent: true };
    const run = (requestId, amount, database = db) =>
      runAdminCreditAdjustment({
        db: database,
        partnerId,
        actorId,
        actorEmail: 'synthetic-staff@example.invalid',
        requestId,
        amount,
        notes: 'Synthetic ledger fixture only.',
      });
    await db.initializeDatabase();
    try {
      await db.insertOne(
        'partners',
        {
          id: partnerId,
          userId: `${partnerId}-owner`,
          refCode: partnerId,
          status: 'active',
        },
        strict
      );
      await db.insertOne(
        'partner_credit_transactions',
        {
          id: `${partnerId}-seed`,
          partnerId,
          type: 'ADJUSTMENT',
          amount: 100,
          createdAt: '2026-01-01T00:00:00Z',
        },
        strict
      );
      const debits = await Promise.allSettled([run(randomUUID(), -70), run(randomUUID(), -70)]);
      expect(debits.filter(row => row.status === 'fulfilled')).toHaveLength(1);
      expect(debits.find(row => row.status === 'fulfilled').value.balanceAfter).toBe(30);
      expect(debits.find(row => row.status === 'rejected').reason).toMatchObject({
        status: 400,
        notApplied: true,
      });

      const key = randomUUID();
      const credits = await Promise.all([run(key, 15), run(key, 15)]);
      expect(credits.map(row => row.replayed).sort()).toEqual([false, true]);
      expect(credits[0].transaction.id).toBe(credits[1].transaction.id);
      expect(credits[0].balanceAfter).toBe(45);
      expect(await db.count('audit_logs', { targetId: partnerId }, strict)).toBe(2);

      const failedKey = randomUUID();
      const failingAuditDb = {
        ...db,
        insertOne: (collection, record, options) =>
          collection === 'audit_logs'
            ? Promise.resolve(null)
            : db.insertOne(collection, record, options),
      };
      await expect(run(failedKey, 5, failingAuditDb)).rejects.toMatchObject({ status: 503 });
      expect(await db.count('partner_credit_transactions', { partnerId }, strict)).toBe(3);
      expect(await db.count('audit_logs', { targetId: partnerId }, strict)).toBe(2);
      const settled = await run(failedKey, 5);
      expect(settled).toMatchObject({ balanceBefore: 45, balanceAfter: 50 });
      const rows = await db.find('partner_credit_transactions', { partnerId }, strict);
      expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(50);
      expect(rows).toHaveLength(4);
      expect(await db.count('audit_logs', { targetId: partnerId }, strict)).toBe(3);
    } finally {
      await db.deleteMany('audit_logs', { targetId: partnerId }, strict);
      await db.deleteMany('partner_credit_transactions', { partnerId }, strict);
      await db.deleteMany('partners', { id: partnerId }, strict);
      await adapter.close();
    }
  },
  60000
);
