'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('atomic email delivery event receipts on isolated PostgreSQL', async () => {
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
  const logs = require('../../services/emailLog.service');
  const suppression = require('../../services/emailSuppression.service');
  const id = randomUUID();
  const recipient = `${id}@example.invalid`;
  let log;
  try {
    await data.initializeDatabase();
    log = await logs.createAttempt({ to: recipient, subject: 'Synthetic fixture' });
    assert.ok(log.id);
    assert.equal(await logs.updateStatus(log.id, { status: 'sent', postmarkMessageId: id }), true);
    const open = {
      RecordType: 'Opened',
      MessageID: id,
      Recipient: recipient,
      ReceivedAt: '2026-01-01T11:00:00Z',
      Client: { Name: 'Fixture A' },
    };
    const delivery = {
      RecordType: 'Delivered',
      MessageID: id,
      Recipient: recipient,
      DeliveredAt: '2026-01-01T10:00:00Z',
    };
    const concurrent = await Promise.all([
      logs.appendWebhookEvent(open),
      logs.appendWebhookEvent({ ...open }),
      logs.appendWebhookEvent(delivery),
      logs.appendWebhookEvent({ ...open, Client: { Name: 'Fixture B' } }),
    ]);
    assert.equal(concurrent.filter(result => result.duplicate === true).length, 1);
    const stored = await logs.getLog(log.id);
    assert.equal(stored.status, 'opened');
    assert.equal(stored.lastEventAt, '2026-01-01T11:00:00.000Z');
    assert.equal(stored.events.filter(event => event.type === 'Opened').length, 2);
    assert.equal(stored.events.filter(event => event.type === 'Delivered').length, 1);
    assert.ok(stored.lastEventReceivedAt);
    assert.ok(stored.lastEventReceiptAt);
    const standalone = {
      RecordType: 'SubscriptionChanged',
      Recipient: recipient,
      ChangedAt: '2026-01-01T09:00:00Z',
      SuppressSending: false,
    };
    assert.equal((await logs.recordStandaloneEvent(standalone)).duplicate, false);
    assert.equal((await logs.recordStandaloneEvent(standalone)).duplicate, true);
    const rows = await data.find(
      'email_webhook_receipts',
      { recipient },
      { throwOnError: true, requireCurrent: true }
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].details.suppressSending, false);
    assert.equal(rows[0].timestamp, '2026-01-01T09:00:00.000Z');
    assert.ok(rows[0].lastReceivedAt);
    const subscriber = `subscriber-${id}`;
    await data.insertOne('newsletterSubscribers', {
      id: subscriber,
      email: recipient,
      status: 'active',
    });
    const unsub = { ...standalone, ChangedAt: '2026-01-01T09:05:00Z', SuppressSending: true };
    await logs.recordStandaloneEvent(unsub);
    const results = await Promise.all([
      suppression.applyWebhookSuppression(unsub),
      suppression.applyWebhookSuppression(unsub),
    ]);
    assert.equal(results.filter(result => result.newsletterUpdated === true).length, 1);
    const receiptId = `postmark:${logs.webhookEventKey(unsub)}`;
    assert.ok(
      (await data.findOne('email_webhook_receipts', { id: receiptId })).suppressionCompletedAt
    );
    const optedOut = await data.findOne('newsletterSubscribers', { id: subscriber });
    assert.equal(optedOut.status, 'unsubscribed');
    // Deliberate later enrollment must not be cancelled by exact redelivery.
    await data.updateOne(
      'newsletterSubscribers',
      { id: subscriber },
      { $set: { status: 'pending', confirmToken: 'synthetic-later-token' } },
      { throwOnError: true }
    );
    assert.equal((await logs.recordStandaloneEvent(unsub)).duplicate, true);
    assert.equal((await suppression.applyWebhookSuppression(unsub)).newsletterUpdated, false);
    const later = await data.findOne('newsletterSubscribers', { id: subscriber });
    assert.equal(later.status, 'pending');
    assert.equal(later.confirmToken, 'synthetic-later-token');
  } finally {
    if (log?.id) {
      await data.deleteOne('email_logs', { id: log.id }, { throwOnError: true });
    }
    await data.deleteMany('email_webhook_receipts', { recipient });
    await data.deleteMany('newsletterSubscribers', { email: recipient });
    await db.close();
  }
});
