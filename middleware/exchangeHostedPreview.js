'use strict';

const { isIP } = require('node:net');
const { getUserFromCookie } = require('./auth');
const { sessionCredentialsCurrent } = require('../utils/sessionClaims');
const { getAccountRestriction } = require('../utils/accountRestriction');
const { localPreviewEnabled } = require('./exchangeLocalPreview');

const hostedDatabaseName = '/nowtrades_exchange_preview';
const staffScopes = new Set([
  'verify',
  'match',
  'review',
  'escrow',
  'support',
  'audit',
  'rules',
  'access',
  'finance',
]);

function hostedBoundaryRequired(env = process.env) {
  const marker = env.EXCHANGE_HOSTED_PREVIEW;
  const requested = marker !== undefined && marker !== '' && marker !== 'false';
  return (
    requested ||
    (env.NODE_ENV === 'development' &&
      env.NOWTRADES_PRIVATE_DEMO === 'true' &&
      !localPreviewEnabled(env))
  );
}

function hostedPreviewOrigin(env = process.env) {
  try {
    const origin = new URL(env.EXCHANGE_HOSTED_ORIGIN);
    // Only an exact canonical HTTPS hostname explicitly chosen for the
    // isolated preview is supported. Never use the production domain or
    // trust forwarded host/protocol values supplied by the browser.
    if (
      origin.protocol !== 'https:' ||
      origin.origin !== env.EXCHANGE_HOSTED_ORIGIN ||
      origin.origin !== env.BASE_URL ||
      (env.CANONICAL_BASE_URL && env.CANONICAL_BASE_URL !== origin.origin) ||
      origin.username ||
      origin.password ||
      origin.port ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(origin.hostname) ||
      isIP(origin.hostname) ||
      origin.hostname.endsWith('.localhost') ||
      ['nowtrades.com', 'www.nowtrades.com'].includes(origin.hostname)
    ) {
      return null;
    }
    return origin;
  } catch {
    return null;
  }
}

function databaseUrl(raw) {
  try {
    const url = new URL(raw);
    return ['postgresql:', 'postgres:'].includes(url.protocol) &&
      url.hostname &&
      url.username &&
      url.password &&
      /^\/[^/]+$/u.test(decodeURIComponent(url.pathname)) &&
      !url.hash
      ? url
      : null;
  } catch {
    return null;
  }
}

function configuredAccounts(env) {
  const ids = value =>
    String(value || '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean);
  const members = ids(env.EXCHANGE_SANDBOX_USER_IDS);
  const admins = ids(env.EXCHANGE_ADMIN_USER_IDS);
  if (
    !members.length ||
    !admins.length ||
    new Set([...members, ...admins]).size !== members.length + admins.length
  ) {
    return null;
  }
  try {
    const scopes = JSON.parse(env.EXCHANGE_ADMIN_SCOPES || '{}');
    if (
      !scopes ||
      typeof scopes !== 'object' ||
      Array.isArray(scopes) ||
      !admins.every(
        id =>
          Object.hasOwn(scopes, id) &&
          Array.isArray(scopes[id]) &&
          scopes[id].length &&
          scopes[id].every(scope => staffScopes.has(scope))
      )
    ) {
      return null;
    }
    return { members, admins };
  } catch {
    return null;
  }
}

function providerConfigurationAbsent(env) {
  return (
    !env.MONGODB_URI &&
    !env.MONGODB_LOCAL_URI &&
    !Object.entries(env).some(
      ([name, value]) =>
        Boolean(value) &&
        /^(?:POSTMARK_|STRIPE_|OPENAI_|PEXELS_|SENTRY_|GOOGLE_|FACEBOOK_|APPLE_|REDIS_|AWS_)/u.test(
          name
        )
    )
  );
}

function hostedPreviewConfigured(env = process.env) {
  if (
    env.EXCHANGE_HOSTED_PREVIEW !== 'true' ||
    env.NODE_ENV !== 'development' ||
    env.NOWTRADES_PRIVATE_DEMO !== 'true' ||
    env.EXCHANGE_MODE !== 'sandbox' ||
    env.EXCHANGE_SIMULATOR !== 'disabled' ||
    localPreviewEnabled(env) ||
    env.EMAIL_ENABLED !== 'false' ||
    env.WEBSOCKET_MODE !== 'off' ||
    env.TRUST_PROXY !== 'true' ||
    !providerConfigurationAbsent(env) ||
    env.JWT_SECRET !== env.DEMO_JWT_SECRET ||
    typeof env.JWT_SECRET !== 'string' ||
    env.JWT_SECRET.trim().length < 32 ||
    !hostedPreviewOrigin(env) ||
    !configuredAccounts(env)
  ) {
    return false;
  }
  const primary = databaseUrl(env.DATABASE_URL);
  const exchange = databaseUrl(env.EXCHANGE_HOSTED_DATABASE_URL);
  return Boolean(
    primary &&
    exchange &&
    exchange.pathname === hostedDatabaseName &&
    primary.pathname !== hostedDatabaseName &&
    decodeURIComponent(primary.pathname) !== decodeURIComponent(exchange.pathname)
  );
}

function hostedPreviewReady(env = process.env) {
  if (!hostedPreviewConfigured(env)) {
    return false;
  }
  try {
    return require('../services/exchange/hosted-store').hostedStoreReady() === true;
  } catch {
    return false;
  }
}

function exchangeSandboxEnabled(env = process.env) {
  if (hostedBoundaryRequired(env)) {
    return hostedPreviewReady(env);
  }
  return env.EXCHANGE_MODE === 'sandbox' && ['development', 'test'].includes(env.NODE_ENV);
}

function hostedPreviewRequestAllowed(req, env = process.env, { allowNavigation = false } = {}) {
  if (
    !hostedPreviewReady(env) ||
    req.privateDemoAuthorized !== true ||
    req.exchangeHostedPreviewReady !== true
  ) {
    return false;
  }
  const origin = hostedPreviewOrigin(env);
  if (
    req.headers?.host !== origin.host ||
    (req.headers?.origin !== undefined && req.headers.origin !== origin.origin)
  ) {
    return false;
  }
  const site = req.headers?.['sec-fetch-site'];
  if (site === undefined || site === 'same-origin' || site === 'none') {
    return true;
  }
  // Only the page boundary invokes the navigation exception, after resolving
  // the actual protected shell. No API, upload, preflight or iframe gets it.
  return (
    allowNavigation &&
    ['same-site', 'cross-site'].includes(site) &&
    req.headers?.origin === undefined &&
    ['GET', 'HEAD'].includes(req.method) &&
    req.headers?.['sec-fetch-mode'] === 'navigate' &&
    req.headers?.['sec-fetch-dest'] === 'document'
  );
}

function hostedPreviewUserAllowed(user, env = process.env) {
  const accounts = configuredAccounts(env);
  if (
    !accounts ||
    !user ||
    user.exchangeHostedPreviewOnly !== true ||
    typeof user.id !== 'string' ||
    user.verified !== true ||
    getAccountRestriction(user)
  ) {
    return null;
  }
  if (user.role === 'admin' && accounts.admins.includes(user.id)) {
    return '/exchange-admin';
  }
  return accounts.members.includes(user.id) && user.role !== 'admin' ? '/exchange' : null;
}

async function hostedPreviewIdentity(
  req,
  env = process.env,
  lookupUser = id => require('../db-unified').findOne('users', { id }),
  options = {}
) {
  if (!hostedPreviewRequestAllowed(req, env, options)) {
    return null;
  }
  const claims = getUserFromCookie(req);
  if (!claims) {
    return null;
  }
  const user = await lookupUser(claims.id);
  const target = sessionCredentialsCurrent(claims, user)
    ? hostedPreviewUserAllowed(user, env)
    : null;
  return target ? { claims, user, target } : null;
}

module.exports = {
  hostedBoundaryRequired,
  hostedPreviewConfigured,
  hostedPreviewReady,
  hostedPreviewOrigin,
  exchangeSandboxEnabled,
  hostedPreviewRequestAllowed,
  hostedPreviewUserAllowed,
  hostedPreviewIdentity,
};
