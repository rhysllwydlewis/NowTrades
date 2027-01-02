'use strict';

const acceptance = process.env.ADMIN_REPORT_PROJECTION_TEST_POSTGRES === '1' ? test : test.skip;
acceptance(
  'service editor window uses the fixed projection and preserves ordered current scope in isolated PostgreSQL',
  async () => {
    const uri = new URL(process.env.DATABASE_URL);
    expect(uri.hostname).toBe('127.0.0.1');
    expect(uri.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { Client } = require('pg');
    const schema = `editor_${require('node:crypto').randomUUID().replaceAll('-', '')}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    const previous = process.env.PGOPTIONS;
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const db = require('../../db-unified');
    const { readServiceEditorWindow } = require('../../services/adminServiceEditorWindow.service');
    const { projectReportRows } = require('../../utils/adminReportFields');
    const { isActiveAdminService } = require('../../services/adminDashboardMetrics.service');
    try {
      await db.initializeDatabase();
      const rows = Array.from({ length: 2503 }, (_, i) => ({
        id: `fixture-${2503 - i}`,
        title: i % 7 === 0 ? 'Welsh ŵ İ fixture' : `Synthetic service ${i}`,
        description: 'Synthetic description',
        supplierId: i % 3 === 0 ? 'trade-a' : 'trade-b',
        supplier_id: i % 3 === 1 ? 'trade-a' : undefined,
        approved: i % 5 !== 0,
        isTest: i % 9 === 0,
        status: i % 11 === 0 ? 'paused' : 'approved',
        acquisition: { source: 'fixture', unrelated: 'x' },
        privateFixture: 'x'.repeat(1024),
      }));
      await expect(db.write('packages', rows)).resolves.toBe(true);
      const full = await db.read('packages', { throwOnError: true, requireCurrent: true });
      const projected = await db.readAdminReportFields('serviceEditor');
      expect(projected).toEqual(projectReportRows('serviceEditor', full));
      const wholeBytes = Buffer.byteLength(JSON.stringify(full));
      const projectionBytes = Buffer.byteLength(JSON.stringify(projected));
      expect(projectionBytes).toBeLessThan(wholeBytes / 4);
      const first = await readServiceEditorWindow(db, { selected: rows.at(-1).id });
      expect(first.total).toBe(rows.length);
      expect(first.baseTotal).toBe(rows.length);
      expect(first.pages).toBe(51);
      expect(first.items.map(row => row.id)).toEqual(rows.slice(0, 50).map(row => row.id));
      expect(first.selected.id).toBe(rows.at(-1).id);
      expect(first.selected).not.toHaveProperty('privateFixture');
      const last = await readServiceEditorWindow(db, { page: '999', snapshot: first.snapshot });
      expect(last.restarted).toBe(false);
      expect(last.page).toBe(51);
      expect(last.items.map(row => row.id)).toEqual(rows.slice(2500).map(row => row.id));
      const expected = rows
        .filter(isActiveAdminService)
        .filter(
          row =>
            row.supplierId === 'trade-a' && !row.isTest && row.title.toLowerCase().includes('ŵ')
        );
      const filtered = await readServiceEditorWindow(db, {
        state: 'active',
        supplier: 'trade-a',
        filter: 'real',
        search: 'ŵ',
      });
      expect(filtered.total).toBe(expected.length);
      expect(filtered.items.map(row => row.id)).toEqual(expected.slice(0, 50).map(row => row.id));
      const responseBytes = Buffer.byteLength(JSON.stringify(first));
      expect(responseBytes).toBeLessThan(wholeBytes / 20);
      console.info(
        'SYNTHETIC_SERVICE_EDITOR_WINDOW',
        JSON.stringify({
          rows: rows.length,
          wholeBytes,
          projectionBytes,
          firstResponseBytes: responseBytes,
        })
      );
    } finally {
      await require('../../db').close();
      try {
        await client.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await client.end();
      }
      if (previous === undefined) {
        delete process.env.PGOPTIONS;
      } else {
        process.env.PGOPTIONS = previous;
      }
    }
  },
  120000
);
