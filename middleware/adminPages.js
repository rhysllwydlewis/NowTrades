/**
 * Admin Page Protection Middleware
 * Protects all admin HTML pages from unauthorized access at the server level
 * CRITICAL: This middleware MUST come before express.static()
 */

'use strict';

const logger = require('../utils/logger');
const {
  posix: { normalize },
} = require('node:path');
const { authRequiredForHtml } = require('./auth');
const { getAdminPagesAllowlist } = require('../config/adminRegistry');

// Allowlist of valid admin pages derived from the central admin registry.
// Both the canonical clean URLs and legacy .html variants are included so that
// protection is enforced regardless of which form the browser requests.
// Add new pages to config/adminRegistry.js — do NOT edit this list directly.
const ADMIN_PAGES = getAdminPagesAllowlist();
const registeredAdminPages = new Set(ADMIN_PAGES);

function isRegisteredAdminPage(pathname) {
  try {
    const canonical = normalize(decodeURIComponent(pathname)).replace(/\/$/, '').toLowerCase();
    return registeredAdminPages.has(canonical);
  } catch {
    // The normal routing/static layer is responsible for malformed request paths.
    return false;
  }
}

/**
 * Admin HTML Page Protection Middleware
 * Checks authentication and authorization for admin pages
 * @returns {Function} Express middleware
 */
function adminPageProtectionMiddleware() {
  return (req, res, next) => {
    if (!isRegisteredAdminPage(req.path)) {
      return next();
    }

    res.set('Cache-Control', 'private, no-store');
    return authRequiredForHtml(req, res, () => {
      if (req.user.role !== 'admin') {
        logger.warn('Admin page access denied (insufficient role)', {
          path: req.path,
          userId: req.user.id,
          userRole: req.user.role,
        });
        return res.redirect('/auth?reason=forbidden&required=admin');
      }
      return next();
    });
  };
}

module.exports = {
  adminPageProtectionMiddleware,
  ADMIN_PAGES,
};
