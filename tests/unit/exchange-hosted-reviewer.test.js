'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { JWT_SECRET } = require('../../middleware/auth');
const {
  exchangeHostedReviewerBoundary,
  reviewerRequestAllowed,
} = require('../../middleware/exchangeHostedReviewer');

const staging = {
  NODE_ENV: 'development',
  NOWTRADES_PRIVATE_DEMO: 'true',
  EXCHANGE_HOSTED_PREVIEW: 'true',
};
const reviewer = 'exchange-hosted-reviewer-one-v1';
function token(id, role = 'admin') {
  return jwt.sign({ id, role, email: 'fixture@example.invalid' }, JWT_SECRET);
}
function appFor(env = staging) {
  return (
    express()
      .use(cookieParser())
      .use(exchangeHostedReviewerBoundary(env))
      // A sentinel demonstrates that the security middleware, not a missing
      // route, is what denies otherwise available ordinary application endpoints.
      .use((req, res) => res.json({ reached: req.path }))
  );
}
function call(app, method, route, id = reviewer, role = 'admin') {
  const query = request(app)[method](route);
  return id ? query.set('Cookie', `token=${token(id, role)}`) : query;
}

describe('reserved hosted reviewer accounts have Exchange-only access', () => {
  test('Both reserved IDs cannot reach ordinary site administration including API aliases', async () => {
    const app = appFor();
    for (const id of [reviewer, 'exchange-hosted-reviewer-two-v1']) {
      for (const route of [
        '/admin',
        '/admin.html',
        '/admin-homepage.html',
        '/admin/users',
        '/admin-users.html',
        '/api/admin/users',
        '/api/v1/admin/users',
        '/api/v2/admin/users',
        '/api/v1/me/users',
        '/api/v1/auth/change-password',
        '/api/v1/settings',
        '/api/v4/messenger/conversations',
        '/api/v1/me/2fa/setup',
        '/api/v1/me/2fa/disable',
        '/uploads/private.pdf',
      ]) {
        await call(app, 'get', route, id).expect(404).expect('Cache-Control', 'private, no-store');
        await call(app, 'post', route, id)
          .expect(404)
          .expect('X-Robots-Tag', /noindex/);
      }
    }
  });

  test('working Exchange entry, secure API, public assets and exact auth aliases remain reachable', async () => {
    const app = appFor();
    for (const route of [
      '/',
      '/index.html',
      '/auth?redirect=%2Fexchange-admin',
      '/auth.html',
      '/exchange-info',
      '/exchange-admin',
      '/exchange-admin.html',
      '/exchange',
      '/assets/js/pages/exchange-admin.js?v=fixture',
      '/api/v1/auth/me',
      '/api/auth/me',
      '/api/v1/csrf-token',
      '/api/csrf-token',
      '/api/v1/me/2fa/status',
      '/api/exchange/v1/navigation',
      '/api/exchange/v1/session',
      '/api/exchange/v1/workspace',
      '/api/exchange/v1/documents/example',
      '/favicon.ico',
    ]) {
      await call(app, 'get', route).expect(200);
    }
    for (const route of [
      '/api/v1/auth/login',
      '/api/auth/login',
      '/api/v1/auth/login-2fa',
      '/api/auth/login-2fa',
      '/api/v1/auth/logout',
      '/api/auth/logout',
      '/api/exchange/v1/commands',
    ]) {
      await call(app, 'post', route).expect(200);
    }
    await call(app, 'post', '/assets/file.js').expect(404);
    await call(app, 'delete', '/api/exchange/v1/workspace').expect(404);
  });

  test('encoded protected paths and traversal cannot hide behind the Exchange or asset prefix', async () => {
    const app = appFor();
    for (const route of [
      '/%61dmin',
      '/ADMIN-USERS.HTML',
      '/api%2fv1%2fadmin%2fusers',
      '/api/v1/%61dmin/users',
      '/assets/%2e%2e/admin-users.html',
      '/assets%5c..%5cadmin-users.html',
      '/api/exchange/v1/%2e%2e/%2e%2e/v1/admin/users',
      '/assets/%252e%252e/admin-users.html',
      '/assets/private.html%3a%3a%24DATA',
      '/api/exchange/v1/..%20/admin',
      '/api//exchange/v1/workspace',
      '/api/exchange/v1evil/admin',
      '/api/auth/me/anything',
    ]) {
      expect(reviewerRequestAllowed({ path: route, method: 'GET' })).toBe(false);
      await call(app, 'get', route).expect(404);
    }
  });

  test('the restriction survives disabled hosted mode and role changes but never affects other site accounts or production', async () => {
    const disabled = appFor({ ...staging, EXCHANGE_HOSTED_PREVIEW: 'false' });
    await call(disabled, 'get', '/admin', reviewer, 'customer').expect(404);
    await call(disabled, 'get', '/api/v1/admin/users').expect(404);
    for (const id of ['private-owner-id', 'fixture-admin', 'exchange-hosted-buyer-v1', null]) {
      await call(disabled, 'get', '/admin', id).expect(200);
    }
    for (const env of [
      { NODE_ENV: 'production', NOWTRADES_PRIVATE_DEMO: 'true' },
      { NODE_ENV: 'development' },
      { ...staging, EXCHANGE_LOCAL_PREVIEW: 'true' },
    ]) {
      await call(appFor(env), 'get', '/admin').expect(200);
    }
  });
});
