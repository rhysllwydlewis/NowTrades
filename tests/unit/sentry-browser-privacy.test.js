'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(
  path.join(__dirname, '../../public/assets/js/utils/sentry-browser-init.js'),
  'utf8'
);

function fixture({ route = '/', consent = true, sdk = true, staticConfig = null } = {}) {
  const handlers = new Map();
  const timers = [];
  const events = [];
  const state = { consent, route, sdk };
  const init = jest.fn(options => events.push(options));
  const fetch = jest.fn(async () => ({
    ok: true,
    json: async () => ({ sentryDsn: 'https://synthetic@example.invalid/1', version: '1.2.3' }),
  }));
  const window = {
    location: {
      origin: 'https://fixture.invalid',
      get pathname() {
        return state.route;
      },
    },
    get Sentry() {
      return state.sdk ? { init } : undefined;
    },
    CookieConsent: { getConsent: () => ({ analytics: state.consent }) },
    NOWTRADES_SENTRY_CONFIG: staticConfig,
    addEventListener: (name, handler) => handlers.set(name, handler),
  };
  const document = {
    readyState: 'complete',
    querySelector: () => null,
    scripts: [{ src: 'https://fixture.invalid/assets/js/map.js' }],
  };
  vm.runInNewContext(source, {
    window,
    document,
    fetch,
    URL,
    console: { warn: jest.fn() },
    setTimeout: callback => timers.push(callback),
  });
  const flush = async () => {
    for (let n = 0; n < 8; n++) {
      await Promise.resolve();
    }
  };
  return {
    state,
    init,
    fetch,
    events,
    timers,
    flush,
    consentChange: () => handlers.get('cookieConsentChanged')?.(),
  };
}

test.each([
  '/auth',
  '/admin.html',
  '/dashboard-customer',
  '/payment-cancel',
  '/exchange',
  '/reset-password',
  '/verify',
  '/supplier/secret-id',
])('never fetches or activates telemetry on a private route %s', async route => {
  const f = fixture({ route });
  await f.flush();
  expect(f.init).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});

test('SDK absent keeps telemetry/config dormant; bounded retries can stop', async () => {
  const f = fixture({ sdk: false });
  let attempts = 0;
  while (f.timers.length && attempts < 40) {
    attempts++;
    f.timers.shift()();
  }
  expect(attempts).toBe(25);
  await f.flush();
  expect(f.timers).toHaveLength(0);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.init).not.toHaveBeenCalled();
});

test('consent enables public errors only; withdrawal blocks events and does not reinitialize', async () => {
  const f = fixture({ consent: false });
  await f.flush();
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.init).not.toHaveBeenCalled();
  f.state.consent = true;
  f.consentChange();
  await f.flush();
  expect(f.init).toHaveBeenCalledTimes(1);
  const options = f.events[0];
  expect(options.release).toBe('nowtrades@1.2.3');
  expect(options.tracesSampleRate).toBe(0);
  expect(options.autoSessionTracking).toBe(false);
  expect(options.sendClientReports).toBe(false);
  expect(options.sendDefaultPii).toBe(false);
  expect(options.beforeBreadcrumb()).toBeNull();
  expect(options.beforeSendTransaction()).toBeNull();
  expect(
    options.integrations([
      { name: 'GlobalHandlers' },
      { name: 'Replay' },
      { name: 'BrowserSession' },
    ])
  ).toEqual([{ name: 'GlobalHandlers' }]);
  const raw = {
    event_id: '0123456789abcdef0123456789abcdef',
    timestamp: 10,
    level: 'error',
    user: { email: 'private@example.invalid' },
    message: 'PRIVATE SECRET',
    request: {
      url: 'https://fixture.invalid/?token=PRIVATE',
      cookies: 'PRIVATE',
      headers: { authorization: 'PRIVATE' },
    },
    breadcrumbs: [{ message: 'PRIVATE' }],
    contexts: { secret: 'PRIVATE' },
    tags: { subject: 'PRIVATE' },
    extra: { secret: 'PRIVATE' },
    exception: {
      values: [
        {
          type: 'TypeError',
          value: 'PRIVATE',
          stacktrace: {
            frames: [
              {
                filename: 'https://fixture.invalid/assets/js/map.js?token=PRIVATE',
                lineno: 22,
                colno: 7,
                vars: { secret: 'PRIVATE' },
              },
              { filename: 'https://elsewhere.invalid/private/PRIVATE.js', lineno: 1 },
            ],
          },
        },
      ],
    },
  };
  const clean = options.beforeSend(raw);
  expect(clean).toEqual({
    event_id: raw.event_id,
    timestamp: 10,
    level: 'error',
    platform: 'javascript',
    environment: 'production',
    release: 'nowtrades@1.2.3',
    exception: {
      values: [
        {
          type: 'TypeError',
          stacktrace: { frames: [{ filename: '/assets/js/map.js', lineno: 22, colno: 7 }] },
        },
      ],
    },
  });
  expect(JSON.stringify(clean)).not.toContain('PRIVATE');
  expect(
    options.beforeSend({ ...raw, request: { url: 'https://fixture.invalid/auth?token=private' } })
  ).toBeNull();
  expect(
    options.beforeSend({ ...raw, exception: { values: [{ type: 'AbortError' }] } })
  ).toBeNull();
  f.state.route = '/dashboard-customer';
  expect(options.beforeSend(raw)).toBeNull();
  f.state.route = '/';
  f.state.consent = false;
  f.consentChange();
  expect(options.beforeSend(raw)).toBeNull();
  f.state.consent = true;
  f.consentChange();
  await f.flush();
  expect(f.init).toHaveBeenCalledTimes(1);
});

test('late SDK, static config and permission changes during a config request are handled without duplicate initialization', async () => {
  const late = fixture({
    sdk: false,
    staticConfig: {
      dsn: 'https://synthetic@example.invalid/1',
      release: 'nowtrades@2.0.0',
      environment: 'staging',
    },
  });
  late.state.sdk = true;
  late.timers.shift()();
  await late.flush();
  expect(late.fetch).not.toHaveBeenCalled();
  expect(late.init).toHaveBeenCalledTimes(1);
  expect(late.events[0].release).toBe('nowtrades@2.0.0');
  const pending = fixture();
  pending.state.consent = false;
  pending.consentChange();
  await pending.flush();
  expect(pending.init).not.toHaveBeenCalled();
  pending.state.consent = true;
  pending.consentChange();
  await pending.flush();
  expect(pending.init).toHaveBeenCalledTimes(1);
});
