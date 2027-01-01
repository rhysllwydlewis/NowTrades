'use strict';

const t = process.env.ADMIN_EMAIL_REPORTING_TEST_POSTGRES === '1' ? test : test.skip;

t(
  'email activity filters include the whole selected UK day across both clock changes',
  async () => {
    const { Client } = require('pg');
    const { randomUUID } = require('node:crypto');
    const url = new URL(process.env.DATABASE_URL);
    expect(process.env.NODE_ENV).toBe('test');
    expect(process.env.CI).toBe('true');
    expect(process.env.NOWTRADES_LOCAL_ACCEPTANCE).toBe('true');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const connection = new Client({ connectionString: process.env.DATABASE_URL });
    const schema = `email_reporting_${randomUUID().replaceAll('-', '')}`;
    const oldOptions = process.env.PGOPTIONS;
    await connection.connect();
    await connection.query(`CREATE SCHEMA ${schema}`);
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const db = require('../../db-unified');
    const logs = require('../../services/emailLog.service');
    try {
      await db.initializeDatabase();
      const days = [
        [
          '2027-03-28',
          '2027-03-27T23:59:59.999Z',
          '2027-03-28T00:00:00.000Z',
          '2027-03-28T11:00:00.000Z',
          '2027-03-28T22:59:59.999Z',
          '2027-03-28T23:00:00.000Z',
        ],
        [
          '2027-10-31',
          '2027-10-30T22:59:59.999Z',
          '2027-10-30T23:00:00.000Z',
          '2027-10-31T12:00:00.000Z',
          '2027-10-31T23:59:59.999Z',
          '2027-11-01T00:00:00.000Z',
        ],
      ];
      for (const [date, ...timestamps] of days) {
        for (const [index, createdAt] of timestamps.entries()) {
          await db.insertOne(
            'email_logs',
            {
              id: `${date}-${index}`,
              createdAt,
              subject: 'Synthetic receipt',
              status: 'outbox',
              to: 'fixture@example.invalid',
            },
            { throwOnError: true }
          );
        }
        const result = await logs.listLogs({ fromDate: date, toDate: date });
        expect(result.pagination.total).toBe(3);
        expect(result.items.map(row => row.id)).toEqual([`${date}-3`, `${date}-2`, `${date}-1`]);
      }
    } finally {
      await require('../../db').close();
      try {
        await connection.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await connection.end();
        if (oldOptions === undefined) {
          delete process.env.PGOPTIONS;
        } else {
          process.env.PGOPTIONS = oldOptions;
        }
      }
    }
  },
  60000
);
