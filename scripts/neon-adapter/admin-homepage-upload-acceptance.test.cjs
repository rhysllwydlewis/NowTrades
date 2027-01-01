'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
test('a concurrent library archive and stale assignment cannot both succeed on isolated PostgreSQL', async () => {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.E2E_MODE, 'full');
  assert.equal(process.env.CI, 'true');
  assert.equal(process.env.NOWTRADES_LOCAL_ACCEPTANCE, 'true');
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/nowtrades_e2e');
  assert.equal(require('./config')().localAcceptance, true);
  const file = 'synthetic-fixture.jpg',
    asset = `/uploads/homepage-collage/${file}`;
  // Metadata only. Do not touch the uploads directory or an actual asset.
  const catalog = require('../../services/homepageCollageCatalog');
  catalog.listCollageMedia = () => Promise.resolve([{ filename: file }]);
  const driver = require('../../db'),
    db = require('../../db-unified');
  const { changeHomepageSettings } = require('../../services/adminHomepageSettings.service');
  const {
    retireUpload,
    listAvailableUploads,
  } = require('../../services/homepageMediaIntegrity.service');
  try {
    await db.initializeDatabase();
    assert.equal(db.getDatabaseType(), 'mongodb');
    const results = await Promise.allSettled([
      retireUpload(file, { id: 'fixture-admin' }),
      changeHomepageSettings(s => ({ ...s, collageWidget: { uploadGallery: [asset] } })),
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
    const rows = await listAvailableUploads(),
      settings = await db.read('settings', { requireCurrent: true });
    if (results[0].status === 'fulfilled') {
      assert.deepEqual(rows, []);
      assert.ok(!settings.collageWidget?.uploadGallery?.includes(asset));
      assert.equal((await retireUpload(file, { id: 'fixture-admin' })).alreadyArchived, true);
    } else {
      assert.equal(rows[0].filename, file);
      assert.ok(settings.collageWidget.uploadGallery.includes(asset));
    }
  } finally {
    await driver.close();
  }
});
