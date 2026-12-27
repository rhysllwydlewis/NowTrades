'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const launcher = fs.readFileSync(path.join(__dirname, '../../scripts/nowtrades-demo.cjs'), 'utf8');
const { previewReadiness } = require('../../scripts/nowtrades-preview-readiness.cjs');

function boot(env) {
  const gateway = { on: jest.fn(), listen: jest.fn() };
  let serve;
  const database = { initializeDatabase: jest.fn(() => new Promise(() => {})) };
  const context = vm.createContext({
    URL, // Node supplies the WHATWG URL global to the real launcher.
    process: { env },
    console: { log: jest.fn(), error: jest.fn() },
    require: name => {
      if (name === 'node:http') {
        return {
          createServer(handler) {
            serve = handler;
            return gateway;
          },
        };
      }
      if (name === 'node:crypto') return require('node:crypto');
      if (name === './nowtrades-preview-readiness.cjs') return { previewReadiness };
      if (name === './nowtrades-preview-marketplace.cjs') return {};
      if (name === './nowtrades-preview-response.cjs') {
        return require('../../scripts/nowtrades-preview-response.cjs');
      }
      if (name === '../utils/preview-demo-accounts.cjs') {
        return require('../../utils/preview-demo-accounts.cjs');
      }
      if (name === '../db-unified') return database;
      throw new Error(`Unexpected fixture dependency: ${name}`);
    },
  });
  return {
    start: () => vm.runInContext(launcher, context),
    mount: (app, ready = true) => {
      context.fixtureApp = app;
      context.fixtureReady = ready;
      vm.runInContext('app = fixtureApp; ready = fixtureReady;', context);
    },
    request: url => {
      const headers = new Map();
      const setHeader = (name, value) => headers.set(name.toLowerCase(), value);
      const getHeader = name => headers.get(name.toLowerCase());
      const removeHeader = name => headers.delete(name.toLowerCase());
      const sent = jest.fn((_status, reasonOrHeaders, explicitHeaders) => {
        const supplied = typeof reasonOrHeaders === 'string' ? explicitHeaders : reasonOrHeaders;
        const pairs = Array.isArray(supplied) ? supplied : Object.entries(supplied || {}).flat();
        for (let index = 0; index < pairs.length; index += 2) {
          setHeader(pairs[index], pairs[index + 1]);
        }
      });
      const res = { setHeader, getHeader, removeHeader, writeHead: sent, end: jest.fn() };
      serve({ url }, res);
      return { res, sent };
    },
    gateway,
    database,
  };
}

const databaseUrl = 'postgresql://fixture:fixture@127.0.0.1/isolated_preview';

test.each([
  [{}, 'DATABASE_URL is required'],
  [
    { DATABASE_URL: databaseUrl, MONGODB_URI: 'fixture-not-used' },
    'Database connection is forbidden',
  ],
])('rejected preview database config never listens or opens persistence', (env, message) => {
  const preview = boot(env);
  expect(() => preview.start()).toThrow(message);
  expect(preview.gateway.listen).not.toHaveBeenCalled();
  expect(preview.database.initializeDatabase).not.toHaveBeenCalled();
});

test.each([
  'http://nowtrades-demo.onrender.com',
  'https://nowtrades.com',
  'https://www.nowtrades.com',
  'https://nowtrades-demo.onrender.com/exchange',
])('rejects unsafe hosted demo origin %s before opening persistence', origin => {
  const preview = boot({ DATABASE_URL: databaseUrl, DEMO_BASE_URL: origin });
  expect(() => preview.start()).toThrow('A non-production canonical HTTPS demo origin is required');
  expect(preview.gateway.listen).not.toHaveBeenCalled();
  expect(preview.database.initializeDatabase).not.toHaveBeenCalled();
});

test('preview strips external provider configuration before entering its isolated database', () => {
  const keys = [
    'STRIPE_SECRET_KEY',
    'POSTMARK_API_KEY',
    'OPENAI_API_KEY',
    'PEXELS_API_KEY',
    'SENTRY_DSN',
    'GOOGLE_CLIENT_SECRET',
    'FACEBOOK_APP_SECRET',
    'APPLE_CLIENT_SECRET',
    'REDIS_URL',
    'AWS_ACCESS_KEY_ID',
  ];
  const env = { DATABASE_URL: databaseUrl, EMAIL_ENABLED: 'true', ADMIN_DOMAINS: 'former.example' };
  for (const key of keys) env[key] = 'test-sentinel-not-a-credential';
  const preview = boot(env);
  preview.start();
  expect(preview.database.initializeDatabase).toHaveBeenCalledTimes(1);
  for (const key of keys) expect(env).not.toHaveProperty(key);
  expect(env).toMatchObject({
    DATABASE_URL: databaseUrl,
    EMAIL_ENABLED: 'false',
    ADMIN_DOMAINS: '',
    WEBSOCKET_MODE: 'off',
    NOWTRADES_PRIVATE_DEMO: 'true',
  });
});

test.each(['/api/ready', '/api/ready?check=1'])(
  'public readiness at %s returns only status metadata and no credentials or identity',
  url => {
    const revision = 'a'.repeat(40);
    const preview = boot({ DATABASE_URL: databaseUrl, RENDER_GIT_COMMIT: revision });
    const app = jest.fn();
    preview.start();
    for (const ready of [false, true]) {
      preview.mount(app, ready);
      const { res, sent } = preview.request(url);
      expect(sent).toHaveBeenCalledTimes(1);
      expect(sent.mock.calls[0][0]).toBe(ready ? 200 : 503);
      expect(res.getHeader('Content-Type')).toBe('application/json');
      expect(res.getHeader('Cache-Control')).toBe('no-store');
      expect(res.getHeader('X-Robots-Tag')).toBe('noindex, nofollow, noarchive');
      expect(res.getHeader('Referrer-Policy')).toBe('no-referrer');
      expect(JSON.parse(res.end.mock.calls[0][0])).toEqual({
        status: ready ? 'ok' : 'initializing',
        mode: 'public-isolated-demo',
        database: 'postgresql',
        externalDatabase: true,
        revision,
      });
    }
    expect(app).not.toHaveBeenCalled();
  }
);

test.each([
  '/internal/jobs',
  '/api/webhooks/captured',
  '/api/v1/payments/webhook',
  '/api/v2/integrations/synthetic',
])('preview blocks %s at the gateway, before the application', url => {
  const preview = boot({ DATABASE_URL: databaseUrl });
  preview.start();
  const app = jest.fn();
  preview.mount(app);
  const { res, sent } = preview.request(url);
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent.mock.calls[0][0]).toBe(403);
  expect(res.getHeader('Content-Type')).toBe('application/json');
  expect(app).not.toHaveBeenCalled();
});
