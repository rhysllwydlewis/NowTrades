'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('recurring settings pause and telemetry merge preserve confirmed current state', async () => {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.E2E_MODE, 'full');
  assert.equal(process.env.CI, 'true');
  assert.equal(process.env.NOWTRADES_LOCAL_ACCEPTANCE, 'true');
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/nowtrades_e2e');
  assert.equal(require('./config')().localAcceptance, true);
  const db = require('../../db');
  const data = require('../../db-unified');
  const {
    mutateAutomation,
    readAutomation,
  } = require('../../services/newsletterAutomationSettings');
  const strict = { throwOnError: true, requireCurrent: true };
  let before;
  try {
    await data.initializeDatabase();
    assert.equal(data.getDatabaseType(), 'mongodb');
    before = await data.read('settings', strict);
    await mutateAutomation(() => ({ enabled: true, subject: 'Synthetic local fixture' }));
    const paused = await mutateAutomation(current => ({ ...current, enabled: false }));
    assert.equal(paused.enabled, false);
    await Promise.all([
      mutateAutomation(current => ({ ...current, lastRunStats: { accepted: 0 } })),
      mutateAutomation(current => ({ ...current, subject: 'Edited synthetic fixture' })),
    ]);
    assert.deepEqual(await readAutomation(), {
      enabled: false,
      subject: 'Edited synthetic fixture',
      lastRunStats: { accepted: 0 },
    });
  } finally {
    if (before) {
      await data.write('settings', before);
    }
    await db.close();
  }
});
