'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('concurrent support reply retries persist one reply and at most one inert provider attempt on PostgreSQL', async () => {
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
  const actor = { id: 'fixture-admin', email: 'fixture-admin@example.invalid', role: 'admin' };
  const strict = { throwOnError: true, requireCurrent: true };
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const requestId = randomUUID();
  const payload = { message: 'Synthetic reply', requestId };
  let attempts = 0;
  let release, started;
  const providerStarted = new Promise(resolve => {
    started = resolve;
  });
  const cacheMock = (name, exports) => {
    const path = require.resolve(name);
    require.cache[path] = { id: path, filename: path, loaded: true, exports };
  };
  cacheMock('../../middleware/auth', {
    authRequired(req, _res, next) {
      req.user = actor;
      next();
    },
    roleRequired: () => (_req, _res, next) => next(),
  });
  cacheMock('../../middleware/csrf', { csrfProtection: (_req, _res, next) => next() });
  cacheMock('../../utils/postmark', {
    sendMail: async options => {
      assert.equal(options.retryOnFailure, false);
      attempts++;
      if (attempts === 1) {
        started();
        await new Promise(resolve => {
          release = resolve;
        });
      }
      return {
        provider: 'postmark',
        PostmarkMessageID: `synthetic-provider-${attempts}`,
        emailLogId: `synthetic-log-${attempts}`,
      };
    },
  });
  const auditModule = require('../../middleware/audit');
  const actualAudit = auditModule.auditLog;
  let failAction = null;
  auditModule.auditLog = params => (params.action === failAction ? null : actualAudit(params));
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/admin', require('../../routes/admin'));
  const web = require('supertest')(app);
  const send = id => web.post(`/api/admin/tickets/${id}/reply`).send(payload);

  try {
    await data.initializeDatabase();
    for (const id of ids) {
      await data.insertOne(
        'tickets',
        {
          id,
          senderEmail: 'fixture@example.invalid',
          status: 'open',
          priority: 'medium',
          responses: [],
          updatedAt: '2026-12-01T08:00:00.000Z',
        },
        strict
      );
    }
    const first = send(ids[0]).then(response => response);
    await providerStarted;
    const concurrent = await send(ids[0]);
    assert.equal(concurrent.status, 200);
    assert.equal(concurrent.body.duplicate, true);
    assert.equal(concurrent.body.emailStatus, 'unknown');
    release();
    const settled = await first;
    assert.equal(settled.status, 200);
    assert.equal(settled.body.emailStatus, 'accepted');
    assert.equal(settled.body.receiptRecorded, true);
    const replay = await send(ids[0]);
    assert.equal(replay.body.duplicate, true);
    assert.equal(replay.body.emailStatus, 'accepted');
    assert.equal(attempts, 1);
    const original = await data.findOne('tickets', { id: ids[0] }, strict);
    assert.equal(original.responses.length, 1);
    assert.equal(original.responses[0].emailDelivery.status, 'accepted');
    assert.equal(original.status, 'in_progress');
    const changed = await web
      .post(`/api/admin/tickets/${ids[0]}/reply`)
      .send({ ...payload, message: 'Changed synthetic response' });
    assert.equal(changed.status, 409);
    const other = await send(ids[1]);
    assert.equal(other.status, 200);
    assert.equal(other.body.duplicate, false);
    assert.equal(attempts, 2);
    assert.notEqual(other.body.reply.id, original.responses[0].id);
    for (const id of ids.slice(0, 2)) {
      const audits = await data.find('audit_logs', { targetId: id }, strict);
      assert.equal(audits.length, 2);
      assert.equal(
        audits.find(row => row.action === 'TICKET_REPLIED').details.emailStatus,
        'dispatching'
      );
      assert.equal(
        audits.find(row => row.action === 'TICKET_REPLY_EMAIL_RECEIPT').details.emailStatus,
        'accepted'
      );
    }
    failAction = 'TICKET_REPLIED';
    assert.equal((await send(ids[2])).status, 503);
    assert.equal(attempts, 2);
    assert.equal((await data.findOne('tickets', { id: ids[2] }, strict)).responses.length, 0);
    assert.equal((await data.find('audit_logs', { targetId: ids[2] }, strict)).length, 0);
    failAction = 'TICKET_REPLY_EMAIL_RECEIPT';
    const unresolved = await send(ids[2]);
    assert.equal(unresolved.status, 200);
    assert.equal(unresolved.body.replySaved, true);
    assert.equal(unresolved.body.emailStatus, 'unknown');
    assert.equal(unresolved.body.receiptRecorded, false);
    assert.equal(attempts, 3);
    const retained = await data.findOne('tickets', { id: ids[2] }, strict);
    assert.equal(retained.responses[0].emailDelivery.status, 'dispatching');
    assert.equal((await data.find('audit_logs', { targetId: ids[2] }, strict)).length, 1);
    failAction = null;
    assert.equal((await send(ids[2])).body.emailStatus, 'unknown');
    assert.equal(attempts, 3);
  } finally {
    for (const id of ids) {
      await data.deleteMany('audit_logs', { targetId: id });
      await data.deleteOne('tickets', { id }, strict);
    }
    await db.close();
  }
});
