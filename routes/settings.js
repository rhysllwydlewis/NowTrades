/**
 * User Settings Routes
 * Handles user notification preferences and settings
 */

'use strict';

const express = require('express');
const jwt = require('jsonwebtoken');
const {
  authRequired,
  setAuthCookie,
  clearAuthCookie,
  getUserFromCookie,
  JWT_SECRET,
} = require('../middleware/auth');
const { roleRefreshClaims } = require('../utils/sessionClaims');
const { getAccountRestriction } = require('../utils/accountRestriction');
const { csrfProtection } = require('../middleware/csrf');
const { settingsAccountAuth } = require('../middleware/settingsAccount');
const { writeLimiter } = require('../middleware/rateLimits');
const { getFeatureFlags } = require('../middleware/features');
const dbUnified = require('../db-unified');
const logger = require('../utils/logger');
const partnerRegistrationRisk = require('../services/partnerRegistrationRiskService');
const accountTypeConversion = require('../services/accountTypeConversion.service');

const router = express.Router();
const accountAuth = settingsAccountAuth(authRequired);

// Resolves role from `targetRole` (this route's body shape), not `role` — the
// registration route's own guard instance only fires for `{ role: 'supplier' }`
// bodies and would never trigger for this endpoint otherwise.
const accountTypeConversionRiskGuard = partnerRegistrationRisk.registrationRiskGuard({
  roleResolver: req => (req.body?.targetRole === 'supplier' ? 'supplier' : null),
});

// Keep this list in sync with services/actionPromptService.js's action keys.
const ACTION_PROMPT_BOOLEAN_FIELDS = [
  'enabled',
  'missingPackages',
  'incompleteProfile',
  'missingPhotos',
  'uncategorized',
  'packagesMissingPhotos',
];

/**
 * Validate emailPrefs.actionPrompts.* boolean fields and stage the provided
 * ones onto updateFields. Pulled out of the POST handler below purely to keep
 * its cyclomatic complexity down as the field list has grown — behaviour
 * (validation order, error text, which fields get written) is unchanged.
 *
 * @param {Object} ap - req.body.emailPrefs.actionPrompts
 * @param {Object} updateFields - Mutated in place with any valid fields
 * @returns {string|null} Error message if a field fails validation, else null
 */
function applyActionPromptPrefs(ap, updateFields) {
  for (const field of ACTION_PROMPT_BOOLEAN_FIELDS) {
    if (ap[field] !== undefined && typeof ap[field] !== 'boolean') {
      return `emailPrefs.actionPrompts.${field} must be a boolean`;
    }
  }
  for (const field of ACTION_PROMPT_BOOLEAN_FIELDS) {
    if (ap[field] !== undefined) {
      updateFields[`emailPrefs.actionPrompts.${field}`] = ap[field];
    }
  }
  return null;
}

const ACCOUNT_TYPE_CONVERSION_STATUS_BY_CODE = {
  NOT_FOUND: 404,
  ADMIN_ROLE_PROTECTED: 403,
  ALREADY_TARGET_ROLE: 409,
  VALIDATION_ERROR: 400,
  COOLDOWN_ACTIVE: 429,
  SUPPLIER_PROFILE_PROVISIONING_FAILED: 500,
  SUPPLIER_SUSPEND_FAILED: 500,
  UPDATE_FAILED: 500,
  ACCOUNT_CHANGED: 409,
};

/**
 * GET /api/me/settings
 * Get user notification settings including email preferences
 */
router.get('/', accountAuth, async (req, res) => {
  try {
    const user = await dbUnified.findOne('users', { id: req.user.id });
    if (!user) {
      return res.status(404).json({ error: 'Not found' });
    }
    // Default ON when field is absent (backward compatible)
    const actionPrompts = user.emailPrefs?.actionPrompts || {};

    // Newsletter status is read-only here — subscribing/unsubscribing goes
    // through routes/newsletter.js's own endpoints (double opt-in confirm
    // flow on subscribe), not this endpoint, so there's one source of truth
    // for that consent state.
    let newsletterStatus = 'not-subscribed';
    if (user.email) {
      const subscriber = await dbUnified.findOne('newsletterSubscribers', {
        email: String(user.email).toLowerCase().trim(),
      });
      if (subscriber) {
        newsletterStatus = subscriber.status || 'not-subscribed';
      }
    }

    return res.json({
      // notify_account is the field every actual send-gate checks
      // (utils/postmark.js, services/queue/workers/email.worker.js) — read
      // it here too, not the deprecated `notify` field, so a value set via
      // this endpoint or via PUT /api/auth/preferences reads back the same
      // either way. Fall back to the legacy `notify` field only when
      // notify_account was never explicitly set: a user who unchecked this
      // toggle before notify_account existed already expressed their real
      // preference via `notify: false`, and this endpoint now also writes
      // notify_account going forward — without this fallback, re-reading
      // their settings would silently show the toggle as back on.
      notify:
        user.notify_account !== undefined ? user.notify_account !== false : user.notify !== false,
      emailPrefs: {
        actionPrompts: {
          enabled: actionPrompts.enabled !== false,
          missingPackages: actionPrompts.missingPackages !== false,
          incompleteProfile: actionPrompts.incompleteProfile !== false,
          missingPhotos: actionPrompts.missingPhotos !== false,
          uncategorized: actionPrompts.uncategorized !== false,
          packagesMissingPhotos: actionPrompts.packagesMissingPhotos !== false,
        },
      },
      newsletterStatus,
      communityDigestCadence: user.communityNotificationPreferences?.email || 'weekly',
      browseNudgeOptOut: user.browseNudgeOptOut === true,
      verificationReminderOptOut: user.verificationReminderOptOut === true,
      verified: user.verified === true || user.emailVerified === true,
    });
  } catch (error) {
    logger.error('Error fetching user settings:', error);
    return res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

/**
 * POST /api/me/settings
 * Update user notification settings including email preferences
 */
router.post('/', writeLimiter, accountAuth, csrfProtection, async (req, res) => {
  try {
    const body = req.body || {};
    const updateFields = {};

    // notify_account is the field every actual send-gate checks
    // (utils/postmark.js's sendNotificationEmail, services/queue/workers/
    // email.worker.js) — this endpoint previously only wrote the deprecated
    // `notify` field, so unchecking the toggle here silently had no effect
    // on whether the user actually kept receiving account-notification
    // email. Write both, mirroring PUT /api/auth/preferences. Gated on
    // `!== undefined` like every other field below — this previously wrote
    // unconditionally, so any caller posting a partial payload (e.g. just
    // `{ browseNudgeOptOut: true }`) silently disabled the user's account
    // notifications as a side effect of a request that never mentioned them.
    const notify = body.notify === undefined ? undefined : Boolean(body.notify);
    if (body.notify !== undefined) {
      updateFields.notify = notify;
      updateFields.notify_account = notify;
    }

    // Update emailPrefs.actionPrompts if provided
    if (body.emailPrefs && typeof body.emailPrefs.actionPrompts === 'object') {
      const actionPromptError = applyActionPromptPrefs(body.emailPrefs.actionPrompts, updateFields);
      if (actionPromptError) {
        return res.status(400).json({ error: actionPromptError });
      }
    }

    const VALID_DIGEST_CADENCES = ['immediate', 'daily', 'weekly', 'none'];
    if (body.communityDigestCadence !== undefined) {
      if (!VALID_DIGEST_CADENCES.includes(body.communityDigestCadence)) {
        return res.status(400).json({
          error: `communityDigestCadence must be one of: ${VALID_DIGEST_CADENCES.join(', ')}`,
        });
      }
      updateFields['communityNotificationPreferences.email'] = body.communityDigestCadence;
    }

    if (body.browseNudgeOptOut !== undefined) {
      if (typeof body.browseNudgeOptOut !== 'boolean') {
        return res.status(400).json({ error: 'browseNudgeOptOut must be a boolean' });
      }
      updateFields.browseNudgeOptOut = body.browseNudgeOptOut;
    }

    if (body.verificationReminderOptOut !== undefined) {
      if (typeof body.verificationReminderOptOut !== 'boolean') {
        return res.status(400).json({ error: 'verificationReminderOptOut must be a boolean' });
      }
      updateFields.verificationReminderOptOut = body.verificationReminderOptOut;
    }

    const updated = await dbUnified.updateOne('users', { id: req.user.id }, { $set: updateFields });
    if (!updated) {
      return res.status(404).json({ error: 'Not found' });
    }
    return res.json({ ok: true, notify });
  } catch (error) {
    logger.error('Error updating user settings:', error);
    return res.status(500).json({ error: 'Failed to update settings' });
  }
});

/**
 * POST /api/v1/me/settings/account-type
 * Self-service conversion between `customer` and `supplier`.
 * See docs/ACCOUNT_TYPE_CONVERSION_PLAN.md for the full design.
 */
router.post(
  '/account-type',
  writeLimiter,
  accountAuth,
  csrfProtection,
  (req, res, next) => {
    // The risk guard reads req.body.email directly and hashes/assesses it for
    // velocity and reputation checks. Overwrite unconditionally — a fallback
    // (`|| req.user.email`) would let an authenticated caller submit an
    // arbitrary email in the body and have the guard assess that identity
    // instead of the account actually being upgraded, evading the checks
    // that identity is supposed to be scored against.
    req.body = req.body || {};
    req.body.email = req.user.email;
    return next();
  },
  async (req, res, next) => {
    // Mirrors routes/auth.js's inline supplierApplications check — only applies
    // when the target role is 'supplier', so it can't go through featureRequired().
    if (req.body.targetRole === 'supplier') {
      const features = await getFeatureFlags();
      if (!features.supplierApplications) {
        return res.status(503).json({
          error: 'Feature temporarily unavailable',
          message: 'Supplier applications are currently disabled. Please try again later.',
          feature: 'supplierApplications',
        });
      }
    }
    return next();
  },
  accountTypeConversionRiskGuard,
  async (req, res) => {
    const { targetRole, supplierInfo } = req.body || {};

    if (targetRole !== 'customer' && targetRole !== 'supplier') {
      return res.status(400).json({ error: 'targetRole must be "customer" or "supplier"' });
    }

    try {
      const user = await dbUnified.findOne('users', { id: req.user.id });
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }
      if (user.role === 'admin') {
        return res
          .status(403)
          .json({ error: 'Admin accounts cannot be converted through this flow' });
      }

      const signed = getUserFromCookie(req);
      if (getAccountRestriction(user) || !roleRefreshClaims(signed, user, user.role)) {
        clearAuthCookie(res);
        return res.status(401).json({
          error: 'Sign in again before changing your account type.',
          code: 'AUTH_REQUIRED',
        });
      }

      const actor = { type: 'self', id: user.id, email: user.email };
      const result =
        targetRole === 'supplier'
          ? await accountTypeConversion.convertToSupplier(user, { supplierInfo, actor })
          : await accountTypeConversion.convertToCustomer(user, { actor });

      // Record the risk-assessment outcome as 'created' rather than letting the
      // guard's res.on('finish') handler fall through to 'completed_without_user',
      // which is excluded from the abuse-detection velocity checks.
      if (targetRole === 'supplier' && req.partnerRegistrationRisk) {
        try {
          await partnerRegistrationRisk.completeRegistrationRisk(req, user.id);
        } catch (riskError) {
          logger.warn('[ACCOUNT-TYPE] risk metadata finalisation failed (non-blocking)', {
            userId: user.id,
            error: riskError.message,
          });
        }
      }

      // Re-reading the persisted account after the conversion closes the race
      // where a password/factor change occurs during profile provisioning.
      // Refresh the role claim only; the original login proof and expiry remain.
      const dashboard = result.role === 'supplier' ? '/dashboard/supplier' : '/dashboard/customer';
      const current = await dbUnified.findOne('users', { id: user.id });
      const refreshed =
        current?.role === result.role && !getAccountRestriction(current)
          ? roleRefreshClaims(signed, current, result.role)
          : null;
      if (!refreshed) {
        clearAuthCookie(res);
        return res.json({
          ok: true,
          role: result.role,
          previousRole: result.previousRole,
          ...(result.billingReviewPending
            ? { billingStatus: 'pending_provider_confirmation' }
            : {}),
          reauthRequired: true,
          redirect: `/auth?reason=security_changed&redirect=${encodeURIComponent(dashboard)}`,
        });
      }
      const token = jwt.sign(refreshed, JWT_SECRET);
      setAuthCookie(res, token, { remember: false });

      return res.json({
        ok: true,
        role: result.role,
        previousRole: result.previousRole,
        ...(result.billingReviewPending ? { billingStatus: 'pending_provider_confirmation' } : {}),
        redirect: dashboard,
      });
    } catch (error) {
      if (error instanceof accountTypeConversion.AccountTypeConversionError) {
        const status = ACCOUNT_TYPE_CONVERSION_STATUS_BY_CODE[error.code] || 400;
        return res.status(status).json({
          error: error.message,
          code: error.code,
          ...(error.retryAfterDays !== undefined ? { retryAfterDays: error.retryAfterDays } : {}),
        });
      }
      if (error.code === 'BILLING_RECONCILIATION_UNAVAILABLE') {
        return res
          .status(503)
          .json({
            error: 'Billing could not be checked. Your account type was not changed.',
            code: error.code,
          });
      }
      logger.error('Error converting account type:', error);
      return res.status(500).json({ error: 'Failed to convert account type' });
    }
  }
);

module.exports = router;
