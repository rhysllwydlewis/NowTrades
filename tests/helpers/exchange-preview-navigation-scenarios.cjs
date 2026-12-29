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
  const authRequests = [];
  const logoutRequests = [];
  let holdAuth = pendingAuth;
  window.fetch = (url, options) => {
    if (url === '/api/v1/auth/me') {
      return holdAuth
        ? new Promise(resolve => authRequests.push(resolve))
        : Promise.resolve(response({ user }));
    }
    if (url === '/api/exchange/v1/navigation') {
      // Simulate an aborted network operation still resolving: correctness
      // must also depend on the current request and account, not just abort().
      return new Promise(resolve => requests.push({ options, resolve }));
    }
    if (url === '/api/v1/auth/logout') {
      return new Promise(resolve => logoutRequests.push(resolve));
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
    authRequests,
    logoutRequests,
    find,
    holdAuth: () => {
      holdAuth = true;
    },
    resolveAuth: value => authRequests[0](response({ user: value })),
    finishAuth: (index, value, status = 200) =>
      authRequests[index](response({ user: value }, status)),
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

test('cross-tab account changes and sign-out remove the old link; only confirmed sign-out clears drafts', async () => {
  const app = setup();
  await tick();
  app.openMobile();
  await app.finish(0, eligible('/exchange'));
  app.window.dispatchEvent(new app.window.StorageEvent('storage', { key: 'user', newValue: null }));
  assert.equal(app.find(mobileLink), null);
  await tick();
  // The still-open drawer revalidates without another click. Use the newest
  // request rather than approving one from a previous disclosure epoch.
  const fresh = app.requests.length - 1;
  assert.ok(fresh > 0);
  await app.finish(fresh, eligible('/exchange'));
  assert.ok(app.find(mobileLink));
  app.window.sessionStorage.setItem('nowtrades-project-draft-v1', 'synthetic draft');
  const pending = app.window.__eventflow_logout();
  assert.equal(app.find(mobileLink), null);
  assert.equal(app.window.localStorage.getItem('eventflow_logout'), null);
  assert.equal(app.window.sessionStorage.getItem('nowtrades-project-draft-v1'), 'synthetic draft');
  await tick();
  assert.equal(app.logoutRequests.length, 1);
  app.logoutRequests[0](response({ ok: true }));
  await pending;
  assert.match(app.window.localStorage.getItem('eventflow_logout'), /^\d+$/);
  assert.equal(app.window.sessionStorage.getItem('nowtrades-project-draft-v1'), null);
  assert.equal(app.find(mobileLink), null);
});

test('a slower older auth refresh cannot resurrect an old account or overwrite newer storage', async () => {
  const app = setup();
  await tick();
  const auth = app.window.AuthStateManager;
  app.holdAuth();
  const older = auth.refresh();
  const newer = auth.refresh();
  assert.equal(app.authRequests.length, 2);
  app.finishAuth(1, admin);
  await newer;
  app.window.localStorage.setItem('eventflow_custom_budget', 'new-account-draft');
  app.finishAuth(0, participant);
  const staleResult = await older;
  assert.equal(auth.getUser().id, admin.id);
  assert.equal(staleResult.user.id, admin.id);
  assert.equal(auth.initPromise, null);
  assert.equal(app.window.localStorage.getItem('eventflow_device_data_owner'), admin.id);
  assert.equal(app.window.localStorage.getItem('eventflow_custom_budget'), 'new-account-draft');
});

test('a superseded response body waits for the newest check without clearing its pending state', async () => {
  const app = setup();
  await tick();
  const auth = app.window.AuthStateManager;
  app.holdAuth();
  const older = auth.refresh();
  let resolveBody;
  app.authRequests[0]({
    ok: true,
    status: 200,
    json: () =>
      new Promise(resolve => {
        resolveBody = resolve;
      }),
  });
  await tick();
  const newest = auth.refresh();
  const newestPending = auth.initPromise;
  resolveBody({ user: participant });
  await tick();
  assert.equal(auth.initPromise, newestPending);
  assert.equal(auth.initialized, false);
  app.finishAuth(1, admin);
  assert.equal((await newest).user.id, admin.id);
  assert.equal((await older).user.id, admin.id);
  assert.equal(auth.initialized, true);
});

test('a stale denied auth response cannot purge the newer account and its tab data', async () => {
  const app = setup();
  await tick();
  const auth = app.window.AuthStateManager;
  app.holdAuth();
  const earlier = auth.refresh();
  auth.setUser(admin);
  app.window.sessionStorage.setItem('new-tab-data', 'keep-artifact');
  app.finishAuth(0, null, 403);
  const result = await earlier;
  assert.equal(result.user.id, admin.id);
  assert.equal(auth.getUser().id, admin.id);
  assert.equal(app.window.sessionStorage.getItem('new-tab-data'), 'keep-artifact');
});

test('explicit manager logout wins over a delayed successful auth check', async () => {
  const app = setup();
  await tick();
  const auth = app.window.AuthStateManager;
  app.openMobile();
  await app.finish(0, eligible('/exchange'));
  app.holdAuth();
  const older = auth.refresh();
  auth.logout();
  assert.equal(app.find(mobileLink), null);
  app.finishAuth(0, participant);
  const staleResult = await older;
  assert.equal(staleResult.user, null);
  assert.equal(auth.getUser(), null);
  assert.equal(auth.initialized, true);
  assert.equal(app.requests.length, 1);
});

test('an already open More disclosure rechecks entitlement when returning to desktop', async () => {
  const app = setup();
  await tick();
  app.toggleDesktop();
  await tick();
  await app.finish(0, eligible('/exchange'));
  assert.ok(app.find(desktopLink));
  const panel = app.find('.ef-nav-more-panel');
  panel.style.display = 'none';
  app.window.dispatchEvent(new app.window.Event('resize'));
  assert.equal(app.find(desktopLink), null);
  assert.equal(app.find('.ef-nav-more').open, true);
  panel.style.display = '';
  app.window.dispatchEvent(new app.window.Event('resize'));
  app.window.dispatchEvent(new app.window.Event('resize'));
  assert.equal(app.requests.length, 2);
  await app.finish(1, eligible('/exchange'));
  assert.ok(app.find(desktopLink));
  // Responsive CSS may have sent keyboard focus to the document body.
  app.document.body.tabIndex = -1;
  app.document.body.focus();
  app.document.body.dispatchEvent(
    new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  );
  assert.equal(app.find(desktopLink), null);
  assert.equal(app.find('.ef-nav-more').open, false);
  assert.equal(app.document.activeElement, app.find('.ef-nav-more summary'));
});

test('desktop Escape fallback yields to an open modal', async () => {
  const app = setup();
  await tick();
  app.toggleDesktop();
  await tick();
  await app.finish(0, eligible('/exchange'));
  const dialog = app.document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  const modalButton = app.document.createElement('button');
  dialog.appendChild(modalButton);
  app.document.body.appendChild(dialog);
  modalButton.focus();
  const escape = new app.window.KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  modalButton.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, false);
  assert.equal(app.document.activeElement, modalButton);
  assert.ok(app.find(desktopLink));
  assert.equal(app.find('.ef-nav-more').open, true);
});

test('off-screen or transparent pre-rendered drawers cannot suppress desktop More Escape', async () => {
  const app = setup({ host: 'nowtrades.com' });
  await tick();
  const more = app.find('.ef-nav-more');
  const summary = more.querySelector('summary');
  const pricing = more.querySelector('a[href="/pricing"]');
  const drawer = app.document.createElement('div');
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'true');
  drawer.getBoundingClientRect = () => ({
    left: app.window.innerWidth,
    top: 0,
    right: app.window.innerWidth + 400,
    bottom: 600,
    width: 400,
    height: 600,
  });
  app.document.body.appendChild(drawer);
  app.toggleDesktop();
  await tick();
  pricing.focus();
  pricing.dispatchEvent(
    new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  );
  assert.equal(more.open, false);
  assert.equal(app.document.activeElement, summary);

  // The document fallback must ignore that same off-screen drawer.
  app.toggleDesktop();
  await tick();
  app.document.body.tabIndex = -1;
  app.document.body.focus();
  app.document.body.dispatchEvent(
    new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  );
  assert.equal(more.open, false);
  assert.equal(app.document.activeElement, summary);

  // It must also ignore a viewport-sized dialog hidden by parent opacity.
  const hiddenParent = app.document.createElement('div');
  hiddenParent.style.opacity = '0';
  hiddenParent.appendChild(drawer);
  app.document.body.appendChild(hiddenParent);
  drawer.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: 400,
    bottom: 600,
    width: 400,
    height: 600,
  });
  app.toggleDesktop();
  await tick();
  app.document.body.focus();
  app.document.body.dispatchEvent(
    new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  );
  assert.equal(more.open, false);
  assert.equal(app.document.activeElement, summary);

  hiddenParent.style.opacity = '1';
  app.toggleDesktop();
  await tick();
  app.document.body.focus();
  app.document.body.dispatchEvent(
    new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  );
  assert.equal(more.open, true, 'genuinely visible modal retains document Escape priority');
  // When focus is actually in More, its scoped Escape remains authoritative.
  pricing.focus();
  pricing.dispatchEvent(
    new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  );
  assert.equal(more.open, false);
});

test('a BFCache restore does not show an old preview before fresh session authorisation', async () => {
  const app = setup();
  await tick();
  app.openMobile();
  await app.finish(0, eligible('/exchange'));
  app.window.dispatchEvent(new app.window.Event('pagehide'));
  assert.equal(app.find(mobileLink), null);
  app.holdAuth();
  const restored = new app.window.PageTransitionEvent('pageshow', { persisted: true });
  app.window.dispatchEvent(restored);
  assert.equal(app.authRequests.length, 1);
  assert.equal(app.find(mobileLink), null);
  app.finishAuth(0, null, 401);
  await tick();
  assert.equal(app.requests.length, 1);
  assert.equal(app.find(mobileLink), null);
});

test('a BFCache restore of an authorised session still requires a fresh preview grant', async () => {
  const app = setup();
  await tick();
  app.openMobile();
  await app.finish(0, eligible('/exchange'));
  app.window.dispatchEvent(new app.window.Event('pagehide'));
  app.holdAuth();
  app.window.dispatchEvent(new app.window.PageTransitionEvent('pageshow', { persisted: true }));
  assert.equal(app.find(mobileLink), null);
  app.finishAuth(0, participant);
  await tick();
  assert.equal(app.requests.length, 2);
  assert.equal(app.find(mobileLink), null);
  await app.finish(1, eligible('/exchange'));
  assert.equal(app.find(mobileLink).getAttribute('href'), '/exchange');
});

test('the legacy logout marker invalidates an in-flight grant and a verified guest cannot restore it', async () => {
  const app = setup({ user: admin });
  await tick();
  assert.equal(app.window.localStorage.getItem('user'), null);
  app.openMobile();
  app.holdAuth();
  app.window.dispatchEvent(
    new app.window.StorageEvent('storage', { key: 'eventflow_logout', newValue: '1' })
  );
  assert.equal(app.requests[0].options.signal.aborted, true);
  await app.finish(0, eligible('/exchange-admin'));
  assert.equal(app.find(mobileLink), null);
  assert.equal(app.requests.length, 1);
  app.finishAuth(0, null);
  await tick();
  app.openMobile();
  app.openMobile();
  assert.equal(app.requests.length, 1);
  assert.equal(app.find(mobileLink), null);
});

test('a still-authenticated legacy marker needs a new identity check and a new grant', async () => {
  const app = setup({ user: admin });
  await tick();
  app.openMobile();
  await app.finish(0, eligible('/exchange-admin'));
  assert.ok(app.find(mobileLink));
  app.holdAuth();
  app.window.dispatchEvent(
    new app.window.StorageEvent('storage', { key: 'eventflow_logout', newValue: '1' })
  );
  assert.equal(app.find(mobileLink), null);
  assert.equal(app.requests.length, 1);
  app.finishAuth(0, admin);
  await tick();
  assert.equal(app.find(mobileLink), null);
  const fresh = app.requests.length - 1;
  assert.ok(fresh > 0);
  await app.finish(fresh, { eligible: false }, 404);
  assert.equal(app.find(mobileLink), null);
});

test('a role change for the same account revokes the old menu link and requires a fresh grant', async () => {
  const app = setup({ user: admin });
  await tick();
  app.openMobile();
  await app.finish(0, eligible('/exchange-admin'));
  assert.ok(app.find(mobileLink));
  app.window.AuthStateManager.setUser({ ...admin, role: 'customer' });
  assert.equal(app.find(mobileLink), null);
  assert.equal(app.requests.length, 2);
  await app.finish(1, { eligible: false });
  assert.equal(app.find(mobileLink), null);
});
