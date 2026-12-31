'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('synthetic admin issuance and receipt are durable before inert provider handoff', async () => {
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
  const { issueAdminPasswordReset } = require('../../services/adminPasswordResetReceipt.service');
  const strict = { throwOnError: true, requireCurrent: true };
  const ids = [
    `fixture-reset-${randomUUID()}`,
    `fixture-reset-${randomUUID()}`,
    `fixture-reset-${randomUUID()}`,
  ];
  let attempts = 0;
  let failIssue = true;
  let failFinal = false;
  let release, started;
  const providerStarted = new Promise(resolve => {
    started = resolve;
  });
  const options = (userId, requestId, forced = false) => ({
    userId,
    actorId: 'synthetic-staff',
    requestId,
    forced,
    generateToken: () => `fixture-placeholder-${requestId}`,
    auditIssued: async receipt =>
      failIssue
        ? false
        : data.insertOne(
            'audit_logs',
            { id: randomUUID(), targetId: receipt.userId, action: 'fixture_reset_issued' },
            strict
          ),
    auditDelivery: async receipt =>
      failFinal
        ? false
        : data.insertOne(
            'audit_logs',
            {
              id: randomUUID(),
              targetId: receipt.userId,
              action: 'fixture_reset_receipt',
              emailStatus: receipt.deliveryStatus,
            },
            strict
          ),
    send: async (user, token) => {
      attempts++;
      const current = await data.findOne('users', { id: user.id }, strict);
      assert.equal(current.resetToken, token);
      if (attempts === 1) {
        started();
        await new Promise(resolve => {
          release = resolve;
        });
      }
      return { provider: 'postmark', PostmarkMessageID: 'synthetic-provider-evidence' };
    },
  });
  try {
    await data.initializeDatabase();
    for (const id of ids) {
      await data.insertOne(
        'users',
        { id, email: `${id}@example.invalid`, role: 'customer' },
        strict
      );
    }
    const requestId = randomUUID();
    await assert.rejects(
      issueAdminPasswordReset(options(ids[0], requestId)),
      /audit could not be saved/
    );
    assert.equal(attempts, 0);
    assert.equal((await data.findOne('users', { id: ids[0] }, strict)).resetToken, undefined);
    failIssue = false;
    const first = issueAdminPasswordReset(options(ids[0], requestId));
    await providerStarted;
    const repeat = await issueAdminPasswordReset(options(ids[0], requestId));
    assert.equal(repeat.response.duplicate, true);
    assert.equal(repeat.response.emailStatus, 'unknown');
    assert.equal((await issueAdminPasswordReset(options(ids[0], randomUUID()))).status, 409);
    release();
    const confirmed = await first;
    assert.equal(confirmed.response.success, true);
    assert.equal(confirmed.response.issuanceCurrent, true);
    assert.equal(confirmed.response.emailStatus, 'accepted');
    assert.equal(
      (await issueAdminPasswordReset(options(ids[0], requestId))).response.duplicate,
      true
    );
    assert.equal(attempts, 1);
    const audits = await data.find('audit_logs', { targetId: ids[0] }, strict);
    assert.equal(audits.length, 2);
    failFinal = true;
    const secondId = randomUUID();
    const unconfirmed = await issueAdminPasswordReset(options(ids[1], secondId, true));
    assert.equal(unconfirmed.response.emailStatus, 'unknown');
    assert.equal(unconfirmed.response.receiptRecorded, false);
    assert.equal(
      (await data.findOne('users', { id: ids[1] }, strict)).passwordResetRequired,
      undefined
    );
    assert.equal(
      (await issueAdminPasswordReset(options(ids[1], secondId, true))).response.duplicate,
      true
    );
    assert.equal(attempts, 2);
    assert.equal((await data.find('audit_logs', { targetId: ids[1] }, strict)).length, 1);
    failFinal = false;
    const prior = {
      resetToken: 'fixture-placeholder-prior',
      resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    };
    await data.updateOne('users', { id: ids[2] }, { $set: prior }, strict);
    const outbox = await issueAdminPasswordReset({
      ...options(ids[2], randomUUID()),
      send: async () => ({ provider: 'outbox', outboxSaved: true }),
    });
    assert.equal(outbox.response.success, false);
    assert.equal(outbox.response.previousIssuanceDisposition, 'restored');
    const restored = await data.findOne('users', { id: ids[2] }, strict);
    assert.equal(restored.resetToken, prior.resetToken);
    assert.equal(restored.resetTokenExpiresAt, prior.resetTokenExpiresAt);
    assert.equal(
      JSON.stringify(
        await data.find('admin_password_reset_receipts', { userId: ids[2] }, strict)
      ).includes(prior.resetToken),
      false
    );
  } finally {
    for (const id of ids) {
      await data.deleteMany('audit_logs', { targetId: id });
      await data.deleteMany('admin_password_reset_receipts', { userId: id });
      await data.deleteOne('users', { id }, strict);
    }
    await db.close();
  }
});
