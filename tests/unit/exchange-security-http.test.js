'use strict';

// Exercise a newly mounted, isolated Express router. No external URL, real database,
// provider account or registry is used, even when a developer has them configured.
const assert = require('node:assert/strict');
const suite = globalThis.describe || require('node:test').describe;
const testCase = globalThis.it || require('node:test').it;
const express = require('express');
const cookies = require('cookie-parser');
const request = require('supertest');
const { createExchangeRouter } = require('../../routes/exchange');
const { sandboxEnabled, hasRecentOtp } = require('../../middleware/exchangePages');

const path = '/api/exchange/v1';
function appWith({ mode = 'sandbox', auth, staff = [], members = [] } = {}) {
  const app = express();
  // A refusal must happen before either persistence method. A mistaken call causes
  // a distinguishable 503 and fails the assertions below.
  let accesses = 0;
  const never = () => {
    accesses++;
    throw Error('This route should never touch the test store');
  };
  app.use(cookies());
  app.use(
    path,
    createExchangeRouter({
      getMode: () => mode,
      store: { read: never, change: never },
      adminUserIds: staff,
      memberUserIds: members,
      ...(auth
        ? {
            authenticate(req, _res, next) {
              req.user = { id: auth.id, role: auth.role };
              req.exchangeMfa = auth.otp === true;
              next();
            },
          }
        : {}),
    })
  );
  return { req: request(app), reads: () => accesses };
}
const verifier = { id: 'fixture-user', role: 'admin', otp: true };
suite('Exchange HTTP boundaries', () => {
  testCase(
    'disabled mode exposes only status; funds, provider and registry routes are not present',
    async () => {
      const h = appWith({ mode: 'disabled' });
      const r = await h.req.get(`${path}/session`);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        mode: 'disabled',
        authenticated: false,
        actor: null,
        capabilities: [],
      });
      for (const suffix of ['/workspace', '/documents/application-unknown']) {
        const v = await h.req.get(path + suffix);
        assert.equal(v.status, 503);
        assert.equal(v.body.code, 'EXCHANGE_DISABLED');
        assert.match(v.headers['cache-control'], /no-store/);
      }
      const m = await h.req.post(`${path}/commands`).send({});
      assert.equal(m.status, 503);
      assert.equal(h.reads(), 0);
    }
  );

  testCase(
    'site admin status alone grants no Exchange role (including document access)',
    async () => {
      const h = appWith({ auth: verifier });
      for (const suffix of ['/workspace', '/documents/application-unknown']) {
        const res = await h.req.get(path + suffix);
        assert.equal(res.status, 403);
        assert.equal(res.body.code, 'SANDBOX_ACCESS_REQUIRED');
        assert.match(res.headers['cache-control'], /private/);
      }
      assert.equal(h.reads(), 0);
    }
  );

  testCase('allowlisting a user does not establish a recent completed OTP challenge', async () => {
    const h = appWith({ auth: { ...verifier, otp: false }, staff: [verifier.id] });
    const r = await h.req.get(`${path}/workspace`);
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'MFA_REQUIRED');
    const now = 2000000000000;
    const ordinary = { id: 'synthetic-user', amr: ['otp'], auth_time: now / 1000 };
    assert.equal(hasRecentOtp(ordinary, now), true);
    assert.equal(hasRecentOtp({ ...ordinary, requires2FA: true }, now), false);
    assert.equal(hasRecentOtp({ ...ordinary, auth_time: now / 1000 - 901 }, now), false);
    assert.equal(h.reads(), 0);
  });

  testCase(
    'private mutations reject an absent CSRF token and wrong origin before sourcing or mutating data',
    async () => {
      const h = appWith({ auth: verifier, staff: [verifier.id] });
      const noToken = await h.req.post(`${path}/commands`).send({});
      assert.equal(noToken.status, 403);
      assert.equal(noToken.body.code, 'CSRF_REQUIRED');
      const origin = await h.req
        .post(`${path}/commands`)
        .set('Origin', 'https://not-this-service.invalid')
        .send({});
      assert.equal(origin.status, 403);
      assert.equal(origin.body.code, 'INVALID_ORIGIN');
      assert.equal(h.reads(), 0);
    }
  );

  testCase(
    'there is no HTTP provider or manual release route, even for authorised staff',
    async () => {
      const h = appWith({ auth: verifier, staff: [verifier.id] });
      for (const suffix of ['/provider', '/release', '/registry/transfer', '/wallet']) {
        const res = await h.req.post(path + suffix).send({});
        assert.equal(res.status, 404);
        assert.equal(res.body.code, 'NOT_FOUND');
      }
      assert.equal(h.reads(), 0);
    }
  );

  testCase('page mode refuses production even if the feature flag says sandbox', () => {
    for (const mode of ['sandbox', 'production', 'live', 'enabled', undefined]) {
      assert.equal(sandboxEnabled({ NODE_ENV: 'production', EXCHANGE_MODE: mode }), false);
    }
    assert.equal(sandboxEnabled({ NODE_ENV: 'development', EXCHANGE_MODE: 'sandbox' }), true);
    assert.equal(sandboxEnabled({ NODE_ENV: 'test' }), false);
  });
});
