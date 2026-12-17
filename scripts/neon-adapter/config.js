'use strict';

function configuration(value = process.env.DATABASE_URL) {
  if (!value) {
    throw Error('DATABASE_URL is required');
  }
  let url = null;
  try {
    url = new URL(value);
  } catch {
    throw Error('Invalid PostgreSQL URL');
  }
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) {
    throw Error('PostgreSQL URL required');
  }
  if (!url.hostname || url.pathname.length < 2 || url.pathname.slice(1).includes('/')) {
    throw Error('PostgreSQL host and database name required');
  }
  if (/[<>]/.test(decodeURIComponent(url.username + url.password))) {
    throw Error('Placeholder credentials are not permitted');
  }
  if (
    process.env.NODE_ENV === 'production' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  ) {
    throw Error('Local database not allowed in production');
  }
  const localAcceptance =
    process.env.NODE_ENV === 'test' &&
    process.env.CI === 'true' &&
    process.env.E2E_MODE === 'full' &&
    process.env.NOWTRADES_LOCAL_ACCEPTANCE === 'true' &&
    url.hostname === '127.0.0.1' &&
    url.pathname === '/nowtrades_e2e' &&
    !url.search;
  if (process.env.NOWTRADES_LOCAL_ACCEPTANCE === 'true' && !localAcceptance) {
    throw Error('Local acceptance database must be the isolated CI PostgreSQL service');
  }
  url.searchParams.set('sslmode', localAcceptance ? 'disable' : 'verify-full');
  return { url, localAcceptance };
}

module.exports = configuration;
