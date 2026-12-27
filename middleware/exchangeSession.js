'use strict';
const { sessionUserId } = require('../utils/sessionClaims');

// Shared rules for both the HTML boundary and the private Exchange API.
function hasRecentOtp(claims, now = Date.now()) {
  if (
    !sessionUserId(claims) ||
    !Array.isArray(claims.amr) ||
    !claims.amr.includes('otp') ||
    !Number.isInteger(claims.auth_time)
  ) {
    return false;
  }
  if (
    claims.auth_time_ms !== undefined &&
    (!Number.isSafeInteger(claims.auth_time_ms) ||
      Math.floor(claims.auth_time_ms / 1000) !== claims.auth_time)
  ) {
    return false;
  }
  const age = now - (claims.auth_time_ms ?? claims.auth_time * 1000);
  return Number.isFinite(age) && age >= 0 && age <= 900000;
}

function hasCurrentOtpAccount(claims, user, now = Date.now()) {
  if (
    !user ||
    user.id !== claims?.id ||
    user.verified !== true ||
    user.twoFactorEnabled !== true ||
    !hasRecentOtp(claims, now)
  ) {
    return false;
  }
  const authenticatedAt = claims.auth_time_ms ?? claims.auth_time * 1000;
  return ['passwordChangedAt', 'twoFactorChangedAt'].every(
    key =>
      user[key] === null ||
      user[key] === undefined ||
      (Number.isFinite(Date.parse(user[key])) && Date.parse(user[key]) <= authenticatedAt)
  );
}
module.exports = { hasRecentOtp, hasCurrentOtpAccount };
