'use strict';

/**
 * Supplier routes added in the dashboard follow-up: replying to a customer's enquiry
 * (POST /enquiries/:id/reply), the setup guide's saved progress (/guide-progress) and the category
 * check on verification submit. Runs the real routes and services over the in-memory database
 * double with a stand-in mailer.
 */

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

jest.mock('../../db-unified', () => {
  const store = require('../helpers/fake-db-unified');
  return {
    ...store,
    insertIfAbsent: jest.fn(async (name, filter, document) => {
      const collection = store.__store()[name];
      const matching = (row, query) =>
        Object.entries(query).every(([key, value]) => {
          if (key === '$or') {
            return value.some(condition => matching(row, condition));
          }
          if (value && typeof value === 'object' && '$exists' in value) {
            return Object.hasOwn(row, key) === value.$exists;
          }
          return row[key] === value;
        });
      const previous = collection.find(row => matching(row, filter));
      if (previous) {
        return { inserted: false, document: { ...previous } };
      }
      collection.push({ ...document });
      return { inserted: true, document };
    }),
  };
});

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, res, next) => {
    req.user = JSON.parse(req.headers['x-test-user']);
    next();
  },
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (req, res, next) => next() }));
jest.mock('../../middleware/rateLimits', () => ({
  writeLimiter: (req, res, next) => next(),
  apiLimiter: (req, res, next) => next(),
}));

const mockSendMail = jest.fn();
const mockMailEnabled = jest.fn();
jest.mock('../../utils/postmark', () => ({
  sendMail: (...args) => mockSendMail(...args),
  isPostmarkEnabled: () => mockMailEnabled(),
  FROM_NOREPLY: 'Event-Flow.co.uk <noreply@example.com>',
}));

const express = require('express');
const request = require('supertest');
const fakeDb = require('../../db-unified');
const { clearEngagementCache } = require('../../services/supplierEngagementMetrics');

const OWNER = { id: 'user-1', role: 'supplier' };
const OTHER_OWNER = { id: 'user-2', role: 'supplier' };

function reply(id, message, user = OWNER, idempotencyKey) {
  const router = require('../../routes/supplier');
  const app = express();
  app.use(express.json());
  app.use('/api/supplier', router);
  return request(app)
    .post(`/api/supplier/enquiries/${id}/reply`)
    .set('x-test-user', JSON.stringify(user))
    .send({ message, idempotencyKey });
}

function seed(overrides = {}) {
  return {
    users: [
      { id: 'user-1', email: 'owner@moor.example', verified: true },
      { id: 'user-2', email: 'owner@other.example', verified: true },
    ],
    suppliers: [
      { id: 'sup-1', ownerUserId: 'user-1', name: 'Moor Audio', approved: true },
      { id: 'sup-2', ownerUserId: 'user-2', name: 'Other Catering', approved: true },
    ],
    quoteRequests: [
      {
        id: 'qr_1',
        name: 'Alice O&#x27;Brien',
        email: 'alice@example.com',
        notes: 'Need a DJ',
        suppliers: [{ supplierId: 'sup-1' }],
        createdAt: new Date().toISOString(),
      },
      {
        id: 'qr_other',
        name: 'Bob',
        email: 'bob@example.com',
        notes: 'For the other supplier',
        suppliers: [{ supplierId: 'sup-2' }],
        createdAt: new Date().toISOString(),
      },
      {
        id: 'qr_noemail',
        name: 'Nobody',
        notes: 'No address',
        suppliers: [{ supplierId: 'sup-1' }],
        createdAt: new Date().toISOString(),
      },
    ],
    enquiries: [],
    supplier_enquiry_states: [],
    supplier_enquiry_replies: [],
    ...overrides,
  };
}

beforeEach(() => {
  fakeDb.__reset(seed());
  clearEngagementCache();
  mockSendMail.mockReset();
  mockSendMail.mockResolvedValue({ MessageID: 'm1' });
  mockMailEnabled.mockReturnValue(true);
});

describe('POST /enquiries/:id/reply', () => {
  it('emails the customer from Event-Flow.co.uk with the owner as Reply-To, stores it and marks handled', async () => {
    const res = await reply('qr_1', 'Hi Alice,\n\nWe are free on 12 June.\nBest, Moor');

    expect(res.status).toBe(200);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    const mail = mockSendMail.mock.calls[0][0];
    expect(mail).toMatchObject({
      to: 'alice@example.com',
      replyTo: 'owner@moor.example',
      from: 'Event-Flow.co.uk <noreply@example.com>',
      template: 'supplier-enquiry-reply',
      subject: 'Moor Audio replied to your enquiry',
    });
    // The template renderer escapes names itself; escaping here too would show "O&amp;#x27;Brien".
    expect(mail.templateData.customerName).toBe("Alice O'Brien");
    expect(mail.criticalDelivery).toBe(true);
    expect(mail.templateData.replyMessageHtml).toBe(
      '<p>Hi Alice,</p><p>We are free on 12 June.<br>Best, Moor</p>'
    );
    expect(res.body.enquiry.status).toBe('handled');
    expect(res.body.enquiry.replies).toHaveLength(1);
    expect(res.body.enquiry.replies[0].message).toContain('We are free on 12 June.');
    expect(fakeDb.__store().supplier_enquiry_replies).toHaveLength(1);
    expect(fakeDb.__store().supplier_enquiry_replies[0].status).toBe('sent');
  });

  it('shows the customer’s name once-escaped in the real email', () => {
    const { loadEmailTemplate } = jest.requireActual('../../utils/postmark');
    const html = loadEmailTemplate('supplier-enquiry-reply', {
      customerName: "Alice O'Brien",
      supplierName: 'Moor & Sons',
      replyMessageHtml: '<p>Hello</p>',
    });
    expect(html).toContain('Alice O&#039;Brien');
    expect(html).not.toContain('&amp;#');
    expect(html).toContain('Moor &amp; Sons');
  });

  it('does not send when the reply cannot be saved first', async () => {
    fakeDb.insertIfAbsent.mockRejectedValueOnce(new Error('test storage unavailable'));
    const res = await reply('qr_1', 'Hello');
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('SEND_FAILED');
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(fakeDb.__store().supplier_enquiry_replies).toHaveLength(0);
  });

  it('once the email has gone, a failure to mark it handled is a warning, not "Failed to send"', async () => {
    fakeDb.upsertOne.mockResolvedValueOnce(false);

    const res = await reply('qr_1', 'Hello Alice');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    expect(res.body.warning).toMatch(/reply was sent.*could not be marked as handled/i);
    // The enquiry keeps the state it had; "handled" was never stored.
    expect(res.body.enquiry.status).not.toBe('handled');
    expect(fakeDb.__store().supplier_enquiry_states).toHaveLength(0);
    expect(fakeDb.__store().supplier_enquiry_replies[0].status).toBe('sent');
  });

  it('a state write that throws after sending is also a warning, and the reply is not sent twice', async () => {
    fakeDb.upsertOne.mockRejectedValueOnce(new Error('mongo down'));

    const res = await reply('qr_1', 'Hello Alice');

    expect(res.status).toBe(200);
    expect(res.body.warning).toBeTruthy();
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('when the status is not saved, the enquiry that comes back still shows the reply just sent', async () => {
    fakeDb.upsertOne.mockResolvedValueOnce(false);

    const res = await reply('qr_1', 'Hello Alice');

    expect(res.body.warning).toMatch(/could not be marked as handled/i);
    expect(res.body.enquiry.replies).toHaveLength(1);
    expect(res.body.enquiry.replies[0]).toMatchObject({ message: 'Hello Alice' });
    expect(res.body.enquiry.replies[0].id).toBe(fakeDb.__store().supplier_enquiry_replies[0].id);
  });

  it('when only the "sent" mark fails to save, the supplier is warned and the reply is still in the thread', async () => {
    // Both attempts at marking the reply as sent fail; the status change itself works.
    fakeDb.updateOne.mockRejectedValueOnce(new Error('mongo blip'));
    fakeDb.updateOne.mockRejectedValueOnce(new Error('mongo blip'));

    const res = await reply('qr_1', 'Hello Alice');

    expect(res.status).toBe(200);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    expect(res.body.warning).toMatch(/could not be saved in this enquiry.s thread/i);
    expect(res.body.warning).not.toMatch(/marked as handled/i);
    expect(res.body.enquiry.status).toBe('handled');
    expect(res.body.enquiry.replies.map(item => item.message)).toEqual(['Hello Alice']);
    expect(fakeDb.__store().supplier_enquiry_replies[0].status).toBe('sending');
  });

  it('retries the "sent" mark once, so one failed write is no warning at all', async () => {
    fakeDb.updateOne.mockRejectedValueOnce(new Error('mongo blip'));

    const res = await reply('qr_1', 'Hello Alice');

    expect(res.body.warning).toBeUndefined();
    expect(res.body.enquiry.replies).toHaveLength(1);
    expect(fakeDb.__store().supplier_enquiry_replies[0].status).toBe('sent');
  });

  it('a normal reply carries no warning', async () => {
    const res = await reply('qr_1', 'Hello Alice');

    expect(res.body.warning).toBeUndefined();
  });

  const key = 'ec3d8cb7-fa1b-411d-93c2-820e98470335';

  it('replays a successful keyed reply with no second provider send and refuses changed text', async () => {
    const first = await reply('qr_1', 'Hello', OWNER, key);
    expect(first.status).toBe(200);
    const replay = await reply('qr_1', ' Hello ', OWNER, key.toUpperCase());
    expect(replay.body.enquiry.replies).toEqual(first.body.enquiry.replies);
    expect(replay.body.enquiry.unconfirmedReply).toBeNull();
    const changed = await reply('qr_1', 'Changed text', OWNER, key);
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    const mail = mockSendMail.mock.calls[0][0];
    expect(mail).toMatchObject({ retryOnFailure: false, criticalDelivery: true });
    expect(mail.text).toContain('on NowTrades:');
    expect(mail.text).not.toContain('Event-Flow');
  });

  it('returns in-progress for a concurrent request and calls the provider once', async () => {
    let resolveSend;
    let enteredSend;
    const entered = new Promise(resolve => {
      enteredSend = resolve;
    });
    mockSendMail.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveSend = resolve;
          enteredSend();
        })
    );
    const first = reply('qr_1', 'Hello', OWNER, key).then(result => result);
    await entered;
    try {
      const second = await reply('qr_1', 'Hello', OWNER, key);
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('REPLY_IN_PROGRESS');
    } finally {
      resolveSend({ MessageID: 'm1' });
      expect((await first).status).toBe(200);
    }
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it.each(['41a70d14-2951-4414-b41a-7b229ab49ae5', undefined])(
    'atomically admits one provider call when a different key (%p) arrives alongside the first',
    async competingKey => {
      const realInsert = fakeDb.insertIfAbsent.getMockImplementation();
      let releaseBoth;
      const contenders = new Promise(resolve => {
        releaseBoth = resolve;
      });
      let arrivals = 0;
      const enter = async (...args) => {
        arrivals += 1;
        if (arrivals === 2) {
          releaseBoth();
        }
        await contenders;
        return realInsert(...args);
      };
      fakeDb.insertIfAbsent.mockImplementationOnce(enter).mockImplementationOnce(enter);

      let completeProvider;
      mockSendMail.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            completeProvider = resolve;
          })
      );
      const first = reply('qr_1', 'First draft', OWNER, key).then(result => result);
      const second = reply('qr_1', 'Different draft', OWNER, competingKey).then(result => result);
      const early = await Promise.race([first, second]);
      try {
        expect(early.body.code).toBe('REPLY_IN_PROGRESS');
        expect(mockSendMail).toHaveBeenCalledTimes(1);
      } finally {
        completeProvider?.({ MessageID: 'm1' });
      }
      const results = await Promise.all([first, second]);
      expect(results.map(result => result.status).sort()).toEqual([200, 409]);
      expect(
        (
          await reply(
            'qr_1',
            'Later independent reply',
            OWNER,
            'a851283c-c223-4b9a-825b-be21cd5e0b59'
          )
        ).status
      ).toBe(200);
      expect(mockSendMail).toHaveBeenCalledTimes(2);
    }
  );

  it('retains uncertain delivery and returns an owner-only marker without text or identifiers', async () => {
    mockSendMail.mockRejectedValueOnce(new Error('provider acknowledgement lost'));
    const first = await reply('qr_1', 'Hello', OWNER, key);
    expect(first.body.code).toBe('DELIVERY_UNKNOWN');
    const retry = await reply('qr_1', 'Hello', OWNER, key);
    expect(retry.status).toBe(409);
    expect(retry.body.code).toBe('DELIVERY_UNKNOWN');
    expect(mockSendMail).toHaveBeenCalledTimes(1);

    const app = express().use('/api/supplier', require('../../routes/supplier'));
    const get = user =>
      request(app).get('/api/supplier/enquiries/qr_1').set('x-test-user', JSON.stringify(user));
    const detail = await get(OWNER);
    expect(detail.body.enquiry.replies).toEqual([]);
    expect(detail.body.enquiry.unconfirmedReply).toEqual({ status: 'delivery_unknown' });
    expect(JSON.stringify(detail.body.enquiry.unconfirmedReply)).not.toContain(key);
    expect((await get(OTHER_OWNER)).status).toBe(404);
  });

  it('retries confirmed pre-send suppression with the same key but never records it as sent', async () => {
    mockSendMail.mockResolvedValueOnce({ status: 'disabled', provider: 'outbox' });
    expect((await reply('qr_1', 'Hello', OWNER, key)).body.code).toBe('SEND_FAILED');
    expect(fakeDb.__store().supplier_enquiry_replies[0].status).toBe('failed');
    expect((await reply('qr_1', 'Other text', OWNER, key)).body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await reply('qr_1', 'Hello', OWNER, key)).status).toBe(200);
    expect(mockSendMail).toHaveBeenCalledTimes(2);
    expect(fakeDb.__store().supplier_enquiry_replies).toHaveLength(1);
  });

  it('does not invoke the provider when mail is not configured', async () => {
    mockMailEnabled.mockReturnValueOnce(false);
    expect((await reply('qr_1', 'Hello', OWNER, key)).body.code).toBe('SEND_FAILED');
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(fakeDb.__store().supplier_enquiry_replies).toHaveLength(0);
  });

  it('does not let an expired keyed reservation authorize another provider call', async () => {
    mockSendMail.mockRejectedValueOnce(new Error('disconnect'));
    await reply('qr_1', 'Hello', OWNER, key);
    const row = fakeDb.__store().supplier_enquiry_replies[0];
    row.status = 'sending';
    row.sentAt = '2000-01-01T00:00:00.000Z';
    expect((await reply('qr_1', 'Hello', OWNER, key)).body.code).toBe('DELIVERY_UNKNOWN');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('cannot bypass an existing unknown operation with a new or missing key', async () => {
    mockSendMail.mockRejectedValueOnce(new Error('provider response lost'));
    expect((await reply('qr_1', 'Hello', OWNER, key)).body.code).toBe('DELIVERY_UNKNOWN');
    const nextKey = '41a70d14-2951-4414-b41a-7b229ab49ae5';
    expect((await reply('qr_1', 'Another draft', OWNER, nextKey)).body.code).toBe(
      'DELIVERY_UNKNOWN'
    );
    expect((await reply('qr_1', 'Hello')).body.code).toBe('DELIVERY_UNKNOWN');
    expect((await reply('qr_1', 'Hello', OWNER, '')).body.code).toBe('INVALID_IDEMPOTENCY_KEY');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('also retains owner-scoped uncertainty from an older client without a key', async () => {
    mockSendMail.mockRejectedValueOnce(new Error('provider response lost'));
    expect((await reply('qr_1', 'Hello')).body.code).toBe('DELIVERY_UNKNOWN');
    expect((await reply('qr_1', 'Hello', OWNER, key)).body.code).toBe('DELIVERY_UNKNOWN');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed retry keys before sending or saving', async () => {
    expect((await reply('qr_1', 'Hello', OWNER, 'not-a-key')).body.code).toBe(
      'INVALID_IDEMPOTENCY_KEY'
    );
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(fakeDb.__store().supplier_enquiry_replies).toHaveLength(0);
  });

  it('treats a provider response without acknowledgement as unconfirmed', async () => {
    mockSendMail.mockResolvedValueOnce({});
    expect((await reply('qr_1', 'Hello', OWNER, key)).body.code).toBe('DELIVERY_UNKNOWN');
    expect((await reply('qr_1', 'Hello', OWNER, key)).body.code).toBe('DELIVERY_UNKNOWN');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('does not fake success when recording the sent state returns a lost match', async () => {
    fakeDb.updateOne.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    const result = await reply('qr_1', 'Hello', OWNER, key);
    expect(result.status).toBe(200);
    expect(result.body.warning).toMatch(/could not be saved in this enquiry.s thread/i);
    expect((await reply('qr_1', 'Hello', OWNER, key)).body.code).toBe('REPLY_IN_PROGRESS');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('never sends more than three replies to one enquiry when requests overlap', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => reply('qr_1', `Reply ${i}`))
    );
    expect(results.filter(res => res.status === 200).length).toBeLessThanOrEqual(3);
    expect(mockSendMail.mock.calls.length).toBeLessThanOrEqual(3);
    const stored = fakeDb.__store().supplier_enquiry_replies;
    expect(stored.filter(row => row.status === 'sent').length).toBe(mockSendMail.mock.calls.length);
  });

  it('escapes HTML typed into the reply', async () => {
    await reply('qr_1', '<script>alert(1)</script> & more');
    expect(mockSendMail.mock.calls[0][0].templateData.replyMessageHtml).toBe(
      '<p>&lt;script&gt;alert(1)&lt;&#x2F;script&gt; &amp; more</p>'
    );
  });

  it('shows the reply in the enquiry detail afterwards', async () => {
    await reply('qr_1', 'First reply');
    const router = require('../../routes/supplier');
    const app = express();
    app.use('/api/supplier', router);
    const detail = await request(app)
      .get('/api/supplier/enquiries/qr_1')
      .set('x-test-user', JSON.stringify(OWNER));
    expect(detail.body.enquiry.replies.map(r => r.message)).toEqual(['First reply']);
  });

  it('answers 404 for an enquiry that belongs to another supplier and sends nothing', async () => {
    const res = await reply('qr_other', 'Not mine');
    expect(res.status).toBe(404);
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(fakeDb.__store().supplier_enquiry_replies).toHaveLength(0);
  });

  it.each([undefined, '', '   \n ', 42, ['a'], { a: 1 }])(
    'rejects the message %j',
    async message => {
      const res = await reply('qr_1', message);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('EMPTY');
      expect(mockSendMail).not.toHaveBeenCalled();
    }
  );

  it('rejects a reply over 2000 characters', async () => {
    const res = await reply('qr_1', 'x'.repeat(2001));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TOO_LONG');
  });

  it('says so when the customer left no email address', async () => {
    const res = await reply('qr_noemail', 'Hello');
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('NO_EMAIL');
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('refuses when the owner has not verified their email', async () => {
    fakeDb.__reset(
      seed({ users: [{ id: 'user-1', email: 'owner@moor.example', verified: false }] })
    );
    const res = await reply('qr_1', 'Hello');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('does not retain a keyless placeholder after a definitive non-delivery', async () => {
    mockSendMail.mockResolvedValueOnce({ status: 'disabled', provider: 'outbox' });
    const res = await reply('qr_1', 'Hello');
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('SEND_FAILED');
    expect(fakeDb.__store().supplier_enquiry_replies).toHaveLength(0);
    expect(fakeDb.__store().supplier_enquiry_states).toHaveLength(0);
  });

  it('stops at three replies to one enquiry', async () => {
    for (let i = 0; i < 3; i += 1) {
      expect((await reply('qr_1', `Reply ${i}`)).status).toBe(200);
    }
    const sixth = await reply('qr_1', 'One more');
    expect(sixth.status).toBe(429);
    expect(sixth.body.code).toBe('ENQUIRY_LIMIT');
    expect(mockSendMail).toHaveBeenCalledTimes(3);
  });

  it('stops a supplier at ten replies an hour', async () => {
    const quotes = Array.from({ length: 11 }, (_, i) => ({
      id: `qr_bulk_${i}`,
      name: `C${i}`,
      email: `c${i}@example.com`,
      notes: 'hi',
      suppliers: [{ supplierId: 'sup-1' }],
      createdAt: new Date().toISOString(),
    }));
    fakeDb.__reset(seed({ quoteRequests: quotes }));
    for (let i = 0; i < 10; i += 1) {
      expect((await reply(`qr_bulk_${i}`, 'Hello')).status).toBe(200);
    }
    const over = await reply('qr_bulk_10', 'Hello');
    expect(over.status).toBe(429);
    expect(over.body.code).toBe('HOURLY_LIMIT');
  });

  it('stops a supplier at thirty replies a day', async () => {
    const yesterdayish = new Date(Date.now() - 5 * 3600000).toISOString();
    const past = Array.from({ length: 30 }, (_, i) => ({
      id: `rep_old_${i}`,
      supplierId: 'sup-1',
      enquiryId: `qr_x${i}`,
      message: 'earlier',
      status: 'sent',
      sentAt: yesterdayish,
    }));
    fakeDb.__reset(seed({ supplier_enquiry_replies: past }));
    const res = await reply('qr_1', 'Hello');
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('DAILY_LIMIT');
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('stops counting a reply that was reserved but never finished', async () => {
    const stale = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const fresh = new Date().toISOString();
    fakeDb.__reset(
      seed({
        supplier_enquiry_replies: [
          {
            id: 'rep_a',
            supplierId: 'sup-1',
            enquiryId: 'qr_1',
            message: 'x',
            status: 'sending',
            sentAt: stale,
          },
          {
            id: 'rep_b',
            supplierId: 'sup-1',
            enquiryId: 'qr_1',
            message: 'x',
            status: 'sending',
            sentAt: stale,
          },
          {
            id: 'rep_c',
            supplierId: 'sup-1',
            enquiryId: 'qr_1',
            message: 'x',
            status: 'sending',
            sentAt: stale,
          },
        ],
      })
    );
    expect((await reply('qr_1', 'Hello')).status).toBe(200);

    // A reservation still being sent does count.
    fakeDb.__reset(
      seed({
        supplier_enquiry_replies: ['a', 'b', 'c'].map(n => ({
          id: `rep_${n}`,
          supplierId: 'sup-1',
          enquiryId: 'qr_1',
          message: 'x',
          status: 'sending',
          sentAt: fresh,
        })),
      })
    );
    expect((await reply('qr_1', 'Hello')).body.code).toBe('ENQUIRY_LIMIT');
  });

  it('will not reply to an enquiry more than thirty days old', async () => {
    const old = new Date(Date.now() - 31 * 86400000).toISOString();
    fakeDb.__reset(
      seed({
        quoteRequests: [
          {
            id: 'qr_old',
            name: 'Old',
            email: 'old@example.com',
            notes: 'ancient',
            suppliers: [{ supplierId: 'sup-1' }],
            createdAt: old,
          },
        ],
      })
    );
    const res = await reply('qr_old', 'Hello');
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('ENQUIRY_TOO_OLD');
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('only lets suppliers use it', async () => {
    const res = await reply('qr_1', 'Hello', { id: 'user-9', role: 'customer' });
    expect(res.status).toBe(403);
  });

  it('does not let one supplier reply as another', async () => {
    const res = await reply('qr_1', 'Hello', OTHER_OWNER);
    expect(res.status).toBe(404);
    expect(mockSendMail).not.toHaveBeenCalled();
  });
});

describe('POST /verification/submit category', () => {
  function submit(body) {
    const router = require('../../routes/supplier');
    const app = express();
    app.use(express.json());
    app.use('/api/supplier', router);
    return request(app)
      .post('/api/supplier/verification/submit')
      .set('x-test-user', JSON.stringify(OWNER))
      .send(body);
  }

  it('refuses a category the site does not know (it is shown on public pages)', async () => {
    const res = await submit({
      name: 'Moor Audio',
      email: 'owner@moor.example',
      phone: '07123456789',
      location: 'Cardiff',
      category: '<img src=x onerror=alert(1)>',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid category');
    expect(res.body.validCategories).toEqual(require('../../models/Supplier').VALID_CATEGORIES);
  });
});

describe('/guide-progress (the setup guide, kept on the account)', () => {
  function call(method, body, user = OWNER) {
    const router = require('../../routes/supplier');
    const app = express();
    app.use(express.json());
    app.use('/api/supplier', router);
    const req = request(app)
      [method]('/api/supplier/guide-progress')
      .set('x-test-user', JSON.stringify(user));
    return body === undefined ? req : req.send(body);
  }

  it('is empty before the supplier starts', async () => {
    const res = await call('get');
    expect(res.status).toBe(200);
    expect(res.body.progress).toEqual({});
  });

  it('saves where they got to and returns it, to any device', async () => {
    const put = await call('put', { status: 'dismissed', step: 'package' });
    expect(put.status).toBe(200);
    expect(put.body.progress).toMatchObject({ status: 'dismissed', step: 'package' });

    const got = await call('get');
    expect(got.body.progress).toMatchObject({ status: 'dismissed', step: 'package' });
    expect(
      fakeDb.__store().users.find(u => u.id === 'user-1').onboarding.supplierGuide.status
    ).toBe('dismissed');
  });

  it('saves for an account that has no onboarding record yet', async () => {
    await call('put', { status: 'active', step: 'profile' });
    const user = fakeDb.__store().users.find(u => u.id === 'user-1');
    expect(user.onboarding.supplierGuide).toMatchObject({ status: 'active', step: 'profile' });
  });

  it('keeps other onboarding fields it does not own', async () => {
    fakeDb.__reset(
      seed({
        users: [
          { id: 'user-1', email: 'owner@moor.example', verified: true, onboarding: { other: 1 } },
        ],
      })
    );
    await call('put', { status: 'completed' });
    const user = fakeDb.__store().users.find(u => u.id === 'user-1');
    expect(user.onboarding.other).toBe(1);
    expect(user.onboarding.supplierGuide.status).toBe('completed');
  });

  it.each([
    [{ status: 'finished' }],
    [{ status: 'active', step: 'a b' }],
    [{ status: 'active', step: 'x'.repeat(41) }],
    [{ status: 'active', step: { $ne: 1 } }],
    [{}],
    [undefined],
  ])('refuses %j', async body => {
    const res = await call('put', body === undefined ? {} : body);
    expect(res.status).toBe(400);
  });

  it('is for suppliers only', async () => {
    expect((await call('get', undefined, { id: 'user-9', role: 'customer' })).status).toBe(403);
    expect(
      (await call('put', { status: 'active' }, { id: 'user-9', role: 'customer' })).status
    ).toBe(403);
  });
});
