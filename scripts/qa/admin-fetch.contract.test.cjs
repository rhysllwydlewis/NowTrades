'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// A controlled Fetch/DOM harness exercises the real browser script without starting
// an app, performing outbound requests, or requiring third-party credentials.
// Optionally compare against another Git revision's exported script.
const sourcePath =
  process.env.ADMIN_SHARED_FILE ||
  path.resolve(__dirname, '../../public/assets/js/admin-shared.js');
const source = fs.readFileSync(sourcePath, 'utf8');

const plain = value => JSON.parse(JSON.stringify(value));
const ignore = () => undefined;
const json = (status, data) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const text = (status, data) =>
  new Response(data, { status, headers: { 'content-type': 'text/plain' } });

function browser(...responses) {
  const calls = [];
  const timeoutArms = [];
  const pauses = [];
  const cleared = [];
  const toasts = [];
  const window = { __CSRF_TOKEN__: 'fixture-token', location: { pathname: '/admin-tickets' } };
  const fetch = (url, opts) => {
    calls.push({ url, opts });
    assert.ok(responses.length, 'unexpected extra fetch');
    const next = responses.shift();
    if (typeof next === 'function') return next(opts);
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next);
  };
  vm.runInNewContext(
    source,
    {
      AbortController,
      Error,
      TypeError,
      window,
      fetch,
      document: { readyState: 'loading', addEventListener: ignore },
      localStorage: {
        getItem() {
          return null;
        },
      },
      Toast: {
        error(value) {
          toasts.push(value);
        },
      },
      console: { log: ignore, error: ignore, warn: ignore },
      setTimeout(fn, delay) {
        const timer = { delay, cleared: false };
        // Request timers are either default 10s or our explicit test values <=37.
        if (delay >= 1000 && delay <= 5000) {
          pauses.push(delay);
          queueMicrotask(fn);
        } else {
          timeoutArms.push(delay);
          if (delay === 37)
            queueMicrotask(() => {
              if (!timer.cleared) fn();
            });
        }
        return timer;
      },
      clearTimeout(timer) {
        timer.cleared = true;
        cleared.push(timer.delay);
      },
    },
    { filename: sourcePath }
  );
  return {
    api: window.AdminShared.adminFetchWithTimeout,
    window,
    calls,
    timeoutArms,
    pauses,
    cleared,
    toasts,
  };
}
test('200 JSON gets returned; default GET includes cookies and a 10s abort signal', async () => {
  const harness = browser(json(200, { ok: true }));
  assert.deepEqual(await harness.api('/api/admin/metrics'), { ok: true });
  assert.equal(harness.calls[0].opts.method, 'GET');
  assert.equal(harness.calls[0].opts.credentials, 'include');
  assert.ok(harness.calls[0].opts.signal instanceof AbortSignal);
  assert.equal(harness.calls[0].opts.headers['Content-Type'], 'application/json');
  assert.equal(typeof harness.calls[0].opts.headers['X-CSRF-Token'], 'undefined');
  assert.deepEqual(harness.timeoutArms, [10000]);
  assert.deepEqual(harness.cleared, [10000]);
});
test('200 plain text and text containing JSON are both decoded', async () => {
  const harness = browser(text(200, 'ready'), text(200, '{"shape":"from-text"}'));
  assert.deepEqual(plain(await harness.api('/api/admin/plain')), { message: 'ready' });
  assert.deepEqual(plain(await harness.api('/api/admin/text-json')), { shape: 'from-text' });
});
test('POST body serializes, forwards custom headers, and adds operator CSRF token', async () => {
  const harness = browser(json(200, {}), json(200, {}));
  await harness.api('/api/admin/update', {
    method: 'post',
    body: { example: 'fixture' },
    timeout: 31,
    headers: { 'X-Test': 'fixture-header' },
  });
  await harness.api('/api/admin/raw', { method: 'PATCH', body: '{"raw":true}' });
  assert.equal(harness.calls[0].opts.body, '{"example":"fixture"}');
  assert.equal(harness.calls[0].opts.headers['X-Test'], 'fixture-header');
  assert.equal(harness.calls[0].opts.headers['X-CSRF-Token'], 'fixture-token');
  assert.equal(harness.calls[1].opts.body, '{"raw":true}');
  assert.deepEqual(harness.timeoutArms, [31, 10000]);
  assert.deepEqual(harness.cleared, [31, 10000]);
});
test('401 immediately redirects to local sign-in and never retries', async () => {
  const harness = browser(json(401, {}));
  await assert.rejects(harness.api('/api/admin/metrics', { retries: 3 }), /Authentication required/);
  assert.equal(harness.window.location.href, '/auth?redirect=%2Fadmin-tickets');
  assert.equal(harness.calls.length, 1);
  assert.deepEqual(harness.pauses, []);
});
test('403 raises permission toast and never retries or redirects', async () => {
  const harness = browser(json(403, {}));
  await assert.rejects(
    harness.api('/api/admin/metrics', { retries: 3 }),
    /Forbidden: Insufficient permissions/
  );
  assert.equal(typeof harness.window.location.href, 'undefined');
  assert.deepEqual(harness.toasts, ['You do not have permission to perform this action']);
  assert.equal(harness.calls.length, 1);
});
test('424 passes parsed dependency data through without retry', async () => {
  const harness = browser(json(424, { error: 'Fixture unavailable', service: 'fixture' }));
  assert.deepEqual(await harness.api('/api/admin/dependency', { retries: 2 }), {
    error: 'Fixture unavailable',
    service: 'fixture',
  });
  assert.equal(harness.calls.length, 1);
});
test('404 preserves status and data while avoiding retries', async () => {
  const harness = browser(json(404, { error: 'Fixture not found' }));
  await assert.rejects(harness.api('/api/admin/missing', { retries: 3 }), {
    message: 'Fixture not found',
    status: 404,
    data: { error: 'Fixture not found' },
  });
  assert.equal(harness.calls.length, 1);
  assert.deepEqual(harness.pauses, []);
});
test('429 and 408 retry with bounded waits and eventually return data', async () => {
  const harness = browser(
    json(429, { error: 'Slow down' }),
    json(408, { error: 'Interrupted' }),
    json(200, { ok: true })
  );
  assert.deepEqual(await harness.api('/api/admin/metrics', { retries: 2 }), { ok: true });
  assert.equal(harness.calls.length, 3);
  assert.deepEqual(harness.pauses, [1000, 2000]);
});
test('5xx retries have an exponential delay capped at five seconds and preserve final error', async () => {
  const harness = browser(
    ...Array.from({ length: 6 }, (_, idx) => json(503, { message: `Fixture retry ${idx}` }))
  );
  await assert.rejects(harness.api('/api/admin/example', { retries: 5 }), {
    message: 'Fixture retry 5',
    status: 503,
    data: { message: 'Fixture retry 5' },
  });
  assert.equal(harness.calls.length, 6);
  assert.deepEqual(harness.pauses, [1000, 2000, 4000, 5000, 5000]);
});
test('fetch aborts on the configured timeout and maps to an actionable error', async () => {
  const harness = browser(
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          const error = new Error('Fixture aborted');
          error.name = 'AbortError';
          reject(error);
        });
      })
  );
  await assert.rejects(harness.api('/api/admin/slow', { timeout: 37 }), /Request timed out after 37ms/);
  assert.equal(harness.calls[0].opts.signal.aborted, true);
  assert.deepEqual(harness.cleared, [37]);
});
test('network TypeError is normalized and retried', async () => {
  const harness = browser(new TypeError('fixture offline'), json(200, { ok: true }));
  assert.deepEqual(await harness.api('/api/admin/reconnected', { retries: 1 }), { ok: true });
  assert.deepEqual(harness.pauses, [1000]);
});
