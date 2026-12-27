'use strict';

// These account internals are never needed in a general user profile or
// account data export. The dedicated authenticated setup endpoint is the only
// place a newly generated authenticator QR/manual key/recovery codes appear.
const CREDENTIAL_FIELDS = Object.freeze([
  'passwordHash',
  'password',
  'resetToken',
  'resetTokenExpiresAt',
  'verificationToken',
  'verificationTokenExpiresAt',
  'emailVerificationToken',
  'twoFactorSecret',
  'twoFactorBackupCodes',
  'twoFactorSetupSessionId',
  'twoFactorBackupCodeRevision',
  'twoFactorChangedAt',
]);
function stripUserCredentials(user) {
  const sanitized = { ...user };
  for (const field of CREDENTIAL_FIELDS) {
    delete sanitized[field];
  }
  return sanitized;
}
module.exports = { stripUserCredentials };
