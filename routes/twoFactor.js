/**
 * Two-Factor Authentication Routes
 * Handles 2FA setup, verification, and management
 */

'use strict';

const express = require('express');
const logger = require('../utils/logger');
const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const crypto = require('crypto');

const dbUnified = require('../db-unified');
const { authRequired, getUserFromCookie } = require('../middleware/auth');
const { freshPasswordEnrollmentId } = require('../utils/sessionClaims');
const { dropLiveSessions } = require('../utils/accountRestriction');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter } = require('../middleware/rateLimits');
const { encrypt, decrypt, hash, verifyHash } = require('../utils/encryption');

/**
 * Check a six-digit authenticator code against an encrypted secret. A missing or non-string code
 * simply fails, so callers never branch on what the user sent before the check runs.
 */
function verifyTotpCode(encryptedSecret, token) {
  if (!encryptedSecret || typeof token !== 'string' || !/^\d{6}$/.test(token)) {
    return false;
  }
  return speakeasy.totp.verify({
    secret: decrypt(encryptedSecret),
    encoding: 'base32',
    token,
    window: 2, // Allow 2 time steps before/after for clock skew
  });
}

/**
 * Check a backup code against the stored hashes. A missing or non-string code fails.
 */
function verifyBackupCode(backupCode, hashedCodes) {
  const code = typeof backupCode === 'string' ? backupCode.toUpperCase() : '';
  return (Array.isArray(hashedCodes) ? hashedCodes : []).some(hashed => verifyHash(code, hashed));
}

// Credential checks and their state-changing writes must observe the same
// persisted revision, including races with password changes or resets.
function unchangedCredentialFields(user) {
  return Object.fromEntries(
    ['passwordHash', 'passwordChangedAt', 'twoFactorChangedAt', 'accessChangedAt'].map(key => [
      key,
      user[key] === undefined ? { $exists: false } : user[key],
    ])
  );
}

const router = express.Router();
router.use((_req, res, next) => {
  res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
  next();
});

/**
 * POST /api/me/2fa/setup
 * Generate 2FA secret and QR code
 */
router.post('/setup', csrfProtection, writeLimiter, authRequired, async (req, res) => {
  try {
    const userId = req.user.id;
    const user = await dbUnified.findOne('users', { id: userId });
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Sign in again' });
    }
    if (user.twoFactorEnabled === true) {
      return res.status(409).json({
        ok: false,
        error:
          'Two-factor authentication is already enabled. Disable it with a current code before setting up another authenticator.',
      });
    }

    const enrollmentId = freshPasswordEnrollmentId(getUserFromCookie(req), user);
    if (!enrollmentId) {
      return res.status(403).json({
        ok: false,
        error: 'Sign in again with your password before setting up an authenticator.',
      });
    }

    // Generate 2FA secret
    const secret = speakeasy.generateSecret({
      name: `NowTrades (${req.user.email})`,
      issuer: 'NowTrades',
    });

    // Generate QR code
    const qrCode = await QRCode.toDataURL(secret.otpauth_url);

    // Generate 10 backup codes
    const backupCodes = Array.from({ length: 10 }, () =>
      crypto.randomBytes(4).toString('hex').toUpperCase()
    );

    // Encrypt secret and hash backup codes
    const encryptedSecret = encrypt(secret.base32);
    const hashedBackupCodes = backupCodes.map(code => hash(code));

    // Save to database
    const changed = await dbUnified.updateOne(
      'users',
      { id: userId, twoFactorEnabled: { $ne: true }, ...unchangedCredentialFields(user) },
      {
        $set: {
          twoFactorSecret: encryptedSecret,
          twoFactorBackupCodes: hashedBackupCodes,
          twoFactorBackupCodeRevision: 0,
          twoFactorSetupSessionId: enrollmentId,
          twoFactorEnabled: false, // Not enabled until verified
        },
      }
    );
    if (!changed) {
      return res
        .status(409)
        .json({ ok: false, error: 'Authenticator setup changed. Please reload.' });
    }

    return res.json({
      ok: true,
      qrCode,
      manualKey: secret.base32,
      backupCodes,
      message: 'Scan the QR code with your authenticator app, then verify to enable 2FA',
    });
  } catch (error) {
    logger.error('2FA setup error:', error);
    return res.status(500).json({
      ok: false,
      error: 'Failed to setup 2FA',
      message: error.message,
    });
  }
});

/**
 * POST /api/me/2fa/verify
 * Verify 2FA token and enable 2FA
 */
router.post('/verify', csrfProtection, writeLimiter, authRequired, async (req, res) => {
  try {
    const userId = req.user.id;
    const { token } = req.body;

    // Get user with 2FA secret
    const user = await dbUnified.findOne('users', { id: userId });

    if (!user || !user.twoFactorSecret) {
      return res.status(400).json({
        ok: false,
        error: '2FA not set up. Please call /setup first',
      });
    }

    // Verify token
    const verified = verifyTotpCode(user.twoFactorSecret, token);

    if (!verified) {
      return res.status(400).json({
        ok: false,
        error: token ? 'Invalid token' : 'Token is required',
        message: 'The code you entered is incorrect. Please try again.',
      });
    }

    if (user.twoFactorEnabled === true) {
      return res.json({ ok: true, message: '2FA is already enabled' });
    }
    const enrollmentId = freshPasswordEnrollmentId(getUserFromCookie(req), user);
    if (!enrollmentId || user.twoFactorSetupSessionId !== enrollmentId) {
      return res
        .status(403)
        .json({ ok: false, error: 'Sign in again and start a fresh authenticator setup.' });
    }

    // Enable only the authenticator whose code we just verified.
    const changed = await dbUnified.updateOne(
      'users',
      {
        id: userId,
        twoFactorSecret: user.twoFactorSecret,
        twoFactorEnabled: { $ne: true },
        twoFactorSetupSessionId: enrollmentId,
        ...unchangedCredentialFields(user),
      },
      {
        $set: { twoFactorEnabled: true, twoFactorChangedAt: new Date().toISOString() },
        $unset: { twoFactorSetupSessionId: '' },
      }
    );
    if (!changed) {
      return res
        .status(409)
        .json({ ok: false, error: 'Authenticator setup changed. Please reload.' });
    }

    dropLiveSessions(userId);
    return res.json({
      ok: true,
      reauthRequired: true,
      message: '2FA has been enabled successfully',
    });
  } catch (error) {
    logger.error('2FA verify error:', error);
    return res.status(500).json({
      ok: false,
      error: 'Failed to verify 2FA token',
      message: error.message,
    });
  }
});

/**
 * POST /api/me/2fa/disable
 * Disable 2FA (requires current 2FA token or backup code)
 */
router.post('/disable', csrfProtection, writeLimiter, authRequired, async (req, res) => {
  try {
    const userId = req.user.id;
    const { token, backupCode } = req.body;

    const user = await dbUnified.findOne('users', { id: userId });

    if (!user || !user.twoFactorEnabled) {
      return res.status(400).json({
        ok: false,
        error: '2FA is not enabled',
      });
    }

    // Verify with the authenticator code first, then with a backup code
    const otpVerified = verifyTotpCode(user.twoFactorSecret, token);
    const backupVerified = !otpVerified && verifyBackupCode(backupCode, user.twoFactorBackupCodes);
    const verified = otpVerified || backupVerified;

    if (!verified) {
      return res.status(400).json({
        ok: false,
        error:
          token || backupCode ? 'Invalid token or backup code' : 'Token or backup code is required',
      });
    }

    // Disable 2FA and remove secrets
    const changed = await dbUnified.updateOne(
      'users',
      {
        id: userId,
        twoFactorEnabled: true,
        twoFactorSecret:
          user.twoFactorSecret === undefined ? { $exists: false } : user.twoFactorSecret,
        ...unchangedCredentialFields(user),
        ...(backupVerified
          ? {
              twoFactorBackupCodeRevision:
                user.twoFactorBackupCodeRevision === undefined
                  ? { $exists: false }
                  : user.twoFactorBackupCodeRevision,
            }
          : {}),
      },
      {
        $set: { twoFactorEnabled: false, twoFactorChangedAt: new Date().toISOString() },
        $unset: {
          twoFactorSecret: '',
          twoFactorBackupCodes: '',
          twoFactorBackupCodeRevision: '',
          twoFactorSetupSessionId: '',
        },
      }
    );
    if (!changed) {
      return res
        .status(409)
        .json({ ok: false, error: 'Authenticator setup changed. Please reload.' });
    }

    dropLiveSessions(userId);
    return res.json({
      ok: true,
      reauthRequired: true,
      message: '2FA has been disabled',
    });
  } catch (error) {
    logger.error('2FA disable error:', error);
    return res.status(500).json({
      ok: false,
      error: 'Failed to disable 2FA',
      message: error.message,
    });
  }
});

/**
 * GET /api/me/2fa/status
 * Get 2FA status for current user
 */
router.get('/status', authRequired, async (req, res) => {
  try {
    const userId = req.user.id;
    const user = await dbUnified.findOne('users', { id: userId });

    res.json({
      ok: true,
      enabled: Boolean(user?.twoFactorEnabled),
      hasBackupCodes: Boolean(user?.twoFactorBackupCodes?.length),
    });
  } catch (error) {
    logger.error('2FA status error:', error);
    res.status(500).json({
      ok: false,
      error: 'Failed to get 2FA status',
      message: error.message,
    });
  }
});

module.exports = router;
