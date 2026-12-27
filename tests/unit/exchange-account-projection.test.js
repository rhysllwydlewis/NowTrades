'use strict';
const { stripUserCredentials } = require('../../utils/userCredentialProjection');
const { stripSecretFields } = require('../../utils/adminExportSanitizer');

test('account/profile and administrator exports exclude factor key, hashes and enrollment bindings', () => {
  const user = {
    id: 'synthetic-user',
    email: 'synthetic@example.invalid',
    twoFactorEnabled: true,
    passwordHash: 'synthetic',
    resetToken: 'synthetic',
    verificationToken: 'synthetic',
    twoFactorSecret: 'synthetic',
    twoFactorBackupCodes: ['synthetic'],
    twoFactorSetupSessionId: 'synthetic',
    twoFactorBackupCodeRevision: 2,
    twoFactorChangedAt: '2026-12-27T12:00:00Z',
  };
  const expected = { id: user.id, email: user.email, twoFactorEnabled: true };
  expect(stripUserCredentials(user)).toEqual(expected);
  expect(stripSecretFields(user)).toEqual(expected);
  expect(user.twoFactorSecret).toBe('synthetic'); // source record unchanged
});
