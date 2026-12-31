'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('durable campaign claims and evidence reconciliation on isolated PostgreSQL', async () => {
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
  const { runCampaign, getRun, COLLECTION } = require('../../services/campaignRun.service');
  const strict = { throwOnError: true, requireCurrent: true };
  const id = `fixture-${randomUUID()}`;
  const logId = `fixture-log-${randomUUID()}`;
  const revokedRun = `fixture-revoked-${randomUUID()}`;
  const actor = 'fixture-admin';
  const config = { audience: 'both', subject: 'Synthetic only' };
  const people = [{ email: 'one@example.invalid' }, { email: 'two@example.invalid' }];
  const dispatched = [];
  let releaseDispatch;
  let startedDispatch;
  const gate = new Promise(resolve => {
    releaseDispatch = resolve;
  });
  const started = new Promise(resolve => {
    startedDispatch = resolve;
  });
  const collect = async () => people;
  const dispatch = async (_config, recipient, tag) => {
    dispatched.push(recipient.email);
    startedDispatch();
    await gate;
    // Pure fixture: no provider libraries or real delivery calls.
    await data.insertOne(
      'email_logs',
      {
        id: logId + people.indexOf(recipient),
        tags: ['campaign', tag],
        provider: 'postmark',
        status: 'sent',
        postmarkMessageId: 'fixture-message',
      },
      strict
    );
    return { provider: 'postmark', PostmarkMessageID: 'fixture-message' };
  };
  const call = () => runCampaign({ id, actor, config, collect, dispatch });
  const originalUpdate = data.updateOne;
  let rejectSettlement = true;
  try {
    await data.initializeDatabase();
    assert.equal(data.getDatabaseType(), 'mongodb');
    data.updateOne = async (name, filter, update, options) => {
      if (
        name === COLLECTION &&
        rejectSettlement &&
        update.$set.recipients.some(r => r.state === 'accepted')
      ) {
        rejectSettlement = false;
        return false;
      }
      return originalUpdate(name, filter, update, options);
    };
    const first = call();
    const settlement = assert.rejects(first, /progress could not be confirmed/);
    await started;
    const concurrent = await call();
    assert.equal(concurrent.unknown, 2);
    releaseDispatch();
    await settlement;
    assert.equal(dispatched.length, 2);
    assert.deepEqual(new Set(dispatched).size, 2);
    assert.equal((await getRun({ id, actor })).unknown, 2);
    const receipt = await call();
    assert.equal(receipt.accepted, 2);
    assert.equal(receipt.complete, true);
    assert.equal(dispatched.length, 2);
    assert.ok(
      !JSON.stringify(await data.findOne(COLLECTION, { id }, strict)).includes('@example.invalid')
    );
    let reads = 0;
    const revoked = await runCampaign({
      id: revokedRun,
      actor,
      config,
      collect: async () => (++reads <= 2 ? people : []),
      dispatch: async () => {
        throw new Error('A revoked recipient must not dispatch');
      },
    });
    assert.equal(revoked.suppressed, 2);
    assert.equal(revoked.unknown, 0);
    assert.equal(revoked.accepted, 0);
  } finally {
    data.updateOne = originalUpdate;
    await data.deleteOne(COLLECTION, { id }, strict);
    await data.deleteOne(COLLECTION, { id: revokedRun }, strict);
    for (const recipient of people) {
      await data.deleteOne('email_logs', { id: logId + people.indexOf(recipient) }, strict);
    }
    await db.close();
  }
});
