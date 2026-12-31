'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('enquiry state uses confirmed revisions on isolated PostgreSQL', async () => {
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
  const { editEnquiry } = require('../../services/adminEnquiryState.service');
  const strict = { throwOnError: true, requireCurrent: true };
  const id = `enquiry-fixture-${randomUUID()}`;
  const collections = ['contact_enquiries', 'external_contacts'];
  try {
    await data.initializeDatabase();
    assert.equal(data.getDatabaseType(), 'mongodb'); // PostgreSQL compatibility interface
    for (const collection of collections) {
      await data.insertOne(
        collection,
        { id, status: 'new', message: 'Synthetic fixture only' },
        strict
      );
      const unchanged = await editEnquiry(collection, id, { status: 'new' }, null);
      assert.equal(unchanged.changed, false);
      const statuses =
        collection === 'contact_enquiries'
          ? ['in_progress', 'resolved']
          : ['in_review', 'archived'];
      const concurrent = await Promise.all(
        statuses.map(status => editEnquiry(collection, id, { status }, null))
      );
      assert.equal(concurrent.filter(result => result.changed === true).length, 1);
      assert.equal(concurrent.filter(result => result.status === 409).length, 1);
      const stored = await data.findOne(collection, { id }, strict);
      assert.ok(statuses.includes(stored.status));
      assert.ok(stored.updatedAt);
      assert.equal(stored.message, 'Synthetic fixture only');
      assert.equal(
        await data.updateOne(collection, { id }, { $set: { status: 'new' } }, strict),
        true
      );
      const revised = await editEnquiry(collection, id, { status: statuses[1] }, stored.updatedAt);
      assert.equal(revised.changed, true);
      assert.ok(revised.row.updatedAt > stored.updatedAt);
    }
  } finally {
    for (const collection of collections) {
      await data.deleteOne(collection, { id }, { throwOnError: true });
    }
    await db.close();
  }
});
