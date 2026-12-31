'use strict';

const PUBLIC_BANNER = 'public-banner';
const NOTIFICATION_ONLY = 'notification-only';

// Older Quick Notify records were saved with active:true and these delivery
// fields, but no audience or publication intent. A public announcement that was
// separately notified looks identical. Do not guess which one it was.
function isUnverifiedLegacyNotice(announcement) {
  if (!announcement || [PUBLIC_BANNER, NOTIFICATION_ONLY].includes(announcement.visibility)) {
    return false;
  }
  return (
    (announcement.visibility !== null && announcement.visibility !== undefined) ||
    ['notifiedCount', 'lastNotifiedAt', 'notificationAudience'].some(key =>
      Object.hasOwn(announcement, key)
    )
  );
}

function isPublicAnnouncement(announcement) {
  return (
    announcement?.active === true &&
    announcement.visibility !== NOTIFICATION_ONLY &&
    !isUnverifiedLegacyNotice(announcement)
  );
}

function adminAnnouncement(announcement) {
  return { ...announcement, publicationUnverified: isUnverifiedLegacyNotice(announcement) };
}

module.exports = {
  PUBLIC_BANNER,
  NOTIFICATION_ONLY,
  isUnverifiedLegacyNotice,
  isPublicAnnouncement,
  adminAnnouncement,
};
