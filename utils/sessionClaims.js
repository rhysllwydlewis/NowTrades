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
/** Check the credential proof that issued this signed session against the
 * current persisted password/authenticator revision. Legacy sessions use iat
 * rather than inventing millisecond precision. An unknown/malformed change
 * timestamp or missing proof cannot authorise a session after a rotation. */
function sessionCredentialsCurrent(claims, user, allowLegacy = false) {
  if (!user || sessionUserId(claims, allowLegacy) !== user.id) {
    return false;
  }
  if (
    user.twoFactorEnabled === true &&
    Array.isArray(claims.amr) &&
    claims.amr.includes('pwd') &&
    !claims.amr.includes('otp')
  ) {
    // An explicit password-only session can never satisfy an enabled factor.
    return false;
  }
  const changes = [user.passwordChangedAt, user.twoFactorChangedAt, user.accessChangedAt].filter(
    value => value !== undefined && value !== null
  );
  if (!changes.length) {
    return true;
  }
  let issuedAt = null;
  if (claims.auth_time_ms !== undefined) {
    if (
      !Number.isSafeInteger(claims.auth_time_ms) ||
      Math.floor(claims.auth_time_ms / 1000) !== claims.auth_time
    ) {
      return false;
    }
    issuedAt = claims.auth_time_ms;
  } else if (claims.auth_time !== undefined) {
    issuedAt = Number.isSafeInteger(claims.auth_time) ? claims.auth_time * 1000 : null;
  } else if (claims.credential_time_ms !== undefined) {
    issuedAt = Number.isSafeInteger(claims.credential_time_ms) ? claims.credential_time_ms : null;
  } else if (Number.isSafeInteger(claims.iat)) {
    issuedAt = claims.iat * 1000;
  }
  return (
    Number.isSafeInteger(issuedAt) &&
    issuedAt >= 0 &&
    changes.every(value => {
      // Persisted revisions are full timestamps, not ambiguous date-only or numeric values.
      const timestamp =
        value instanceof Date
          ? value.getTime()
          : typeof value === 'string' &&
              /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
            ? Date.parse(value)
            : NaN;
      return Number.isFinite(timestamp) && timestamp <= issuedAt;
    })
  );
}

/** A role refresh is not a new login. Retain the original expiry, issue time,
 * authenticator proof and enrollment ID, and never mint missing authority. */
function roleRefreshClaims(claims, user, role, now = Date.now()) {
  if (
    !sessionCredentialsCurrent(claims, user) ||
    !Number.isSafeInteger(claims.iat) ||
    claims.iat <= 0 ||
    !Number.isSafeInteger(claims.exp) ||
    claims.exp <= claims.iat ||
    claims.exp * 1000 <= now
  ) {
    return null;
  }
  const result = { id: user.id, email: user.email, role, iat: claims.iat, exp: claims.exp };
  for (const field of ['amr', 'auth_time', 'auth_time_ms', 'credential_time_ms', 'jti']) {
    if (Object.hasOwn(claims, field)) {
      result[field] = claims[field];
    }
  }
  return result;
}

// Enrollment requires a recent actual password login, not a stale cookie or
// an OTP/recovery session. The per-login ID binds pending setup to that login.
function freshPasswordEnrollmentId(claims, user, now = Date.now()) {
  if (
    !user ||
    user.verified !== true ||
    !sessionCredentialsCurrent(claims, user) ||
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
module.exports = {
  sessionUserId,
  sessionCredentialsCurrent,
  roleRefreshClaims,
  freshPasswordEnrollmentId,
};
