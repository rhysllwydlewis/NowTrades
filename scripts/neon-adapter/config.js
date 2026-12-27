'use strict';

// Match the launcher and seed boundary exactly. In particular, libpq/pg
// environment settings must not override a visibly loopback connection.
function isLocalPreviewConfiguration(url, env = process.env) {
  const port = Number(url.port);
  return (
    env.EXCHANGE_LOCAL_PREVIEW === 'true' &&
    env.NODE_ENV === 'development' &&
    env.EXCHANGE_MODE === 'sandbox' &&
    (!env.EXCHANGE_SIMULATOR || env.EXCHANGE_SIMULATOR === 'disabled') &&
    env.NOWTRADES_LOCAL_ACCEPTANCE !== 'true' &&
    !env.MONGODB_URI &&
    !env.MONGODB_LOCAL_URI &&
    !Object.entries(env).some(
      ([key, value]) => /^PG[A-Z_][A-Z0-9_]*$/iu.test(key) && Boolean(value)
    ) &&
    ['postgresql:', 'postgres:'].includes(url.protocol) &&
    url.hostname === '127.0.0.1' &&
    url.pathname === '/nowtrades_exchange_local' &&
    url.username === 'nt_exchange_local' &&
    decodeURIComponent(url.password).length >= 24 &&
    port > 1023 &&
    port !== 5432 &&
    !url.search &&
    !url.hash
  );
}

function parseDatabaseUrl(value) {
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
  return url;
}

function isLocalAcceptanceConfiguration(url, env) {
  return (
    env.NODE_ENV === 'test' &&
    env.CI === 'true' &&
    env.E2E_MODE === 'full' &&
    env.NOWTRADES_LOCAL_ACCEPTANCE === 'true' &&
    url.hostname === '127.0.0.1' &&
    url.pathname === '/nowtrades_e2e' &&
    !url.search
  );
}

function configuration(value = process.env.DATABASE_URL) {
  const url = parseDatabaseUrl(value);
  if (
    process.env.NODE_ENV === 'production' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  ) {
    throw Error('Local database not allowed in production');
  }
  const localAcceptance = isLocalAcceptanceConfiguration(url, process.env);
  if (process.env.NOWTRADES_LOCAL_ACCEPTANCE === 'true' && !localAcceptance) {
    throw Error('Local acceptance database must be the isolated CI PostgreSQL service');
  }
  const localPreview = isLocalPreviewConfiguration(url);
  if (process.env.EXCHANGE_LOCAL_PREVIEW === 'true' && !localPreview) {
    throw Error('Local Exchange preview requires a dedicated loopback PostgreSQL database');
  }
  url.searchParams.set('sslmode', localAcceptance || localPreview ? 'disable' : 'verify-full');
  return { url, localAcceptance, localPreview };
}

module.exports = configuration;
module.exports.isLocalPreviewConfiguration = isLocalPreviewConfiguration;
module.exports.parseDatabaseUrl = parseDatabaseUrl;
