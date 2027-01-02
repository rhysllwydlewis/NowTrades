'use strict';

const acceptance = process.env.ADMIN_REPORT_PROJECTION_TEST_POSTGRES === '1' ? test : test.skip;

acceptance(
  'known reporting projection preserves totals and omits unrelated fields across disposable datasets',
  async () => {
    const uri = new URL(process.env.DATABASE_URL);
    expect(uri.hostname).toBe('127.0.0.1');
    expect(uri.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { Client } = require('pg');
    const schema = `report_${require('node:crypto').randomUUID().replaceAll('-', '')}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    const previous = process.env.PGOPTIONS;
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const db = require('../../db-unified');
    const { projectReportRows } = require('../../utils/adminReportFields');
    const {
      countSignups,
      buildGrowthSeries,
      summariseSupplierAccess,
      isActiveAdminService,
    } = require('../../services/adminDashboardMetrics.service');
    const strict = { throwOnError: true, requireCurrent: true };
    const now = new Date('2027-01-01T12:00:00Z');
    const day = 86400000;
    const measurement = [];
    try {
      await db.initializeDatabase();
      await expect(db.readAdminReportFields('unknown-report')).rejects.toThrow('Unsupported');
      expect(await db.readAdminReportFields('platformUsers')).toEqual([]);
      const { readTradePicker } = require('../../services/adminTradePicker.service');
      expect(await readTradePicker(db)).toEqual([]);
      const pickerFixtures = Array.from({ length: 2000 }, (_, i) => ({
        id: `trade-${i}`,
        name: i % 4 === 0 ? '' : i % 4 === 1 ? null : `Welsh ŵ trade ${i}`,
        unrelatedFixture: 'x'.repeat(1024),
      }));
      delete pickerFixtures[0].name;
      expect(await db.write('suppliers', pickerFixtures)).toBe(true);
      const pickerRows = await readTradePicker(db);
      expect(pickerRows).toEqual(
        pickerFixtures.map(({ id, name }) => (name === undefined ? { id } : { id, name }))
      );
      expect(pickerRows).toHaveLength(2000);
      expect(Buffer.byteLength(JSON.stringify(pickerRows))).toBeLessThan(
        Buffer.byteLength(JSON.stringify(pickerFixtures)) / 10
      );
      for (const size of [100, 1000, 10000]) {
        const synthetic = Array.from({ length: size }, (_, i) => ({
          id: `fixture-${i}`,
          email: `fixture-${i}@example.invalid`,
          role: i % 3 === 0 ? 'supplier' : 'customer',
          createdAt:
            i % 12 === 0 ? 'unknown-date' : new Date(now.getTime() - (i % 35) * day).toISOString(),
          fixtureUnrelated: 'x'.repeat(768),
        }));
        expect(await db.write('users', synthetic)).toBe(true);
        const fullStart = Date.now();
        const full = await db.read('users', strict);
        const fullMs = Date.now() - fullStart;
        const projectionStart = Date.now();
        const projected = await db.readAdminReportFields('platformUsers');
        const projectedMs = Date.now() - projectionStart;
        expect(projected).toEqual(projectReportRows('platformUsers', full));
        expect(projected).toHaveLength(size);
        expect(projected[0]).not.toHaveProperty('email');
        expect(projected[0]).not.toHaveProperty('fixtureUnrelated');
        expect(countSignups(projected, 7, now.getTime())).toBe(
          countSignups(full, 7, now.getTime())
        );
        expect(countSignups(projected, 30, now.getTime())).toBe(
          countSignups(full, 30, now.getTime())
        );
        expect(buildGrowthSeries(projected, [], now)).toEqual(buildGrowthSeries(full, [], now));
        const fullBytes = Buffer.byteLength(JSON.stringify(full));
        const projectedBytes = Buffer.byteLength(JSON.stringify(projected));
        expect(projectedBytes).toBeLessThan(fullBytes / 4);
        measurement.push({ size, fullBytes, projectedBytes, fullMs, projectedMs });
      }
      const future = '2099-01-01T00:00:00Z';
      const past = '2026-01-01T00:00:00Z';
      await db.write('suppliers', [
        {
          id: 'fixture-trade-one',
          ownerUserId: 'fixture-owner-one',
          approved: true,
          verified: true,
          contact: 'not needed',
        },
        {
          id: 'fixture-trade-two',
          ownerUserId: 'fixture-owner-two',
          isPro: true,
          proExpiresAt: future,
          subscription: {
            tier: 'pro',
            status: 'active',
            grantedBy: 'fixture-admin',
            grantedAt: past,
            endDate: future,
            reason: 'not needed',
          },
        },
      ]);
      await db.write('subscriptions', [
        {
          id: 'fixture-sub',
          userId: 'fixture-owner-one',
          plan: 'pro_plus',
          status: 'active',
          stripeSubscriptionId: 'inert-fixture',
          currentPeriodEnd: future,
          unrelated: 'not needed',
        },
      ]);
      const fullSuppliers = await db.read('suppliers', strict);
      const fullSubs = await db.read('subscriptions', strict);
      const suppliers = await db.readAdminReportFields('platformSuppliers');
      const subscriptions = await db.readAdminReportFields('platformSubscriptions');
      expect(suppliers).toEqual(projectReportRows('platformSuppliers', fullSuppliers));
      expect(subscriptions).toEqual(projectReportRows('platformSubscriptions', fullSubs));
      expect(suppliers[1].subscription).not.toHaveProperty('reason');
      expect(summariseSupplierAccess(suppliers, subscriptions, now.getTime())).toEqual(
        summariseSupplierAccess(fullSuppliers, fullSubs, now.getTime())
      );
      await db.write('packages', [
        {
          id: 'fixture-service-active',
          approved: true,
          status: 'active',
          acquisition: { source: 'manual', notes: 'unneeded' },
        },
        {
          id: 'fixture-service-held',
          approved: true,
          ownershipStatus: 'unclaimed',
          acquisition: { source: 'supplier_bot' },
        },
      ]);
      const fullServices = await db.read('packages', strict);
      const services = await db.readAdminReportFields('platformServices');
      expect(services).toEqual(projectReportRows('platformServices', fullServices));
      expect(services.map(isActiveAdminService)).toEqual(fullServices.map(isActiveAdminService));
      // The compact Overview receives no moderation records. Check real adapter parity
      // using synthetic held, decided, and non-pending entries.
      const { getOverviewQueueCounts } = require('../../services/adminOverviewCounts.service');
      const queueRows = Array.from({ length: 1000 }, (_, i) => ({
        id: `queue-fixture-${i}`,
        status: i % 2 === 0 ? 'pending' : 'approved',
        flagged: i % 2 === 0,
        approved: i % 3 === 0,
        rejected: i % 5 === 0,
        verified: i % 2 === 0,
        verificationStatus: i % 3 === 0 ? 'pending' : 'rejected',
        irrelevantFixtureBody: 'x'.repeat(768),
      }));
      for (const collection of ['photos', 'reviews', 'reports', 'suppliers']) {
        expect(await db.write(collection, queueRows)).toBe(true);
      }
      const original = {
        photos: queueRows.filter(row => row.status === 'pending' && !row.approved && !row.rejected)
          .length,
        reviews: queueRows.filter(row => row.flagged && !row.approved && !row.rejected).length,
        reports: queueRows.filter(row => row.status === 'pending').length,
        suppliers: queueRows.filter(row => !row.verified && row.verificationStatus === 'pending')
          .length,
      };
      const compact = await getOverviewQueueCounts(db);
      expect(compact).toEqual(original);
      const oldResponseBytes = Buffer.byteLength(
        JSON.stringify({
          photos: queueRows.filter(row => row.status === 'pending'),
          reviews: queueRows.filter(row => row.flagged && !row.approved),
          reports: { count: original.reports },
          suppliers: queueRows
            .filter(row => !row.verified && row.verificationStatus === 'pending')
            .map(({ id, verificationStatus }) => ({ id, verificationStatus })),
        })
      );
      const compactResponseBytes = Buffer.byteLength(JSON.stringify({ counts: compact }));
      expect(compactResponseBytes).toBeLessThan(oldResponseBytes / 100);
      console.info(
        'SYNTHETIC_OVERVIEW_QUEUE_COUNTS',
        JSON.stringify({ original, oldResponseBytes, compactResponseBytes })
      );
      // Record payload size and sampled elapsed time; do not assert a timing SLA.
      console.info('SYNTHETIC_ADMIN_REPORT_PROJECTION', JSON.stringify(measurement));
      await db.write('users', [
        { id: 'fixture-expired', role: 'customer', fixtureExpiry: new Date('2000-01-01') },
        { id: 'fixture-current', email: 'fixture-current@example.invalid', role: 'supplier' },
      ]);
      await (
        await require('../../db').getCollection('users')
      ).createIndex({ fixtureExpiry: 1 }, { expireAfterSeconds: 0 });
      expect(await db.readAdminReportFields('platformUsers')).toEqual([{ role: 'supplier' }]);
    } finally {
      await require('../../db').close();
      try {
        await client.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await client.end();
      }
      if (previous === undefined) delete process.env.PGOPTIONS;
      else process.env.PGOPTIONS = previous;
    }
  },
  120000
);
