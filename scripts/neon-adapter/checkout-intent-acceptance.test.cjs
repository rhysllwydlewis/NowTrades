'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('isolated PostgreSQL: competing checkout intent instances serialize one account; no provider traffic', async () => {
  if (
    process.env.NODE_ENV !== 'test' ||
    process.env.CI !== 'true' ||
    process.env.E2E_MODE !== 'full' ||
    process.env.NOWTRADES_LOCAL_ACCEPTANCE !== 'true'
  ) {
    throw Error('Requires explicit isolated local acceptance environment');
  }
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/nowtrades_e2e');
  const dbUnified = require('../../db-unified');
  const db = require('../../db');
  const {
    fixture,
    person,
    pro,
    plus,
  } = require('../../tests/helpers/subscription-checkout-intent-scenario.cjs');
  const {
    COLLECTION,
    recordCheckoutPayment,
  } = require('../../services/subscriptionCheckoutIntent');
  const user = person(`synthetic-checkout-intent-${randomUUID()}`);
  try {
    const fake = fixture(dbUnified);
    const customerId = 'cus_known_' + user.id;
    await dbUnified.insertOne(
      'users',
      { ...user, role: 'supplier', stripeCustomerId: customerId },
      { throwOnError: true }
    );
    fake.customers.set(customerId, { id: customerId, metadata: { userId: user.id } });
    await dbUnified.insertOne(
      'users',
      { id: user.id + '-duplicate', role: 'supplier', stripeCustomerId: customerId },
      { throwOnError: true }
    );
    await assert.rejects(
      fake.start(user, pro),
      error => error.code === 'CHECKOUT_STATUS_UNAVAILABLE'
    );
    assert.equal(fake.sessionRows.size, 0);
    await dbUnified.deleteOne('users', { id: user.id + '-duplicate' }, { throwOnError: true });
    const blocked = await fake.service.summary(user.id);
    await fake.service.cancel({
      userId: user.id,
      attemptId: blocked.attemptId,
      stripe: fake.stripe,
    });
    const outcomes = await Promise.allSettled([
      fake.start(user, pro, undefined, fake.service),
      fake.start(user, plus, undefined, fake.secondService),
    ]);
    const winner = outcomes.find(row => row.status === 'fulfilled');
    assert(winner);
    assert.equal(outcomes.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal(
      outcomes.find(row => row.status === 'rejected').reason.code,
      'CHECKOUT_IN_PROGRESS'
    );
    assert.equal(fake.sessionRows.size, 1);
    assert.equal(winner.value.session.customer, customerId);
    assert.equal(fake.customers.size, 1);
    const summary = await fake.secondService.summary(user.id);
    const selection = summary.planId === 'pro' ? pro : plus;
    const resumed = await fake.start(user, selection, undefined, fake.secondService);
    assert.equal(resumed.session.id, winner.value.session.id);
    await Promise.all([
      recordCheckoutPayment(user.id, resumed.session, selection),
      recordCheckoutPayment(user.id, resumed.session, selection),
    ]);
    assert.equal(
      (await dbUnified.find('payments', { userId: user.id }, { throwOnError: true })).length,
      1
    );
    await fake.secondService.cancel({
      userId: user.id,
      attemptId: summary.attemptId,
      stripe: fake.stripe,
    });
    assert.equal(await fake.service.summary(user.id), null);
  } finally {
    await dbUnified.deleteOne(
      COLLECTION,
      { _id: `subscription-checkout:${user.id}`, userId: user.id },
      { throwOnError: true }
    );
    for (const id of [user.id, user.id + '-duplicate']) {
      await dbUnified.deleteOne('users', { id }, { throwOnError: true });
    }
    await dbUnified.deleteMany('payments', { userId: user.id }, { throwOnError: true });
    await db.close();
  }
});
