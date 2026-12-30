'use strict';

// Keep downloads and the normal settings view aligned. Only the stored account
// address is used to resolve its newsletter preference, never client input.
const STRICT = Object.freeze({ throwOnError: true });
const PROMPTS = [
  'enabled',
  'missingPackages',
  'incompleteProfile',
  'missingPhotos',
  'uncategorized',
  'packagesMissingPhotos',
];
const PROFILE_FIELDS = [
  'id',
  'role',
  'name',
  'firstName',
  'lastName',
  'email',
  'phone',
  'location',
  'postcode',
];
const NEWSLETTER_STATES = ['active', 'unsubscribed', 'pending-confirmation', 'not-subscribed'];
const DIGEST_CADENCES = ['none', 'immediate', 'daily', 'weekly'];

async function readNewsletterStatus(db, user, verified) {
  // A sign-in is not proof of ownership of an unconfirmed mailbox. The
  // newsletter is keyed by email rather than account ID.
  if (!verified) {
    return 'email-unverified';
  }
  const email = typeof user.email === 'string' && user.email.trim().toLowerCase();
  const subscriber = email ? await db.findOne('newsletterSubscribers', { email }, STRICT) : null;
  const status = subscriber?.status || 'not-subscribed';
  return NEWSLETTER_STATES.includes(status) ? status : 'unknown';
}

async function readAccountSettings(db, userId) {
  const user = await db.findOne('users', { id: userId }, STRICT);
  if (!user) {
    return null;
  }
  const verified = user.verified === true || user.emailVerified === true;
  const newsletterStatus = await readNewsletterStatus(db, user, verified);
  const actionPrompts = user.emailPrefs?.actionPrompts || {};
  const cadence = user.communityNotificationPreferences?.email || 'weekly';
  const preferences = {
    // The send gate checks notify_account; older records only set notify.
    notify:
      user.notify_account !== undefined ? user.notify_account !== false : user.notify !== false,
    emailPrefs: {
      actionPrompts: Object.fromEntries(PROMPTS.map(key => [key, actionPrompts[key] !== false])),
    },
    newsletterStatus,
    communityDigestCadence: DIGEST_CADENCES.includes(cadence) ? cadence : 'unknown',
    browseNudgeOptOut: user.browseNudgeOptOut === true,
    verificationReminderOptOut: user.verificationReminderOptOut === true,
    verified,
  };
  const profile = Object.fromEntries(
    PROFILE_FIELDS.map(key => [key, typeof user[key] === 'string' ? user[key] : null])
  );
  return { profile, preferences };
}

function buildSettingsCopy({ profile, preferences }) {
  return {
    format: 'nowtrades.account-settings.v1',
    exportedAt: new Date().toISOString(),
    profile,
    preferences,
  };
}

module.exports = { readAccountSettings, buildSettingsCopy };
