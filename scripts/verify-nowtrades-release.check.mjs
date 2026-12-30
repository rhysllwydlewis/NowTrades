import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { approvedTarget, verifyRelease } from './verify-nowtrades-release.mjs';

const ready = {
  status: 'ready',
  services: {
    activeBackend: 'postgresql', database: 'connected', databaseInitialized: true,
    messagingQueue: {
      ready: true, mode: 'redis', producer: 'ready', worker: 'healthy', workerHeartbeatAgeMs: 0,
    },
  },
};

const origin = 'https://nowtrades.com';
const staging = 'https://nowtrades-demo.onrender.com';
const sha = 'a'.repeat(40);
const html =
  '<title>NowTrades | Find local trades</title><link rel="canonical" href="https://nowtrades.com/"><link rel="stylesheet" href="/assets/css/nowtrades-home.css">';
const responseJson = value => Response.json(value);
const responseHtml = value => new Response(value, { headers: { 'content-type': 'text/html' } });

function productionFixture(overrides = {}) {
  const requests = [];
  const paths = {
    '/deployment.json': () => responseJson({ commit: sha }),
    '/api/ready': () => responseJson(ready),
    '/api/health': () => responseJson({ status: 'ok' }),
    '/api/config': () => responseJson({}),
    '/': () => responseHtml(html),
    '/assets/css/nowtrades-home.css': () =>
      new Response('body{}', { headers: { 'content-type': 'text/css' } }),
    '/dashboard/customer': () => new Response(null, { status: 401 }),
    '/dashboard/supplier': () => new Response(null, { status: 403 }),
    '/admin': () => new Response(null, { status: 302, headers: { location: '/auth' } }),
    ...overrides,
  };
  const request = (url, options) => {
    assert.equal(options.method, 'GET');
    assert.ok(['error', 'manual'].includes(options.redirect));
    assert.ok(options.signal instanceof AbortSignal);
    requests.push(url);
    if (url.origin !== origin) {
      assert.equal(url.pathname, '/pricing');
      return new Response(null, {
        status: 308,
        headers: { location: origin + url.pathname + url.search },
      });
    }
    return paths[url.pathname]();
  };
  const logs = [];
  return { requests, request, pause: () => Promise.resolve(), log: message => logs.push(message) };
}

test('rejects invalid destinations and revisions before any requests', async () => {
  for (const [environment, url, revision] of [
    ['production', 'https://example.invalid', sha],
    ['production', 'http://nowtrades.com', sha],
    ['production', 'https://nowtrades.com@example.invalid', sha],
    ['production', `${origin}/?secret=private`, sha],
    ['production', `${origin}\n`, sha],
    ['production', origin, `${sha}\n`],
    ['production', staging, sha],
    ['staging', origin, sha],
    ['staging', `${staging}/anything`, sha],
    ['unknown', origin, sha],
  ]) {
    let sent = false;
    await assert.rejects(
      verifyRelease(environment, url, revision, {
        request: () => {
          sent = true;
        },
      })
    );
    assert.equal(sent, false);
  }
  assert.equal(
    approvedTarget('production', 'https://www.nowtrades.com/', sha).origin,
    'https://www.nowtrades.com'
  );
  assert.equal(approvedTarget('staging', `${staging}/`, sha).origin, staging);
});

test('retries exact identity and readiness, then performs full production smoke and final identity recheck', async () => {
  let identity = 0;
  let readiness = 0;
  const fixture = productionFixture({
    '/deployment.json': () => responseJson({ commit: ++identity === 1 ? 'b'.repeat(40) : sha }),
    '/api/ready': () => responseJson(++readiness === 1 ? { status: 'ready' } : ready),
  });
  await verifyRelease('production', origin, sha, fixture);
  assert.equal(identity, 4);
  assert.equal(readiness, 3);
  assert.equal(fixture.requests.filter(url => url.pathname === '/api/config').length, 1);
  assert.ok(fixture.requests.some(url => url.pathname === '/admin'));
});

test('rejects stale deployments and does not expose untrusted response fragments', async () => {
  const logs = [];
  const fixture = productionFixture({
    '/deployment.json': () =>
      new Response('private-body-sentinel', { headers: { 'content-type': 'application/json' } }),
  });
  await assert.rejects(
    verifyRelease('production', origin, sha, {
      ...fixture,
      log: value => logs.push(value),
    }),
    { message: 'Timed out waiting for exact deployed revision' }
  );
  assert.equal(fixture.requests.length, 50);
  assert.equal(logs.length, 49);
  assert.ok(!JSON.stringify(logs).includes('private-body-sentinel'));
});

test('does not accept a changed release, malformed config or preview as production', async () => {
  let identity = 0;
  const changed = productionFixture({
    '/deployment.json': () => responseJson({ commit: ++identity < 3 ? sha : 'b'.repeat(40) }),
  });
  await assert.rejects(
    verifyRelease('production', origin, sha, changed),
    /smoke verification failed/
  );
  const malformed = productionFixture({
    '/api/config': () =>
      new Response('secret', { headers: { 'content-type': 'application/json' } }),
  });
  await assert.rejects(
    verifyRelease('production', origin, sha, malformed),
    /smoke verification failed/
  );
  const demo = productionFixture({
    '/api/ready': () => responseJson({ status: 'ready', mode: 'public-isolated-demo' }),
  });
  await assert.rejects(
    verifyRelease('production', origin, sha, demo),
    /Timed out waiting for production readiness/
  );
});

test('isolated staging uses its distinct exact revision and isolation header proof', async () => {
  let calls = 0;
  const request = (url, options) => {
    assert.equal(url, `${staging}/api/ready`);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    const response = Response.json(
      {
        revision: ++calls === 1 ? 'b'.repeat(40) : sha,
        status: 'ok',
        database: 'postgresql',
        externalDatabase: true,
        mode: 'public-isolated-demo',
      },
      {
        headers: {
          'x-robots-tag': 'noindex, nofollow, noarchive',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        },
      }
    );
    Object.defineProperty(response, 'url', { value: url });
    return response;
  };
  const logs = [];
  await verifyRelease('staging', staging, sha, {
    request,
    pause: () => Promise.resolve(),
    log: message => logs.push(message),
  });
  assert.equal(calls, 2);
  assert.equal(logs.length, 1);
});

test('workflow uses the verifier rather than arbitrary URL curl or a deploy token', () => {
  const yaml = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  assert.match(yaml, /run: node scripts\/verify-nowtrades-release\.mjs --validate/);
  assert.match(yaml, /run: node scripts\/verify-nowtrades-release\.mjs\n/);
  assert.doesNotMatch(
    yaml,
    /RAILWAY_TOKEN|curl |Last deployment metadata response|Readiness response:/
  );
  assert.match(yaml, /context=deploy\/\$\{DEPLOY_ENVIRONMENT\}/);
  assert.match(yaml, /github\.event\.inputs\.environment != 'staging'/);
});
