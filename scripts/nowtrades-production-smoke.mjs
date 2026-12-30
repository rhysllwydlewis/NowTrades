import { pathToFileURL } from 'node:url';

const ownHosts = new Set(['nowtrades.com', 'www.nowtrades.com']);
const guestPaths = ['/dashboard/customer', '/dashboard/supplier', '/admin'];

export function releaseTarget(origin, sha) {
  if (!/^https:\/\/(?:www\.)?nowtrades\.com\/?$/.test(origin ?? '')) {
    throw new Error('Pass the explicit first-party HTTPS origin (nowtrades.com or www.nowtrades.com)');
  }
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('Pass the exact 40-character commit SHA');
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('TLS verification must be enabled');
  return { origin: new URL(origin).origin, sha };
}

function attributes(tag) {
  return Object.fromEntries(
    Array.from(tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g),
      match => [match[1].toLowerCase(), match[2] ?? match[3] ?? match[4]])
  );
}

function must(value, reason) {
  if (!value) throw new Error(reason);
}

// Match the public /api/ready contract, not just its summary label. Never
// expose the response, credentials or service diagnostics in failure messages.
export function productionServicesReady(response) {
  const services = response?.services;
  const queue = services?.messagingQueue;
  return response?.status === 'ready' && !response.mode &&
    services?.activeBackend === 'postgresql' && services.database === 'connected' &&
    services.databaseInitialized === true && queue?.ready === true && queue.mode === 'redis' &&
    queue.producer === 'ready' && queue.worker === 'healthy' &&
    Number.isFinite(queue.workerHeartbeatAgeMs) && queue.workerHeartbeatAgeMs >= 0;
}

export async function smoke(origin, sha, request = fetch) {
  const { origin: base } = releaseTarget(origin, sha);
  const get = url => request(url, {
    method: 'GET',
    redirect: 'manual',
    headers: { 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(10000),
  });
  const content = async (path, type) => {
    const response = await get(new URL(path, base));
    must(response.status === 200, `${path} was not HTTP 200 (got ${response.status})`);
    must(response.headers.get('content-type')?.toLowerCase().includes(type),
      `${path} response was not ${type}`);
    return response;
  };

  const identity = await content('/deployment.json', 'application/json');
  must((await identity.json()).commit === sha, 'Running deployment SHA does not match the release');
  const ready = await content('/api/ready', 'application/json');
  const readiness = await ready.json();
  must(productionServicesReady(readiness), 'Production readiness did not report ready');
  const health = await content('/api/health', 'application/json');
  must((await health.json()).status === 'ok', 'Application health is not ok');

  const homepage = await content('/', 'text/html');
  const html = await homepage.text();
  must(/<title[^>]*>\s*NowTrades\b/i.test(html) &&
    !/is parked free|render - application loading/i.test(html), 'Home is not the NowTrades application');
  const links = Array.from(html.matchAll(/<link\b[^>]*>/gi), match => attributes(match[0]));
  const metas = Array.from(html.matchAll(/<meta\b[^>]*>/gi), match => attributes(match[0]));
  must(!/noindex/i.test(homepage.headers.get('x-robots-tag') ?? '') &&
    !metas.some(meta => /^(?:robots|googlebot)$/i.test(meta.name ?? '') && /noindex/i.test(meta.content ?? '')),
    'Production homepage is noindex');
  const canonicals = links.filter(link => link.rel?.toLowerCase() === 'canonical');
  must(canonicals.length === 1 && canonicals[0].href === `${base}/`, 'Homepage canonical is not the explicit origin');
  const stylesheet = links.find(link => link.rel?.toLowerCase() === 'stylesheet' &&
    /^\/assets\/css\/nowtrades-home\.css(?:\?v=[a-zA-Z0-9.]+)?$/.test(link.href ?? ''));
  must(stylesheet, 'Branded homepage stylesheet is missing');
  const sheet = await content(stylesheet.href, 'text/css');
  must((await sheet.text()).trim().length > 0, 'Branded stylesheet is empty');

  const expectRedirect = async redirectOrigin => {
    const probe = new URL('/pricing?nowtrades_smoke=1', redirectOrigin);
    const response = await get(probe);
    const location = response.headers.get('location');
    await response.body?.cancel();
    must([301, 308].includes(response.status) && location === `${base}${probe.pathname}${probe.search}`,
      'Host/scheme redirect is not permanent to the canonical HTTPS origin with path and query preserved');
  };
  const host = new URL(base).hostname;
  const alternate = [...ownHosts].find(value => value !== host);
  await expectRedirect(`http://${host}`);
  await expectRedirect(`https://${alternate}`);
  for (const path of guestPaths) {
    const response = await get(new URL(path, base));
    const location = response.headers.get('location');
    const destination = location ? new URL(location, base) : null;
    const safeLogin = [302, 303, 307].includes(response.status) &&
      destination?.origin === base && ['/auth', '/login'].includes(destination.pathname);
    await response.body?.cancel();
    must([401, 403].includes(response.status) || safeLogin, `Guest access was not denied on ${path}`);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node scripts/nowtrades-production-smoke.mjs HTTPS_ORIGIN SHA');
    await smoke(process.argv[2], process.argv[3]);
    console.log('PASS: NowTrades exact revision, health, homepage, CSS, canonical redirects and guest guards');
  } catch (error) {
    // Do not echo HTTP response bodies, URL credentials or runtime connection details.
    console.error(`FAIL: ${error instanceof SyntaxError ? 'Expected valid JSON from the application' : error.message}`);
    process.exitCode = 1;
  }
}
