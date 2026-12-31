'use strict';

jest.mock('../../db-unified', () => {
  const rows = [];
  const receipts = [];
  let transaction = Promise.resolve();
  return {
    __receipts: receipts,
    withTransaction: jest.fn(work => {
      const next = transaction.then(work);
      transaction = next.catch(() => {});
      return next;
    }),
    insertIfAbsent: jest.fn(async (_collection, filter, doc) => {
      const existing = receipts.find(item => item.id === filter.id);
      if (existing) {
        return { inserted: false, document: existing };
      }
      receipts.push(doc);
      return { inserted: true, document: doc };
    }),
    __rows: rows,
    uid: jest.fn(prefix => `${prefix}-${rows.length + 1}`),
    insertOne: jest.fn(async (_collection, doc) => {
      rows.push(doc);
      return doc;
    }),
    updateOne: jest.fn(async (_collection, id, updates) => {
      const row = (_collection === 'email_webhook_receipts' ? receipts : rows).find(
        item => item.id === id || (id && id.id && item.id === id.id)
      );
      if (!row) {
        return false;
      }
      Object.assign(row, updates.$set || updates);
      return true;
    }),
    read: jest.fn(async () => rows),
    findOne: jest.fn(
      async (collection, filter) =>
        (collection === 'email_webhook_receipts' ? receipts : rows).find(item =>
          Object.keys(filter).every(k => item[k] === filter[k])
        ) || null
    ),
    findWithOptions: jest.fn(async (_collection, filter, options) => {
      let result = rows.filter(item =>
        Object.keys(filter).every(key => {
          const expected = filter[key];
          const actual = item[key];
          if (expected && expected.$regex) {
            return new RegExp(expected.$regex, expected.$options || '').test(actual);
          }
          return actual === expected;
        })
      );
      result = result.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return result.slice(options.skip, options.skip + options.limit);
    }),
    count: jest.fn(
      async (_collection, filter) =>
        rows.filter(item =>
          Object.keys(filter).every(key => {
            const expected = filter[key];
            const actual = item[key];
            if (expected && expected.$regex) {
              return new RegExp(expected.$regex, expected.$options || '').test(actual);
            }
            return actual === expected;
          })
        ).length
    ),
    // Minimal stand-in for db-unified's real aggregate()/processLocalAggregation,
    // covering only the $match/$group/$sort/$limit/$project stages
    // emailLog.service's getSummary() actually issues.
    aggregate: jest.fn(async (_collection, pipeline) => {
      const matchesValue = (actual, expected) => {
        if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
          return Object.entries(expected).every(([op, operand]) => {
            switch (op) {
              case '$gte':
                return actual >= operand;
              case '$ne':
                return actual !== operand;
              case '$exists':
                return (actual !== undefined) === operand;
              case '$nin':
                return !operand.includes(actual);
              default:
                return true;
            }
          });
        }
        return actual === expected;
      };
      let result = [...(_collection === 'email_webhook_receipts' ? receipts : rows)];
      for (const stage of pipeline) {
        const [stageType] = Object.keys(stage);
        if (stageType === '$match') {
          const filter = stage.$match;
          result = result.filter(item =>
            Object.keys(filter).every(key => matchesValue(item[key], filter[key]))
          );
        } else if (stageType === '$count') {
          result = [{ [stage.$count]: result.length }];
        } else if (stageType === '$group') {
          const { _id: idExpr, ...accs } = stage.$group;
          const groups = new Map();
          for (const item of result) {
            const key = idExpr.startsWith('$') ? item[idExpr.slice(1)] : idExpr;
            if (!groups.has(key)) {
              groups.set(key, []);
            }
            groups.get(key).push(item);
          }
          result = Array.from(groups.entries()).map(([key, items]) => {
            const grouped = { _id: key };
            for (const [field, accExpr] of Object.entries(accs)) {
              const [op] = Object.keys(accExpr);
              grouped[field] = op === '$sum' ? items.length : null;
            }
            return grouped;
          });
        } else if (stageType === '$sort') {
          const [[field, direction]] = Object.entries(stage.$sort);
          result = [...result].sort((a, b) =>
            a[field] < b[field] ? -direction : a[field] > b[field] ? direction : 0
          );
        } else if (stageType === '$limit') {
          result = result.slice(0, stage.$limit);
        } else if (stageType === '$project') {
          const fields = Object.keys(stage.$project);
          result = result.map(item => {
            const projected = {};
            for (const field of fields) {
              projected[field] = item[field];
            }
            return projected;
          });
        }
      }
      return result;
    }),
  };
});

const dbUnified = require('../../db-unified');
const emailLogService = require('../../services/emailLog.service');

describe('emailLog.service', () => {
  beforeEach(() => {
    dbUnified.__rows.length = 0;
    dbUnified.__receipts.length = 0;
    jest.clearAllMocks();
  });

  test('creates metadata-only attempted email logs without bodies or sensitive template data', async () => {
    const log = await emailLogService.createAttempt({
      to: 'person@example.com',
      from: 'noreply@example.com',
      subject: 'Reset your password',
      template: 'password-reset',
      html: '<a href="https://example.com/reset?token=secret">Reset</a>',
      text: 'Reset using https://example.com/reset?token=secret',
      templateData: {
        title: 'Password reset',
        resetLink: 'https://example.com/reset?token=secret',
        verificationToken: 'secret',
        bodyHtml: '<p>Private</p>',
      },
      messageStream: 'password-reset',
      tags: ['password-reset'],
    });

    expect(log).toMatchObject({
      to: 'person@example.com',
      status: 'attempted',
      template: 'password-reset',
      messageStream: 'password-reset',
    });
    expect(log).not.toHaveProperty('html');
    expect(log).not.toHaveProperty('text');
    expect(JSON.stringify(log)).not.toContain('token=secret');
    expect(JSON.stringify(log)).not.toContain('verificationToken');
    expect(log.templateDataSummary).toEqual({ title: 'Password reset' });
  });

  test('lists logs newest first with status filtering and capped limits', async () => {
    await emailLogService.createAttempt({
      to: 'old@example.com',
      subject: 'Old',
      template: 'welcome',
    });
    dbUnified.__rows[0].createdAt = '2026-01-01T00:00:00.000Z';
    await emailLogService.createAttempt({
      to: 'new@example.com',
      subject: 'New',
      template: 'marketing',
    });
    dbUnified.__rows[1].createdAt = '2026-02-01T00:00:00.000Z';
    await emailLogService.updateStatus(dbUnified.__rows[1].id, { status: 'failed' });

    const result = await emailLogService.listLogs({ status: 'failed', limit: '999' });

    expect(result.pagination.limit).toBe(100);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].to).toBe('new@example.com');
    expect(result.items[0]).not.toHaveProperty('events');
  });

  test('webhook appends Delivered and Bounced events to matching MessageID', async () => {
    const log = await emailLogService.createAttempt({ to: 'person@example.com', subject: 'Hello' });
    await emailLogService.updateStatus(log.id, { postmarkMessageId: 'pm-123', status: 'sent' });

    await emailLogService.appendWebhookEvent({
      RecordType: 'Delivered',
      MessageID: 'pm-123',
      Recipient: 'person@example.com',
      DeliveredAt: '2026-03-01T10:00:00Z',
    });
    await emailLogService.appendWebhookEvent({
      RecordType: 'Bounced',
      MessageID: 'pm-123',
      Recipient: 'person@example.com',
      BouncedAt: '2026-03-01T10:05:00Z',
      Description: 'Mailbox unavailable',
    });

    const detail = await emailLogService.getLog(log.id);
    expect(detail.status).toBe('bounced');
    expect(detail.events.map(event => event.type)).toEqual(['Attempted', 'Delivered', 'Bounced']);
    expect(detail.lastEventAt).toBe('2026-03-01T10:05:00.000Z');
  });

  test('late delivery preserves engagement, atomic concurrent events and duplicate identity', async () => {
    const log = await emailLogService.createAttempt({ to: 'fixture@example.test' });
    await emailLogService.updateStatus(log.id, {
      status: 'sent',
      postmarkMessageId: 'fixture-message',
    });
    const open = {
      RecordType: 'Opened',
      MessageID: 'fixture-message',
      ReceivedAt: '2026-01-01T11:00:00Z',
      Client: { Name: 'Fixture reader' },
    };
    const delivery = {
      RecordType: 'Delivered',
      MessageID: 'fixture-message',
      DeliveredAt: '2026-01-01T10:00:00Z',
    };
    await Promise.all([
      emailLogService.appendWebhookEvent(open),
      emailLogService.appendWebhookEvent(delivery),
    ]);
    const retry = await emailLogService.appendWebhookEvent({ ...delivery });
    expect(retry).toMatchObject({ recorded: true, duplicate: true });
    await emailLogService.appendWebhookEvent({
      ...open,
      Client: { Name: 'Distinct fixture reader' },
    });
    const detail = await emailLogService.getLog(log.id);
    expect(detail).toMatchObject({
      status: 'opened',
      lastEventType: 'Opened',
      lastEventAt: '2026-01-01T11:00:00.000Z',
    });
    expect(detail.events.filter(event => event.type === 'Opened')).toHaveLength(2);
    expect(detail.events.filter(event => event.type === 'Delivered')).toHaveLength(1);
    expect(detail.events[1].receivedAt).toBeDefined();
  });

  test('failed event persistence cannot acknowledge; a later retry records once', async () => {
    const log = await emailLogService.createAttempt({ to: 'fixture@example.test' });
    await emailLogService.updateStatus(log.id, {
      status: 'sent',
      postmarkMessageId: 'fixture-message',
    });
    const event = {
      RecordType: 'Delivered',
      MessageID: 'fixture-message',
      DeliveredAt: '2026-01-01T10:00:00Z',
    };
    dbUnified.updateOne.mockResolvedValueOnce(false);
    await expect(emailLogService.appendWebhookEvent(event)).rejects.toThrow(
      'could not be recorded'
    );
    expect((await emailLogService.getLog(log.id)).status).toBe('sent');
    await expect(emailLogService.appendWebhookEvent(event)).resolves.toMatchObject({
      recorded: true,
    });
    expect(
      (await emailLogService.getLog(log.id)).events.filter(item => item.type === 'Delivered')
    ).toHaveLength(1);
  });

  test('standalone opt-in/suppression change stores provider ChangedAt and actual receipt separately', async () => {
    const event = {
      RecordType: 'SubscriptionChanged',
      Recipient: 'fixture@example.test',
      SuppressSending: false,
      ChangedAt: '2026-01-01T10:00:00Z',
    };
    await expect(emailLogService.recordStandaloneEvent(event)).resolves.toMatchObject({
      recorded: true,
    });
    await expect(emailLogService.recordStandaloneEvent(event)).resolves.toMatchObject({
      recorded: true,
      duplicate: true,
    });
    expect(dbUnified.__receipts).toHaveLength(1);
    expect(dbUnified.__receipts[0]).toMatchObject({
      timestamp: '2026-01-01T10:00:00.000Z',
      details: { suppressSending: false },
    });
    expect((await emailLogService.getSummary()).lastWebhookAt).toBe(
      dbUnified.__receipts[0].lastReceivedAt
    );
  });

  test('invalid webhook timestamps fall back safely', async () => {
    const log = await emailLogService.createAttempt({ to: 'person@example.com', subject: 'Hello' });
    await emailLogService.updateStatus(log.id, {
      postmarkMessageId: 'pm-invalid-date',
      status: 'sent',
    });

    await expect(
      emailLogService.appendWebhookEvent({
        RecordType: 'Opened',
        MessageID: 'pm-invalid-date',
        ReceivedAt: 'not-a-date',
      })
    ).resolves.toMatchObject({ matched: true, id: log.id });

    const detail = await emailLogService.getLog(log.id);
    expect(detail.events[1].timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(detail.events[1].timestampSource).toBe('receipt');
    expect(detail.lastEventTimeSource).toBe('receipt');
    expect(detail.statusEventTimeSource).toBe('receipt');
    await emailLogService.appendWebhookEvent({
      RecordType: 'LinkClicked',
      MessageID: 'pm-invalid-date',
    });
    const missing = await emailLogService.getLog(log.id);
    expect(missing.events.at(-1)).toMatchObject({
      timestampSource: 'receipt',
      timestamp: missing.events.at(-1).receivedAt,
    });
  });

  test('last receipt is monotonic when an earlier received event commits last', async () => {
    const log = await emailLogService.createAttempt({ to: 'fixture@example.invalid' });
    await emailLogService.updateStatus(log.id, {
      status: 'sent',
      postmarkMessageId: 'fixture-order',
    });
    let release;
    dbUnified.withTransaction.mockImplementationOnce(async work => {
      await new Promise(resolve => {
        release = resolve;
      });
      return work();
    });
    const earlier = emailLogService.appendWebhookEvent({
      RecordType: 'Delivered',
      MessageID: 'fixture-order',
      DeliveredAt: '2026-01-01T10:00:00Z',
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    await emailLogService.appendWebhookEvent({
      RecordType: 'Opened',
      MessageID: 'fixture-order',
      ReceivedAt: '2026-01-01T11:00:00Z',
    });
    const latest = (await emailLogService.getLog(log.id)).lastEventReceivedAt;
    release();
    await earlier;
    const stored = await emailLogService.getLog(log.id);
    expect(stored.lastEventReceivedAt).toBe(latest);
    expect(stored.events.at(-1).receivedAt < latest).toBe(true);
  });

  test('unknown MessageID webhook does not crash', async () => {
    await expect(
      emailLogService.appendWebhookEvent({ RecordType: 'Opened', MessageID: 'missing' })
    ).resolves.toEqual({ matched: false, reason: 'unknown_message_id' });
  });

  test('historical outbox or uncertain logs never count as accepted provider sends', async () => {
    const old = await emailLogService.createAttempt({ to: 'fixture@example.test' });
    await emailLogService.updateStatus(old.id, {
      provider: 'outbox',
      status: 'sent',
      postmarkMessageId: 'outbox-fixture',
      sentAt: '2026-01-01',
    });
    const unknown = await emailLogService.createAttempt({ to: 'unknown@example.test' });
    await emailLogService.updateStatus(unknown.id, {
      provider: 'postmark',
      status: 'sent',
      postmarkMessageId: null,
    });
    const accepted = await emailLogService.createAttempt({ to: 'accepted@example.test' });
    await emailLogService.updateStatus(accepted.id, {
      status: 'sent',
      postmarkMessageId: 'fixture-provider',
    });
    expect(await emailLogService.getLog(old.id)).toMatchObject({
      status: 'outbox',
      sentAt: null,
      postmarkMessageId: null,
    });
    expect(await emailLogService.getLog(unknown.id)).toMatchObject({ status: 'unknown' });
    const result = await emailLogService.getSummary();
    expect(result.summary).toMatchObject({ sent: 1, delivered: 0, outbox: 1, unknown: 1 });
  });

  test('getSummary aggregates status counts and bounce/complaint rates instead of scanning in JS', async () => {
    const sent = await emailLogService.createAttempt({ to: 'a@example.com', subject: 'A' });
    await emailLogService.updateStatus(sent.id, { status: 'sent', postmarkMessageId: 'pm-a' });

    const bounced = await emailLogService.createAttempt({ to: 'b@example.com', subject: 'B' });
    await emailLogService.updateStatus(bounced.id, {
      status: 'bounced',
      postmarkMessageId: 'pm-b',
    });
    await emailLogService.appendWebhookEvent({
      RecordType: 'Bounced',
      MessageID: 'pm-b',
      BouncedAt: '2026-03-01T10:05:00Z',
    });

    const complained = await emailLogService.createAttempt({ to: 'c@example.com', subject: 'C' });
    await emailLogService.updateStatus(complained.id, { status: 'complained' });

    const result = await emailLogService.getSummary();

    expect(result.summary.sent).toBe(1);
    expect(result.summary.bounced).toBe(1);
    expect(result.summary.complained).toBe(1);
    expect(result.total).toBe(3);
    expect(result.bounceRate).toBeCloseTo(33.33, 1);
    expect(result.complaintRate).toBeCloseTo(33.33, 1);
    expect(result.lastWebhookAt).toBe(
      dbUnified.__rows.find(item => item.id === bounced.id).events.at(-1).receivedAt
    );
  });
});
