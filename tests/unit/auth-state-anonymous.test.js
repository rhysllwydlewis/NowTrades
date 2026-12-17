'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { runInNewContext } = require('node:vm');

const script = fs.readFileSync(
  path.join(__dirname, '../../public/assets/js/utils/auth-state.js'),
  'utf8'
);

test.each([
  [{ user: null }, 'project-draft'],
  [{ user: null, restricted: 'suspended' }, null],
])('a successful session check with %j is anonymous', async (response, expectedDraft) => {
  function storage() {
    const entries = new Map();
    return {
      setItem: (key, value) => entries.set(key, value),
      removeItem: key => entries.delete(key),
      getItem: key => entries.get(key) ?? null,
      clear: () => entries.clear(),
    };
  }

  const window = {
    addEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
    location: { hostname: 'nowtrades.test' },
  };
  const sessionStorage = storage();
  sessionStorage.setItem('nowtrades-project-draft-v1', 'project-draft');
  sessionStorage.setItem('earlier-account-data', 'stale');
  runInNewContext(script, {
    window,
    CustomEvent: function CustomEvent(type, data) {
      this.type = type;
      this.detail = data.detail;
    },
    console,
    document: { readyState: 'loading', addEventListener: jest.fn() },
    sessionStorage,
    localStorage: storage(),
    fetch: jest.fn(async () => ({ ok: true, status: 200, json: async () => response })),
  });
  expect(await window.AuthStateManager.init()).toEqual({ state: 'unauthenticated', user: null });
  expect(window.AuthStateManager.isAuthenticated()).toBe(false);
  expect(window.dispatchEvent).toHaveBeenCalledTimes(1);
  expect(window.dispatchEvent).toHaveBeenCalledWith(
    expect.objectContaining({ type: '__auth-state-updated', detail: { user: null } })
  );
  expect(sessionStorage.getItem('nowtrades-project-draft-v1')).toBe(expectedDraft);
  expect(sessionStorage.getItem('earlier-account-data')).toBeNull();
});
