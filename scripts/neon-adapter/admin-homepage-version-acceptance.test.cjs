'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('independent stale homepage drafts survive on transactional PostgreSQL', async () => {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.E2E_MODE, 'full');
  assert.equal(process.env.CI, 'true');
  assert.equal(process.env.NOWTRADES_LOCAL_ACCEPTANCE, 'true');
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/nowtrades_e2e');
  assert.equal(require('./config')().localAcceptance, true);
  const driver = require('../../db'),
    db = require('../../db-unified');
  const {
    changeHomepageSettings,
    mergeReviewedSettings,
  } = require('../../services/adminHomepageSettings.service');
  const { buildHomepageManager, updateHomepageVersion } = require('../../utils/homepage-manager');
  try {
    await db.initializeDatabase();
    assert.equal(db.getDatabaseType(), 'mongodb');
    const initial = await db.read('settings', { requireCurrent: true });
    const reviewed = buildHomepageManager(initial).versions.v2.settings;
    const submit = desired =>
      changeHomepageSettings(current => {
        const live = buildHomepageManager(current).versions.v2.settings;
        return updateHomepageVersion(
          current,
          'v2',
          mergeReviewedSettings({ settings: desired, reviewedSettings: reviewed }, live),
          {}
        );
      });
    const firstRevision = randomUUID(),
      secondRevision = randomUUID();
    await Promise.all([
      submit({ ...reviewed, layout: { ...reviewed.layout, fixtureA: firstRevision } }),
      submit({ ...reviewed, layout: { ...reviewed.layout, fixtureB: secondRevision } }),
    ]);
    const snapshot = await db.read('settings', { requireCurrent: true });
    assert.deepEqual(snapshot.homepageManager.versions.v2.settings.layout, {
      ...reviewed.layout,
      fixtureA: firstRevision,
      fixtureB: secondRevision,
    });
    await assert.rejects(
      submit({ ...reviewed, layout: { ...reviewed.layout, fixtureB: 'different' } }),
      { status: 409 }
    );
    assert.deepEqual(await db.read('settings', { requireCurrent: true }), snapshot);
  } finally {
    await driver.close();
  }
});
