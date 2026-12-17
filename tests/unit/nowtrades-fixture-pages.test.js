'use strict';
const express = require('express');
const request = require('supertest');
const register = require('../../middleware/nowtradesFixturePages');
function appFor(env) {
  const app = express();
  register(app, env);
  app.get('*', (req, res) => res.send('next handler'));
  return app;
}
describe.each([
  { NODE_ENV: 'production' },
  { NODE_ENV: 'staging' },
  { NODE_ENV: 'development', NOWTRADES_PRIVATE_DEMO: 'true' },
])('Hosted fixture boundary %j', env => {
  const app = appFor(env);
  test.each([
    'mobile-preview',
    'supplier-card-showcase',
    'messaging-demo',
    'test-notifications',
    'demo-loading-spinner',
    'google-auth-diagnostics',
  ])(
    'hides %s and HTML alias before static rendering',
    async name => {
      for (const suffix of ['', '.html']) {
        await request(app)
          .get('/' + name + suffix + '?source=fixture')
          .expect(404, 'Page not found')
          .expect('X-Robots-Tag', /noindex/)
          .expect('Cache-Control', 'no-store');
        await request(app)
          .head('/' + name + suffix)
          .expect(404);
      }
    }
  );
  test.each([
    '/suppliers',
    '/messages',
    '/notifications',
    '/home-v2-preview',
    '/api/v1/notifications',
    '/api/auth/google/diagnostics',
    '/api/v1/config',
  ])('does not intercept %s', async path => {
    await request(app).get(path).expect(200, 'next handler');
  });
});
test.each(['test', 'development'])('keeps local %s fixtures available', async NODE_ENV => {
  const app = appFor({ NODE_ENV });
  for (const path of [
    '/supplier-card-showcase.html',
    '/demo-loading-spinner',
    '/demo-loading-spinner.html',
    '/google-auth-diagnostics',
    '/google-auth-diagnostics.html',
  ]) {
    await request(app).get(path).expect(200, 'next handler');
  }
});
