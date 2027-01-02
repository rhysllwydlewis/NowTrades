'use strict';

const acceptance = process.env.ADMIN_SEO_INGESTION_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../services/googleSearchConsole.service', () => ({
  isConfigured: jest.fn(() => true),
  fetchQueryPerformance: jest.fn(),
}));
jest.mock('../../services/googleAdsClient', () => ({
  isConfigured: jest.fn(() => true),
  generateKeywordIdeas: jest.fn(),
}));

acceptance(
  'synthetic SEO receipts reflect committed distinct rows and roll back failed replacement batches',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { Client } = require('pg');
    const schema = `seo_${require('node:crypto').randomUUID().replaceAll('-', '')}`;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    const previous = process.env.PGOPTIONS;
    const previousProperty = process.env.GOOGLE_SEARCH_CONSOLE_PROPERTY;
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    process.env.GOOGLE_SEARCH_CONSOLE_PROPERTY = 'sc-domain:fixture.invalid';
    const db = require('../../db-unified');
    const gsc = require('../../services/googleSearchConsole.service');
    const ads = require('../../services/googleAdsClient');
    const gscIngestion = require('../../services/gscIngestion.service');
    const csvImport = require('../../services/keywordCsvImport.service');
    const adsIngestion = require('../../services/keywordPlannerIngestion.service');
    const store = require('../../services/seoDataStore');
    const { COLLECTIONS } = require('../../models/SeoInsights');
    const strict = { throwOnError: true, requireCurrent: true };
    const dates = { startDate: '2026-12-01', endDate: '2026-12-28' };
    const scope = {
      property: process.env.GOOGLE_SEARCH_CONSOLE_PROPERTY,
      periodStart: dates.startDate,
      periodEnd: dates.endDate,
    };
    const query = (name, clicks) => ({
      query: name,
      clicks,
      impressions: 10,
      ctr: 0.1,
      position: 5,
    });
    try {
      await db.initializeDatabase();
      await db.insertOne(
        COLLECTIONS.seoQuerySnapshots,
        { id: 'foreign-scope', ...scope, property: 'sc-domain:other.invalid', query: 'fixture' },
        strict
      );
      gsc.fetchQueryPerformance.mockResolvedValueOnce([query('fixture old', 1)]);
      expect(await gscIngestion.runIngestion(dates)).toMatchObject({ rowsWritten: 1 });
      const baseline = await db.find(COLLECTIONS.seoQuerySnapshots, scope, strict);
      const success = await store.getIngestionStatus('gsc', strict);
      expect(success).toMatchObject({
        status: 'success',
        lastSuccessRowsWritten: 1,
        lastSuccessProperty: scope.property,
      });
      const insert = db.insertOne.bind(db);
      const fail = jest
        .spyOn(db, 'insertOne')
        .mockImplementation(async (collection, document, options) => {
          if (collection === COLLECTIONS.seoQuerySnapshots && document.query === 'fixture rejected')
            return null;
          return insert(collection, document, options);
        });
      try {
        gsc.fetchQueryPerformance.mockResolvedValueOnce([
          query('fixture new', 2),
          query('fixture rejected', 3),
        ]);
        await expect(gscIngestion.runIngestion(dates)).rejects.toThrow('could not be confirmed');
      } finally {
        fail.mockRestore();
      }
      expect(await db.find(COLLECTIONS.seoQuerySnapshots, scope, strict)).toEqual(baseline);
      expect(await store.getIngestionStatus('gsc', strict)).toMatchObject({
        status: 'error',
        lastSuccessAt: success.lastSuccessAt,
        lastSuccessRowsWritten: 1,
      });
      gsc.fetchQueryPerformance.mockResolvedValueOnce([
        query('fixture new', 2),
        query('Fixture New', 4),
      ]);
      expect(await gscIngestion.runIngestion(dates)).toMatchObject({ rowsWritten: 1 });
      expect(await db.find(COLLECTIONS.seoQuerySnapshots, scope, strict)).toEqual([
        expect.objectContaining({ query: 'fixture new', clicks: 4 }),
      ]);
      gsc.fetchQueryPerformance.mockResolvedValueOnce([]);
      expect(await gscIngestion.runIngestion(dates)).toMatchObject({ rowsWritten: 0 });
      expect(await db.find(COLLECTIONS.seoQuerySnapshots, scope, strict)).toEqual([]);
      expect(await store.getIngestionStatus('gsc', strict)).toMatchObject({
        status: 'success',
        lastSuccessRowsWritten: 0,
      });
      expect(
        await db.findOne(COLLECTIONS.seoQuerySnapshots, { id: 'foreign-scope' }, strict)
      ).toMatchObject({ property: 'sc-domain:other.invalid' });
      const csv = 'Keyword,Avg. monthly searches\nfixture cable,100\nFixture cable,200';
      expect(await csvImport.importCsv({ csvText: csv, importedBy: 'fixture' })).toMatchObject({
        rowsParsed: 2,
        rowsWritten: 1,
      });
      expect(await store.getIngestionStatus('keyword_csv', strict)).toMatchObject({
        status: 'success',
        lastSuccessRowsWritten: 1,
      });
      ads.generateKeywordIdeas
        .mockResolvedValueOnce([
          { keyword: 'fixture roofing', avgMonthlySearches: 100, competition: 'LOW' },
        ])
        .mockResolvedValue([]);
      expect(await adsIngestion.runIngestion({ triggeredBy: 'fixture' })).toMatchObject({
        rowsWritten: 1,
      });
      expect(await store.getIngestionStatus('keyword_planner_api', strict)).toMatchObject({
        status: 'success',
        lastSuccessRowsWritten: 1,
      });
    } finally {
      await require('../../db').close();
      try {
        await client.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await client.end();
      }
      if (previous === undefined) delete process.env.PGOPTIONS;
      else process.env.PGOPTIONS = previous;
      if (previousProperty === undefined) delete process.env.GOOGLE_SEARCH_CONSOLE_PROPERTY;
      else process.env.GOOGLE_SEARCH_CONSOLE_PROPERTY = previousProperty;
    }
  },
  60000
);
