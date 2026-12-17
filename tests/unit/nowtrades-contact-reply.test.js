'use strict';

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'synthetic-admin', email: 'admin@example.test', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/audit', () => ({
  ...jest.requireActual('../../middleware/audit'),
  auditLog: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../db-unified', () => ({ findOne: jest.fn(), updateOne: jest.fn() }));
jest.mock('../../utils/postmark', () => ({
  ...jest.requireActual('../../utils/postmark'),
  FROM_SUPPORT: 'support@example.test',
  sendMail: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const router = require('../../routes/admin');
const db = require('../../db-unified');
const { auditLog } = require('../../middleware/audit');
const postmark = require('../../utils/postmark');

const app = express();
app.use(express.json());
app.use('/api/admin', router);

describe('NowTrades contact reply persistence and provider outcomes', () => {
  const requestId = '77fe30aa-3568-420a-9fb4-bd109fbfb0b0';
  const endpoint = '/api/admin/contact-enquiries/contact-1/reply';
  const message = 'Synthetic follow-up';
  let stored;

  function submit(override) {
    return request(app)
      .post(endpoint)
      .send({ message, requestId, ...override });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    stored = {
      id: 'contact-1',
      status: 'new',
      subject: 'Synthetic request',
      senderName: 'Fixture',
      senderEmail: 'contact@example.test',
      responses: [],
      replyRequests: {},
    };
    db.findOne.mockImplementation(async () => structuredClone(stored));
    db.updateOne.mockImplementation(async (_collection, filter, update) => {
      const claimPath = Object.keys(filter).find(key => key.startsWith('replyRequests.'));
      const claimKey = claimPath?.split('.')[1];
      if ((filter.status && filter.status !== stored.status) || stored.replyRequests[claimKey]) {
        return false;
      }
      const { status, updatedAt, lastReplyAt } = update.$set;
      if (update.$push) {
        stored.responses.push(update.$push.responses);
        Object.assign(stored, { updatedAt, lastReplyAt });
      }
      if (status) {
        stored.status = status;
      }
      if (claimKey) {
        stored.replyRequests[claimKey] = update.$set[claimPath];
      }
      return true;
    });
  });

  test.each([
    ['accepted', { provider: 'postmark', PostmarkMessageID: 'fixture-message' }],
    ['not_sent', { provider: 'outbox', MessageID: 'outbox-1' }],
  ])('stores one reply and reports %s without double-sending on replay', async (status, result) => {
    postmark.sendMail.mockResolvedValue(result);
    const first = await submit().expect(200);
    const retry = await submit().expect(200);
    expect(first.body.emailStatus).toBe(status);
    expect(retry.body).toMatchObject({ emailStatus: 'already_recorded', reply: first.body.reply });
    expect(stored.status).toBe('in_progress');
    expect(stored.responses).toHaveLength(1);
    expect(postmark.sendMail).toHaveBeenCalledTimes(1);
    expect(postmark.sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'contact@example.test',
      template: 'contact-enquiry-reply',
      trackOpens: false,
      trackLinks: 'None',
      retryOnFailure: false,
    }));
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({
      details: { emailStatus: status, notified: status === 'accepted' },
    }));
  });

  test('escapes the HTML reply while keeping plain-text mail readable', async () => {
    postmark.sendMail.mockResolvedValue({ provider: 'postmark', PostmarkMessageID: 'fixture-message' });
    const replyText = 'Fixture <part> & notes\nSecond line';
    await submit({ message: replyText }).expect(200);
    const [payload] = postmark.sendMail.mock.calls[0];
    expect(payload.template).toBe('contact-enquiry-reply');
    expect(payload.templateData.replyMessageHtml).toBe(
      'Fixture &lt;part&gt; &amp; notes<br>Second line'
    );
    expect(payload.text).toContain(replyText);
  });

  test('retains a reply after provider failure and does not automatically resend it', async () => {
    postmark.sendMail.mockRejectedValueOnce(new Error('Synthetic provider unavailable'));
    const first = await submit().expect(200);
    const retry = await submit().expect(200);
    expect(first.body.emailStatus).toBe('failed');
    expect(retry.body.emailStatus).toBe('already_recorded');
    expect(stored.responses).toHaveLength(1);
    expect(postmark.sendMail).toHaveBeenCalledTimes(1);
    await submit({ message: 'Changed synthetic follow-up' }).expect(409);
    expect(postmark.sendMail).toHaveBeenCalledTimes(1);
  });

  test('a failed write never starts email; the same request remains safe to retry', async () => {
    db.updateOne.mockResolvedValueOnce(false);
    postmark.sendMail.mockResolvedValue({ provider: 'postmark', PostmarkMessageID: 'fixture-message' });
    await submit().expect(500);
    expect(stored.responses).toHaveLength(0);
    expect(postmark.sendMail).not.toHaveBeenCalled();
    await submit().expect(200);
    expect(stored.responses).toHaveLength(1);
    expect(postmark.sendMail).toHaveBeenCalledTimes(1);
  });

  test('distinct concurrent replies are both retained and neither overwrites the other', async () => {
    postmark.sendMail.mockResolvedValue({ provider: 'postmark', PostmarkMessageID: 'fixture-message' });
    const second = {
      requestId: '0e4fc2ed-00d8-4393-af18-0f7c827ea667',
      message: 'Separate synthetic reply',
    };
    await Promise.all([submit().expect(200), submit(second).expect(200)]);
    expect(stored.responses.map(reply => reply.message).sort()).toEqual(
      [message, second.message].sort()
    );
    expect(stored.status).toBe('in_progress');
    expect(postmark.sendMail).toHaveBeenCalledTimes(2);
  });

  test('concurrent replays claim at most one reply and provider call', async () => {
    postmark.sendMail.mockResolvedValue({ provider: 'postmark', PostmarkMessageID: 'fixture-message' });
    const results = await Promise.all([submit().expect(200), submit().expect(200)]);
    expect(results.map(response => response.body.emailStatus).sort()).toEqual([
      'accepted',
      'already_recorded',
    ]);
    expect(stored.responses).toHaveLength(1);
    expect(postmark.sendMail).toHaveBeenCalledTimes(1);
  });
});
