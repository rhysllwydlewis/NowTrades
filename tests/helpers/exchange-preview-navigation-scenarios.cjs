'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const { JSDOM } = require('jsdom');

const publicRoot = path.join(__dirname, '../../public');
const html = fs.readFileSync(path.join(publicRoot, 'index.html'), 'utf8');
const scripts = ['utils/auth-state.js', 'navbar.js', 'burger-menu.js'].map(file =>
  fs.readFileSync(path.join(publicRoot, 'assets/js', file), 'utf8')
);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const response = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
const participant = { id: 'participant-a', role: 'customer' };
const admin = { id: 'admin-b', role: 'admin' };
const mobileLink = '#ef-mobile-exchange-preview';
const desktopLink = '#ef-desktop-exchange-preview';
const eligible = target => ({ eligible: true, target, requiresReauth: false });
const instances = [];

function setup({ host = 'localhost:3000', user = participant, pendingAuth = false, hint } = {}) {
  const dom = new JSDOM(html, {
    url: `http://${host}/`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  instances.push(dom);
  const { window } = dom;
  const { document } = window;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  // jsdom does not perform layout; actual disclosure state is still exercised.
  window.HTMLElement.prototype.getClientRects = function () {
    return this.style.display === 'none' ? [] : [{}];
  };
  if (hint) {
    window.localStorage.setItem('ef_auth_hint', hint);
  }
  const requests = [];
  let settleAuth = null;
  const authResponse = pendingAuth
    ? new Promise(resolve => {
        settleAuth = resolve;
      })
    : Promise.resolve(response({ user }));
  window.fetch = (url, options) => {
    if (url === '/api/v1/auth/me') {
      return authResponse;
    }
    if (url === '/api/exchange/v1/navigation') {
      // Simulate an aborted network operation still resolving: correctness
      // must also depend on the current request and account, not just abort().
      return new Promise(resolve => requests.push({ options, resolve }));
    }
    if (url === '/api/v1/auth/logout') {
      return new Promise(() => {});
    }
    return Promise.resolve(response({ csrfToken: 'synthetic-test-token' }));
  };
  for (const script of scripts) {
    vm.runInContext(script, dom.getInternalVMContext());
  }
  const find = selector => document.querySelector(selector);
  return {
    window,
    document,
    requests,
    find,
    resolveAuth: value => settleAuth(response({ user: value })),
    openMobile: () => find('#ef-mobile-toggle').click(),
    toggleDesktop: () => find('.ef-nav-more summary').click(),
    finish: async (request, payload, status = 200) => {
      requests[request].resolve(response(payload, status));
      await tick();
    },
  };
}

afterEach(() => {
  instances.splice(0).forEach(dom => dom.window.close());
});

test('mobile link requires an affirmative same-origin response with every new opening', async () => {
  const app = setup();
  await tick();
  assert.equal(app.find(mobileLink), null);
  assert.equal(app.requests.length, 0);
  app.openMobile();
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].options.credentials, 'same-origin');
  assert.equal(app.requests[0].options.cache, 'no-store');
  assert.equal(app.requests[0].options.redirect, 'error');
  await app.finish(0, eligible('/exchange'));
  assert.equal(app.find(mobileLink).getAttribute('href'), '/exchange');
  assert.equal(app.find(mobileLink).textContent, 'Exchange preview');
  assert.equal(app.find(mobileLink).rel, 'nofollow');
  assert.equal(app.find(desktopLink), null);
  app.openMobile();
  assert.equal(app.find(mobileLink), null);
  app.openMobile();
  assert.equal(app.requests.length, 2);
  await app.finish(1, eligible('/exchange'), 404);
  assert.equal(app.find(mobileLink), null);
});

test('an auth hint cannot reveal or even request private preview access', async () => {
  const app = setup({ pendingAuth: true, user: null, hint: 'supplier' });
  await tick();
  app.openMobile();
  assert.equal(app.requests.length, 0);
  assert.equal(app.find(mobileLink), null);
  app.resolveAuth(null);
  await tick();
  assert.equal(app.requests.length, 0);
  assert.equal(app.find(mobileLink), null);
});

for (const host of ['nowtrades.com', 'nowtrades-demo.onrender.com']) {
  test(`non-loopback host ${host} never requests entitlement`, async () => {
    const app = setup({ host });
    await tick();
    app.openMobile();
    app.toggleDesktop();
    await tick();
    assert.equal(app.requests.length, 0);
    assert.equal(app.find(mobileLink), null);
    assert.equal(app.find(desktopLink), null);
  });
}

for (const target of [
  'https://example.com/exchange',
  '/exchange?preview=true',
  '//localhost/exchange',
]) {
  test(`rejects noncanonical path ${target}`, async () => {
    const app = setup();
    await tick();
    app.openMobile();
    await app.finish(0, eligible(target));
    assert.equal(app.find(mobileLink), null);
  });
}

test('desktop admin link is ephemeral, keyboard dismissal restores focus', async () => {
  const app = setup({ user: admin });
  await tick();
  app.toggleDesktop();
  await tick();
  await app.finish(0, { ...eligible('/exchange-admin'), requiresReauth: true });
  const link = app.find(desktopLink);
  assert.equal(link.getAttribute('href'), '/exchange-admin');
  assert.equal(link.textContent, 'Exchange admin preview');
  link.focus();
  link.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(app.find(desktopLink), null);
  assert.equal(app.find('.ef-nav-more').open, false);
  assert.equal(app.document.activeElement, app.find('.ef-nav-more summary'));
  await tick();
  app.toggleDesktop();
  await tick();
  assert.equal(app.requests.length, 2);
  app.toggleDesktop();
  assert.equal(app.requests[1].options.signal.aborted, true);
  await app.finish(1, eligible('/exchange-admin'));
  assert.equal(app.find(desktopLink), null);
});

test('same-state account switches clear accepted links and invalidate earlier pending responses', async () => {
  const app = setup();
  await tick();
  app.openMobile();
  let changed = 0;
  app.window.AuthStateManager.onchange(() => {
    changed += 1;
  });
  app.window.AuthStateManager.setUser({ ...participant });
  assert.equal(changed, 1); // Initial subscription only.
  app.window.AuthStateManager.setUser(admin);
  assert.equal(changed, 2);
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[0].options.signal.aborted, true);
  await app.finish(0, eligible('/exchange'));
  assert.equal(app.find(mobileLink), null);
  await app.finish(1, eligible('/exchange-admin'));
  assert.equal(app.find(mobileLink).getAttribute('href'), '/exchange-admin');
  app.window.AuthStateManager.setUser(null);
  assert.equal(app.find(mobileLink), null);
});

test('closing the drawer and pagehide scrub in-flight or visible private links', async () => {
  const app = setup();
  await tick();
  app.openMobile();
  app.openMobile();
  assert.equal(app.requests[0].options.signal.aborted, true);
  await app.finish(0, eligible('/exchange'));
  assert.equal(app.find(mobileLink), null);
  app.openMobile();
  await app.finish(1, eligible('/exchange'));
  assert.ok(app.find(mobileLink));
  app.window.dispatchEvent(new app.window.Event('pagehide'));
  assert.equal(app.find(mobileLink), null);
  app.window.AuthStateManager.setUser(admin);
  assert.equal(app.requests.length, 2);
});

test('cross-tab session changes and an explicit logout remove the link synchronously', async () => {
  const app = setup();
  await tick();
  app.openMobile();
  await app.finish(0, eligible('/exchange'));
  app.window.dispatchEvent(new app.window.StorageEvent('storage', { key: 'user', newValue: null }));
  assert.equal(app.find(mobileLink), null);
  await tick();
  app.openMobile();
  app.openMobile();
  await app.finish(1, eligible('/exchange'));
  assert.ok(app.find(mobileLink));
  app.window.__eventflow_logout();
  assert.equal(app.find(mobileLink), null);
  app.openMobile();
  app.openMobile();
  assert.equal(app.requests.length, 2);
});
