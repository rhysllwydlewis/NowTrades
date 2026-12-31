'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

test('partner state and audit are atomic on isolated PostgreSQL', async () => {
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
  const id = `partner-fixture-${randomUUID()}`;
  const strict = { throwOnError: true, requireCurrent: true };
  const now = '2026-12-01T08:00:00.000Z';
  const realAudit = require('../../middleware/audit').auditLog;
  const auditModule = require('../../middleware/audit');
  let auditFails = true;
  auditModule.auditLog = params => (auditFails ? null : realAudit(params));
  const authPath = require.resolve('../../middleware/auth');
  require.cache[authPath] = {
    id: authPath,
    filename: authPath,
    loaded: true,
    exports: {
      authRequired(req, _res, next) {
        req.user = { id: 'fixture-admin', email: 'fixture@example.invalid', role: 'admin' };
        next();
      },
      roleRequired: () => (_req, _res, next) => next(),
    },
  };
  const csrfPath = require.resolve('../../middleware/csrf');
  require.cache[csrfPath] = {
    id: csrfPath,
    filename: csrfPath,
    loaded: true,
    exports: { csrfProtection: (_req, _res, next) => next() },
  };
  const app = require('express')();
  app.use(require('express').json());
  app.use('/api/admin/partners', require('../../routes/admin-partner'));
  const request = require('supertest')(app);
  async function patch() {
    return request
      .patch(`/api/admin/partners/${id}/status`)
      .send({ status: 'disabled', expectedStatus: 'active', expectedUpdatedAt: now });
  }
  try {
    await data.initializeDatabase();
    await data.insertOne(
      'partners',
      { id, userId: `user-${id}`, refCode: id, status: 'active', updatedAt: now },
      strict
    );
    assert.equal((await patch()).status, 503);
    assert.equal((await data.findOne('partners', { id }, strict)).status, 'active');
    assert.equal((await data.find('audit_logs', { targetId: id }, strict)).length, 0);
    auditFails = false;
    const outcomes = await Promise.all([patch(), patch()]);
    assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 409]);
    const confirmed = await data.findOne('partners', { id }, strict);
    assert.equal(confirmed.status, 'disabled');
    assert.equal(
      outcomes.find(result => result.status === 200).body.updatedAt,
      confirmed.updatedAt
    );
    const audit = await data.find('audit_logs', { targetId: id }, strict);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].details.from, 'active');
    assert.equal(audit[0].details.to, 'disabled');
  } finally {
    await data.deleteMany('audit_logs', { targetId: id });
    await data.deleteOne('partners', { id }, strict);
    await db.close();
  }
});
