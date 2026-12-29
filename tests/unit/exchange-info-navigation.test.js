'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

const publicDir = path.join(__dirname, '../../public');
const source = fs.readFileSync(path.join(publicDir, 'assets/js/pages/exchange-info.js'), 'utf8');
const page = fs.readFileSync(path.join(publicDir, 'exchange-info.html'), 'utf8');
const availability = '/api/exchange/v1/availability';
const navigation = '/api/exchange/v1/navigation';
const buyer = { id: 'synthetic-buyer', role: 'customer' };
const reviewer = { id: 'synthetic-reviewer', role: 'admin' };
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(initialUser = null) {
  const requests = [];
  const listeners = new Map();
  const attributes = new Map();
  let user = initialUser;
  let authListener = null;
  const status = {
    textContent: '',
    focus: () => {
      document.activeElement = status;
    },
  };
  const entry = {
    hidden: true,
    textContent: '',
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    getAttribute: name => attributes.get(name) ?? null,
  };
  const document = {
    hidden: false,
    activeElement: null,
    getElementById: id => (id === 'exchange-preview-status' ? status : entry),
    addEventListener: (name, callback) => listeners.set(name, callback),
  };
  const auth = {
    init: async () => ({ state: auth.getState(), user }),
    refresh: async () => ({ state: auth.getState(), user }),
    getState: () => (user ? 'authenticated' : 'unauthenticated'),
    getUser: () => user,
    isAuthenticated: () => Boolean(user),
    onchange: callback => {
      authListener = callback;
      callback(user);
    },
  };
  const window = {
    __authState: auth,
    addEventListener: (name, callback) => listeners.set(name, callback),
  };
  const fetch = (url, options) => new Promise(resolve => requests.push({ url, options, resolve }));
  runInNewContext(source, { document, window, fetch, AbortController });

  return {
    document,
    status,
    entry,
    requests,
    setUser: nextUser => {
      user = nextUser;
      authListener(user);
    },
    emit: (name, event = {}) => listeners.get(name)(event),
    respond: async (index, body, code = 200) => {
      requests[index].resolve({ ok: code === 200, status: code, json: async () => body });
      await tick();
    },
  };
}

test('the public page ships no direct private route or active preview CTA without script', () => {
  const anchor = page.match(/<a[^>]+id="exchange-preview-entry"[^>]*>/)[0];
  expect(anchor).toContain('hidden');
  expect(anchor).not.toContain('href=');
  expect(page).not.toMatch(/href="\/exchange(?:-admin)?"/);
  expect(page).toContain(
    'All preview transactions are simulated. No real credits or funds can be transferred.'
  );
  expect(page.match(/href="\/exchange-info"/g)).toHaveLength(2);
});

test.each([200, 404])(
  'disabled availability (%i) publishes no private URL or navigation request',
  async code => {
    const app = setup(buyer);
    expect(app.requests[0].url).toBe(availability);
    await app.respond(0, { available: false }, code);
    expect(app.status.textContent).toBe('The preview is not yet open.');
    expect(app.entry.hidden).toBe(true);
    expect(app.entry.getAttribute('href')).toBeNull();
    expect(app.requests).toHaveLength(1);
  }
);

test('enabled availability shows the guest sign-in entry but never requests private navigation', async () => {
  const app = setup();
  expect(app.requests[0].options).toMatchObject({
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
  });
  await app.respond(0, { available: true });
  expect(app.entry.hidden).toBe(false);
  expect(app.entry.textContent).toBe('Sign in to preview');
  expect(app.entry.getAttribute('href')).toBe('/auth?redirect=%2Fexchange-info');
  expect(app.requests).toHaveLength(1);
});

test.each([
  [buyer, '/exchange', false, 'Open Exchange preview'],
  [reviewer, '/exchange-admin', false, 'Open reviewer preview'],
  [reviewer, '/exchange-admin', true, 'Verify and open preview'],
])(
  'only affirmative canonical grants create an authorised entry (%j)',
  async (actor, target, requiresReauth, label) => {
    const app = setup(actor);
    await app.respond(0, { available: true });
    expect(app.entry.hidden).toBe(true);
    expect(app.requests[1].url).toBe(navigation);
    await app.respond(1, { eligible: true, target, requiresReauth });
    expect(app.entry.hidden).toBe(false);
    expect(app.entry.getAttribute('href')).toBe(target);
    expect(app.entry.textContent).toBe(label);
  }
);

test('signed-in outsider remains on the information page with no workspace link', async () => {
  const app = setup(buyer);
  await app.respond(0, { available: true });
  await app.respond(1, { eligible: false }, 404);
  expect(app.status.textContent).toBe('Your account does not have preview access.');
  expect(app.entry.hidden).toBe(true);
  expect(app.entry.getAttribute('href')).toBeNull();
});

test.each(['https://example.org/exchange', '/exchange?fake=true', '//example.org/exchange'])(
  'ignores noncanonical target %s',
  async target => {
    const app = setup(buyer);
    await app.respond(0, { available: true });
    await app.respond(1, { eligible: true, target });
    expect(app.entry.hidden).toBe(true);
    expect(app.entry.getAttribute('href')).toBeNull();
  }
);

test('a late positive grant cannot survive switching accounts', async () => {
  const app = setup(buyer);
  await app.respond(0, { available: true });
  app.setUser(reviewer);
  expect(app.requests[1].options.signal.aborted).toBe(true);
  await app.respond(1, { eligible: true, target: '/exchange' });
  expect(app.entry.hidden).toBe(true);
  await app.respond(2, { available: true });
  await app.respond(3, { eligible: false }, 404);
  expect(app.entry.getAttribute('href')).toBeNull();
});

test('BFCache restoration requires fresh availability and a fresh account grant', async () => {
  const app = setup(buyer);
  await app.respond(0, { available: true });
  await app.respond(1, { eligible: true, target: '/exchange' });
  app.document.activeElement = app.entry;
  app.emit('pagehide');
  expect(app.entry.hidden).toBe(true);
  expect(app.entry.getAttribute('href')).toBeNull();
  expect(app.document.activeElement).toBe(app.status);
  app.emit('pageshow', { persisted: true });
  await tick();
  expect(app.requests[2].url).toBe(availability);
  await app.respond(2, { available: true });
  expect(app.entry.hidden).toBe(true);
  await app.respond(3, { eligible: true, target: '/exchange' });
  expect(app.entry.getAttribute('href')).toBe('/exchange');
});

test('availability failures are fail-closed and never send the guest to a missing workspace', async () => {
  const app = setup();
  await app.respond(0, {}, 503);
  expect(app.status.textContent).toContain('could not be verified');
  expect(app.entry.hidden).toBe(true);
  expect(app.requests).toHaveLength(1);
});

test('a new sign-in after cross-tab logout requires a fresh account check and grant', async () => {
  const app = setup(buyer);
  await app.respond(0, { available: true });
  app.emit('storage', { key: 'eventflow_logout', newValue: '1' });
  expect(app.requests[1].options.signal.aborted).toBe(true);
  app.setUser(null);
  await app.respond(1, { eligible: true, target: '/exchange' });
  expect(app.entry.getAttribute('href')).toBeNull();

  app.setUser(reviewer);
  app.emit('storage', { key: 'ef_auth_hint', newValue: 'admin' });
  await tick();
  expect(app.entry.getAttribute('href')).toBeNull();
  expect(app.requests.at(-1).url).toBe(availability);
  await app.respond(app.requests.length - 1, { available: true });
  expect(app.requests.at(-1).url).toBe(navigation);
  expect(app.entry.getAttribute('href')).toBeNull();
  await app.respond(app.requests.length - 1, { eligible: true, target: '/exchange-admin' });
  expect(app.entry.getAttribute('href')).toBe('/exchange-admin');
});
