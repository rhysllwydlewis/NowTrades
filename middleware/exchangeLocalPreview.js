'use strict';

const { getUserFromCookie } = require('./auth');
const { sessionCredentialsCurrent } = require('../utils/sessionClaims');
const { getAccountRestriction } = require('../utils/accountRestriction');

function localPreviewEnabled(env = process.env) {
  return env.EXCHANGE_LOCAL_PREVIEW === 'true';
}

function isLoopback(address) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
}

function localHostMatches(host, port) {
  if (typeof host !== 'string' || !Number.isInteger(port) || port < 1 || port > 65535) {
    return false;
  }
  const match = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::([1-9][0-9]{0,4}))?$/iu.exec(host);
  return Boolean(match && Number(match[1] || 80) === port);
}

const entryPages = new Set([
  '/',
  '/auth',
  '/auth.html',
  '/exchange',
  '/exchange.html',
  '/exchange-admin',
  '/exchange-admin.html',
]);

function directEntryNavigation(req) {
  const raw = req.originalUrl || req.url || '';
  const pathname = typeof raw === 'string' ? raw.split('?', 1)[0].replace(/\/$/, '') || '/' : '';
  return (
    ['GET', 'HEAD'].includes(req.method) &&
    req.headers?.['sec-fetch-mode'] === 'navigate' &&
    req.headers?.['sec-fetch-dest'] === 'document' &&
    entryPages.has(pathname)
  );
}

/** Development CORS permits arbitrary origins. A different loopback port is
 * still a distinct origin despite sharing host-only cookies. Never admit such
 * fetches/preflights to the private preview. A safe top-level entry navigation
 * (not an API or iframe) can follow a link from another browser tab. */
function localPreviewSameOriginRequest(req, { allowNavigation = false } = {}) {
  const origin = req.headers?.origin;
  if (origin !== undefined && origin !== `http://${req.headers?.host}`) {
    return false;
  }
  const site = req.headers?.['sec-fetch-site'];
  if (site === undefined || site === 'same-origin' || site === 'none') {
    return true;
  }
  return (
    ['same-site', 'cross-site'].includes(site) &&
    origin === undefined &&
    allowNavigation &&
    directEntryNavigation(req)
  );
}

/** A local preview cannot be reached via a reverse proxy, external interface,
 * forged Host, or a mode intended for production/ordinary testing. The launcher
 * binds to loopback; the request boundary independently checks both addresses. */
function localPreviewRequestAllowed(req, env = process.env) {
  if (
    !localPreviewEnabled(env) ||
    env.EXCHANGE_MODE !== 'sandbox' ||
    env.NODE_ENV !== 'development' ||
    !isLoopback(req.socket?.localAddress) ||
    !isLoopback(req.socket?.remoteAddress) ||
    !localHostMatches(req.headers?.host, req.socket?.localPort) ||
    !localPreviewSameOriginRequest(req, { allowNavigation: true })
  ) {
    return false;
  }
  return !Object.keys(req.headers || {}).some(name =>
    /^(?:forwarded|x-forwarded-.+|x-real-ip)$/iu.test(name)
  );
}

/** Installed before CORS, parsing, auth and routes in the dedicated app. */
function localPreviewOnly(req, res, next) {
  if (localPreviewRequestAllowed(req)) {
    return next();
  }
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  return res.status(404).type('text').send('Page not found');
}

function allowlisted(id, rawIds) {
  return String(rawIds || '')
    .split(',')
    .map(value => value.trim())
    .includes(id);
}

/** Only a current, verified allowlisted account can discover its own target.
 * OTP freshness is checked separately so eligible users can reauthenticate. */
function localPreviewUserAllowed(user, env = process.env) {
  if (
    !localPreviewEnabled(env) ||
    env.EXCHANGE_MODE !== 'sandbox' ||
    env.NODE_ENV !== 'development' ||
    typeof user?.id !== 'string' ||
    !user.id ||
    user.verified !== true ||
    getAccountRestriction(user)
  ) {
    return null;
  }
  if (user.role === 'admin' && allowlisted(user.id, env.EXCHANGE_ADMIN_USER_IDS)) {
    return '/exchange-admin';
  }
  return allowlisted(user.id, env.EXCHANGE_SANDBOX_USER_IDS) ? '/exchange' : null;
}

async function localPreviewIdentity(
  req,
  env = process.env,
  lookupUser = id => require('../db-unified').findOne('users', { id })
) {
  if (!localPreviewRequestAllowed(req, env)) {
    return null;
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('Secure session configuration required');
  }
  const claims = getUserFromCookie(req);
  if (!claims) {
    return null;
  }
  const user = await lookupUser(claims.id);
  const target = sessionCredentialsCurrent(claims, user)
    ? localPreviewUserAllowed(user, env)
    : null;
  return target ? { claims, user, target } : null;
}

module.exports = {
  localPreviewEnabled,
  localPreviewRequestAllowed,
  localPreviewSameOriginRequest,
  localPreviewOnly,
  localPreviewUserAllowed,
  localPreviewIdentity,
};
