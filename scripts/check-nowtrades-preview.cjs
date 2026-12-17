'use strict';

const PREVIEW_HOST = 'nowtrades-demo.onrender.com';
const PREVIEW_READY_URL = `https://${PREVIEW_HOST}/api/ready`;
const REVISION_FORMAT = /^[a-f0-9]{40}$/;

function isReleaseRevision(revision) {
  return typeof revision === 'string' && revision.length === 40 && REVISION_FORMAT.test(revision);
}

function headerDirectives(headers, name) {
  return new Set(
    (headers.get(name) ?? '')
      .toLowerCase()
      .split(',')
      .map(value => value.trim())
  );
}

function verifyIsolationHeaders(headers) {
  const robots = headerDirectives(headers, 'x-robots-tag');
  if (!['noindex', 'nofollow', 'noarchive'].every(value => robots.has(value))) {
    throw Error('Preview readiness lacks global noindex, nofollow or noarchive');
  }
  if (!headerDirectives(headers, 'cache-control').has('no-store')) {
    throw Error('Preview readiness lacks no-store');
  }
  if ((headers.get('referrer-policy') ?? '').trim().toLowerCase() !== 'no-referrer') {
    throw Error('Preview readiness lacks no-referrer');
  }
}

async function fetchPreview(request) {
  // No configurable destination, credential, redirect, retry or write path.
  try {
    return await request(PREVIEW_READY_URL, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw Error('Preview readiness request failed (network, timeout or refused redirect)');
  }
}

async function checkPreview(revision, request = fetch) {
  if (!isReleaseRevision(revision)) {
    throw Error('Expected full lowercase 40-character Git revision');
  }

  const response = await fetchPreview(request);
  if (response.redirected || response.url !== PREVIEW_READY_URL) {
    throw Error('Preview readiness did not come directly from the approved HTTPS endpoint');
  }
  if (response.status !== 200) {
    throw Error(`Preview readiness returned HTTP ${response.status}`);
  }
  if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw Error('Preview readiness did not return JSON');
  }
  verifyIsolationHeaders(response.headers);

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Parse errors may contain a fragment of the response. Never print it.
    throw Error('Preview readiness returned malformed JSON');
  }
  if (
    !data ||
    data.status !== 'ok' ||
    data.mode !== 'public-isolated-demo' ||
    data.database !== 'postgresql' ||
    data.externalDatabase !== true
  ) {
    throw Error('Unexpected preview readiness contract');
  }
  if (!isReleaseRevision(data.revision)) {
    throw Error('Preview readiness lacks a valid full Git revision');
  }
  if (data.revision !== revision) {
    throw Error('Preview revision does not match the candidate');
  }
  return { host: PREVIEW_HOST, revision, ready: true };
}

async function verifyFromCli(argv) {
  if (argv.length !== 1) {
    throw Error('Usage: node scripts/check-nowtrades-preview.cjs <full-expected-git-sha>');
  }
  const result = await checkPreview(argv[0]);
  console.log(JSON.stringify(result));
}

if (require.main === module) {
  verifyFromCli(process.argv.slice(2)).catch(error => {
    console.error('Preview verification failed:', error.message);
    process.exitCode = 1;
  });
}
module.exports = { checkPreview };
