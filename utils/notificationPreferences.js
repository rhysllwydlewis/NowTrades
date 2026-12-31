'use strict';

const DIGEST_CADENCES = Object.freeze(['none', 'daily', 'weekly']);

// The old "notify" field is still the only preference on some accounts.
function accountEmailEnabled(user) {
  return (user.notify_account ?? user.notify) !== false;
}

function communityEmailCadence(user) {
  const saved = user?.communityNotificationPreferences?.email;
  if (saved === undefined || saved === null) {
    return 'none';
  }
  // Preserve this old, never-delivered choice. Do not enrol it in another cadence.
  return DIGEST_CADENCES.includes(saved) || saved === 'immediate' ? saved : 'unknown';
}

module.exports = { DIGEST_CADENCES, accountEmailEnabled, communityEmailCadence };
