'use strict';

const { getUserFromCookie } = require('./auth');

// These are reserved operator-provisioned test identities, not every admin or
// every user with an admin claim. They need site-admin role for Exchange's
// independent review gates but must never acquire ordinary website admin access.
const reviewers = new Set(['exchange-hosted-reviewer-one-v1', 'exchange-hosted-reviewer-two-v1']);
const entryPages = new Set([
  '/',
  '/index.html',
  '/auth',
  '/auth.html',
  '/exchange',
  '/exchange.html',
  '/exchange-admin',
  '/exchange-admin.html',
  '/exchange-info',
  '/exchange-info.html',
  '/favicon.ico',
]);
const sessionReads = new Set([
  '/api/auth/me',
  '/api/v1/auth/me',
  '/api/csrf-token',
  '/api/v1/csrf-token',
  '/api/me/2fa/status',
  '/api/v1/me/2fa/status',
]);
const sessionWrites = new Set(
  ['/api/auth', '/api/v1/auth'].flatMap(prefix =>
    ['/login', '/login-2fa', '/logout'].map(suffix => prefix + suffix)
  )
);

function canonicalReviewerPath(pathname) {
  if (typeof pathname !== 'string') {
    return null;
  }
  try {
    const decoded = decodeURIComponent(pathname);
    // Refuse traversal, alternate stream names, backslashes and double decoding
    // instead of relying on differing Express/static/path normalization rules.
    if (
      !decoded.startsWith('/') ||
      /[%:\\]/u.test(decoded) ||
      Array.from(decoded).some(character => {
        const code = character.charCodeAt(0);
        return code <= 32 || code === 127;
      }) ||
      decoded.includes('//') ||
      decoded.split('/').some(segment => /\.+$/u.test(segment))
    ) {
      return null;
    }
    return decoded.replace(/\/$/, '').toLowerCase() || '/';
  } catch {
    return null;
  }
}

function reviewerRequestAllowed(req) {
  const pathname = canonicalReviewerPath(req.path);
  if (!pathname) {
    return false;
  }
  const read = req.method === 'GET' || req.method === 'HEAD';
  if (
    read &&
    (entryPages.has(pathname) || sessionReads.has(pathname) || pathname.startsWith('/assets/'))
  ) {
    return true;
  }
  if (req.method === 'POST' && sessionWrites.has(pathname)) {
    return true;
  }
  // The Exchange router independently verifies availability, identity, fresh
  // OTP, participant/staff scope and each command. No other API is admitted.
  return (read || req.method === 'POST') && pathname.startsWith('/api/exchange/v1/');
}

function exchangeHostedReviewerBoundary(env = process.env) {
  return (req, res, next) => {
    if (
      env.NODE_ENV !== 'development' ||
      env.NOWTRADES_PRIVATE_DEMO !== 'true' ||
      env.EXCHANGE_LOCAL_PREVIEW === 'true' ||
      !reviewers.has(getUserFromCookie(req)?.id) ||
      reviewerRequestAllowed(req)
    ) {
      return next();
    }
    // Keep this restriction when the hosted Exchange itself is turned off:
    // existing signed reviewer cookies must not gain ordinary site privileges.
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    return res.status(404).type('text').send('Page not found');
  };
}

module.exports = { exchangeHostedReviewerBoundary, reviewerRequestAllowed };
