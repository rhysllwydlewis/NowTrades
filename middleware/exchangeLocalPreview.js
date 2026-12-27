'use strict';

const { getUserFromCookie } = require('./auth');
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
    !localHostMatches(req.headers?.host, req.socket?.localPort)
  ) {
    return false;
  }
  return !Object.keys(req.headers || {}).some(name =>
    /^(?:forwarded|x-forwarded-.+|x-real-ip)$/iu.test(name)
  );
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
  const target = user?.id === claims.id ? localPreviewUserAllowed(user, env) : null;
  return target ? { claims, user, target } : null;
}

module.exports = {
  localPreviewEnabled,
  localPreviewRequestAllowed,
  localPreviewUserAllowed,
  localPreviewIdentity,
};
