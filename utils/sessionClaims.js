'use strict';

/**
 * A verified signature alone does not make a credential a session. Keep
 * first-factor challenges and typed verification/recovery JWTs out of login
 * cookies and realtime transports. Legacy aliases remain supported only
 * in transports that explicitly accepted them previously.
 */
function sessionUserId(claims, allowLegacy = false) {
  if (
    !claims ||
    typeof claims !== 'object' ||
    Array.isArray(claims) ||
    claims.requires2FA ||
    Object.hasOwn(claims, 'purpose') ||
    Object.hasOwn(claims, 'type')
  ) {
    return null;
  }
  const id = claims.id || (allowLegacy && (claims.userId || claims.sub));
  return typeof id === 'string' && id.length > 0 ? id : null;
}
// Enrollment requires a recent actual password login, not a stale cookie or
// an OTP/recovery session. The per-login ID binds pending setup to that login.
function freshPasswordEnrollmentId(claims, user, now = Date.now()) {
  if (
    !user ||
    user.verified !== true ||
    sessionUserId(claims) !== user.id ||
    !Array.isArray(claims.amr) ||
    !claims.amr.includes('pwd') ||
    typeof claims.jti !== 'string' ||
    !claims.jti ||
    !Number.isSafeInteger(claims.auth_time_ms) ||
    Math.floor(claims.auth_time_ms / 1000) !== claims.auth_time
  ) {
    return null;
  }
  const age = now - claims.auth_time_ms;
  const changed = user.passwordChangedAt;
  if (
    age < 0 ||
    age > 900000 ||
    (changed !== undefined &&
      changed !== null &&
      (!Number.isFinite(Date.parse(changed)) || Date.parse(changed) > claims.auth_time_ms))
  ) {
    return null;
  }
  return claims.jti;
}
module.exports = { sessionUserId, freshPasswordEnrollmentId };
