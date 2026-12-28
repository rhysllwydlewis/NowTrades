/** WebSocket Authentication Utilities — shared by v1 and v2. */
'use strict';

const jwt = require('jsonwebtoken');
const cookie = require('cookie');
const { sessionUserId, sessionCredentialsCurrent } = require('./sessionClaims');
const { getAccountRestriction } = require('./accountRestriction');

function socketClaimsFromToken(token, secret = process.env.JWT_SECRET) {
  try {
    if (typeof token !== 'string' || !token || !secret) {
      return null;
    }
    const claims = jwt.verify(token, secret);
    return sessionUserId(claims, true) ? claims : null;
  } catch {
    return null;
  }
}

function socketClaimsFromCookie(cookieHeader) {
  try {
    if (typeof cookieHeader !== 'string') {
      return null;
    }
    return socketClaimsFromToken(cookie.parse(cookieHeader).token);
  } catch {
    return null;
  }
}

/** Legacy signature-only decoder retained for compatibility. Never use it to
 * admit a connection: use verifySocketSession with a current account lookup. */
function userIdFromCookie(cookieHeader) {
  return sessionUserId(socketClaimsFromCookie(cookieHeader), true);
}

/** Both cookie and explicitly presented tokens must still belong to a current
 * unrestricted account whose password and authenticator revision have not
 * changed. No database, unavailable lookup, or missing account is anonymous. */
async function verifySocketSession(
  claims,
  lookupUser = id => require('../db-unified').findOne('users', { id }, { throwOnError: true })
) {
  try {
    const id = sessionUserId(claims, true);
    if (
      !id ||
      (claims.exp !== undefined &&
        (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()))
    ) {
      return null;
    }
    const user = await lookupUser(id);
    if (!user || getAccountRestriction(user) || !sessionCredentialsCurrent(claims, user, true)) {
      return null;
    }
    return { id: user.id, email: user.email || null, role: user.role };
  } catch {
    return null;
  }
}

module.exports = {
  socketClaimsFromToken,
  socketClaimsFromCookie,
  userIdFromCookie,
  verifySocketSession,
};
