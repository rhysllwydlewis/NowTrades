import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releaseTarget, smoke } from './nowtrades-production-smoke.mjs';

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
const sha = 'a'.repeat(40);
const css = '/assets/css/nowtrades-home.css?v=1234';
const homepage = `<html><head><title>NowTrades | Find local tradespeople</title>
  <link href="${origin}/" rel="canonical" />
  <link rel="stylesheet" href="${css}"></head></html>`;
const json = value => Response.json(value);
const html = value => new Response(value, { headers: { 'content-type': 'text/html' } });
const redirect = (path, status) => new Response(null, { status, headers: { location: path } });

function fixture(overrides = {}) {
  const paths = {
    '/deployment.json': () => json({ commit: sha }),
    '/api/ready': () => json(ready),
    '/api/health': () => json({ status: 'ok' }),
    '/': () => html(homepage),
    '/assets/css/nowtrades-home.css': () =>
      new Response('body{}', { headers: { 'content-type': 'text/css' } }),
    '/dashboard/customer': () => new Response(null, { status: 401 }),
    '/dashboard/supplier': () => redirect('/auth?role=supplier', 302),
    '/admin': () => redirect('/auth', 302),
    ...overrides,
  };
  const requests = [];
  const request = (url, options) => {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(options.headers, { 'Cache-Control': 'no-cache' });
    requests.push(url.href);
    if (url.origin !== origin) {
      assert.equal(url.pathname, '/pricing');
      assert.equal(url.search, '?nowtrades_smoke=1');
      return redirect(`${origin}${url.pathname}${url.search}`, 308);
    }
    return paths[url.pathname]();
  };
  return { request, requests };
}

test('queries exact deployment, canonical state and guest guards with GET only', async () => {
  const { request, requests } = fixture();
  await smoke(origin, sha, request);
  assert.equal(requests.length, 10);
  assert.ok(requests.includes(`${origin}${css}`));
});

test('rejects other origins, query/credentials and abbreviated release identifiers before HTTP', () => {
  for (const target of ['http://nowtrades.com', 'https://nowtrades-demo.onrender.com',
    'https://nowtrades.com.attacker.invalid', 'https://user@nowtrades.com',
    'https://nowtrades.com/?x=1']) {
    assert.throws(() => releaseTarget(target, sha), /explicit first-party HTTPS origin/);
  }
  assert.throws(() => releaseTarget(origin, 'abcd'), /exact 40-character/);
});

test('fails stale deployments, demo readiness, and unhealthy apps', async () => {
  for (const [path, value, reason] of [
    ['/deployment.json', { commit: 'b'.repeat(40) }, /Running deployment SHA/],
    ['/api/ready', { status: 'ready', mode: 'public-isolated-demo' }, /Production readiness/],
    ['/api/health', { status: 'degraded' }, /Application health/],
  ]) {
    await assert.rejects(smoke(origin, sha, fixture({ [path]: () => json(value) }).request), reason);
  }
});

test('rejects status-only, fallback storage, missing Redis and absent worker evidence', async () => {
  const services = ready.services;
  const queue = services.messagingQueue;
  const incomplete = [
    {},
    { ...services, database: 'disconnected' },
    { ...services, databaseInitialized: false },
    { ...services, activeBackend: 'local' },
    { ...services, messagingQueue: null },
    ...[
      { ready: false }, { mode: 'in_process' }, { producer: 'unavailable' },
      { worker: 'missing' }, { worker: 'stale' }, { workerHeartbeatAgeMs: null },
      { workerHeartbeatAgeMs: -1 },
    ].map(change => ({ ...services, messagingQueue: { ...queue, ...change } })),
  ];
  for (const value of incomplete) {
    const { request } = fixture({ '/api/ready': () => json({ status: 'ready', services: value }) });
    await assert.rejects(smoke(origin, sha, request), /Production readiness/);
  }
});

test('fails parked hosts, noindex pages, mismatched canonicals and empty CSS', async () => {
  for (const [value, reason] of [
    ['<title>NowTrades</title>Domain is parked free', /not the NowTrades application/],
    [homepage.replace('</head>', '<meta name="robots" content="noindex"></head>'), /homepage is noindex/],
    [homepage.replace(`${origin}/`, 'https://www.nowtrades.com/'), /Homepage canonical/],
  ]) {
    await assert.rejects(smoke(origin, sha, fixture({ '/': () => html(value) }).request), reason);
  }
  await assert.rejects(smoke(origin, sha, fixture({
    '/assets/css/nowtrades-home.css': () => new Response(' ', { headers: { 'content-type': 'text/css' } }),
  }).request), /stylesheet is empty/);
});

test('rejects lost redirect query, exposed guest page or off-site authentication redirect', async () => {
  const { request } = fixture();
  await assert.rejects(smoke(origin, sha, (url, options) => url.protocol === 'http:'
    ? redirect(`${origin}/pricing`, 308) : request(url, options)), /Host\/scheme redirect/);
  for (const bad of [() => html(homepage), () => redirect('https://example.invalid/auth', 302)]) {
    await assert.rejects(smoke(origin, sha, fixture({ '/admin': bad }).request), /Guest access was not denied/);
  }
});
