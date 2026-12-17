'use strict';

const PREVIEW_HOST = 'nowtrades-demo.onrender.com';

async function checkPreview(revision, request = fetch) {
  if (!/^[0-9a-f]{40}$/.test(revision ?? '')) {
    throw Error('Expected full lowercase 40-character Git revision');
  }

  // Do not accept arbitrary hosts, redirected requests or credentials.
  const response = await request(`https://${PREVIEW_HOST}/api/ready`, {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (response.status !== 200) {
    throw Error(`Preview readiness returned HTTP ${response.status}`);
  }
  if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw Error('Preview readiness did not return JSON');
  }
  const robots = (response.headers.get('x-robots-tag') ?? '').toLowerCase().split(/[,\s]+/);
  const cache = (response.headers.get('cache-control') ?? '').toLowerCase().split(/[,\s]+/);
  if (!robots.includes('noindex') || !cache.includes('no-store')) {
    throw Error('Preview readiness lacks noindex/no-store');
  }

  const data = await response.json();
  if (
    !data ||
    data.status !== 'ok' ||
    data.mode !== 'public-isolated-demo' ||
    data.database !== 'postgresql' ||
    data.externalDatabase !== true
  ) {
    throw Error('Unexpected preview readiness contract');
  }
  if (data.revision !== revision) {
    throw Error('Preview revision does not match the candidate');
  }
  return { host: PREVIEW_HOST, revision, ready: true };
}

if (require.main === module) {
  checkPreview(process.argv[2])
    .then(result => console.log(JSON.stringify(result)))
    .catch(error => {
      console.error('Preview verification failed:', error.message);
      process.exitCode = 1;
    });
}
module.exports = { checkPreview };
