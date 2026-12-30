import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { productionServicesReady, releaseTarget, smoke } from './nowtrades-production-smoke.mjs';
import preview from './check-nowtrades-preview.cjs';

const previewOrigin = 'https://nowtrades-demo.onrender.com';

export function approvedTarget(environment, origin, sha) {
  if (typeof sha !== 'string' || sha.length !== 40 || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('Expected full lowercase 40-character Git SHA');
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('TLS verification must be enabled');
  }
  if (environment === 'staging') {
    if (origin !== previewOrigin && origin !== `${previewOrigin}/`) {
      throw new Error('Expected the approved isolated NowTrades staging origin');
    }
    return { origin: previewOrigin, sha, environment };
  }
  if (environment !== 'production') {
    throw new Error('Expected production or staging environment');
  }
  if (typeof origin !== 'string' || origin.trim() !== origin) {
    throw new Error('Expected the approved first-party production origin');
  }
  return { ...releaseTarget(origin, sha), environment };
}

async function readJson(request, origin, pathname) {
  const response = await request(new URL(pathname, origin), {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    headers: { 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(10000),
  });
  if (
    response.status !== 200 ||
    !response.headers.get('content-type')?.toLowerCase().includes('application/json')
  ) {
    await response.body?.cancel();
    throw new Error('Expected HTTP 200 JSON');
  }
  return response.json();
}

async function waitFor(check, attempts, label, pause, log) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      if (await check()) return;
    } catch {
      // HTTP/JSON/network errors may include untrusted body or URL fragments.
      // Deliberately never log them.
    }
    if (attempt < attempts) {
      log(`Waiting for ${label} (${attempt}/${attempts})`);
      await pause();
    }
  }
  throw new Error(`Timed out waiting for ${label}`);
}

export async function verifyRelease(
  environment,
  origin,
  sha,
  { request = fetch, pause = () => delay(6000), log = console.log } = {}
) {
  const target = approvedTarget(environment, origin, sha);
  if (environment === 'staging') {
    await waitFor(
      async () => {
        await preview.checkPreview(sha, request);
        return true;
      },
      50,
      'exact isolated staging revision',
      pause,
      log
    );
    return;
  }
  await waitFor(
    async () => {
      const info = await readJson(request, target.origin, '/deployment.json');
      return info?.commit === sha;
    },
    50,
    'exact deployed revision',
    pause,
    log
  );
  await waitFor(
    async () => {
      const ready = await readJson(request, target.origin, '/api/ready');
      return productionServicesReady(ready);
    },
    20,
    'production readiness',
    pause,
    log
  );

  // Recheck identity after readiness to prevent a successful check of a replaced
  // deployment; reuse the existing production homepage/canonical/guest guards.
  try {
    await smoke(target.origin, sha, request);
    await readJson(request, target.origin, '/api/config');
    const finalIdentity = await readJson(request, target.origin, '/deployment.json');
    if (finalIdentity?.commit !== sha) throw new Error('Revision changed');
  } catch {
    throw new Error(
      'Production smoke verification failed (identity, health, origin, content, guest access or config)'
    );
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { DEPLOY_ENVIRONMENT, APP_URL, EXPECTED_SHA } = process.env;
    approvedTarget(DEPLOY_ENVIRONMENT, APP_URL, EXPECTED_SHA);
    if (process.argv.length === 2) {
      await verifyRelease(DEPLOY_ENVIRONMENT, APP_URL, EXPECTED_SHA);
      console.log('PASS: verified exact NowTrades deployment and readiness');
    } else if (process.argv.length === 3 && process.argv[2] === '--validate') {
      console.log('PASS: approved NowTrades deployment target');
    } else {
      throw new Error('Unexpected release verification argument');
    }
  } catch (error) {
    // Only approvedTarget/waitFor/verifyRelease-controlled messages reach here.
    console.error('FAIL:', error.message);
    process.exitCode = 1;
  }
}
