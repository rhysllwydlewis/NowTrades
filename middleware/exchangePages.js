'use strict';

const path = require('node:path');
const { authRequiredForHtml, getUserFromCookie } = require('./auth');

const pages = new Map([
  ['/exchange', 'exchange.html'],
  ['/exchange.html', 'exchange.html'],
  ['/exchange-admin', 'exchange-admin.html'],
  ['/exchange-admin.html', 'exchange-admin.html'],
]);

function sandboxEnabled(env = process.env) {
  return env.EXCHANGE_MODE === 'sandbox' && ['test', 'development'].includes(env.NODE_ENV);
}
function canonicalPage(requestPath) {
  try {
    return path.posix.normalize(decodeURIComponent(requestPath)).replace(/\/$/, '').toLowerCase();
  } catch {
    return '';
  }
}
function allowlistedAdmin(id, env = process.env) {
  return String(env.EXCHANGE_ADMIN_USER_IDS || '')
    .split(',')
    .map(v => v.trim())
    .includes(String(id));
}
function hasRecentOtp(claims, now = Date.now()) {
  const age = Math.floor(now / 1000) - Number(claims?.auth_time);
  return Boolean(
    claims &&
    !claims.requires2FA &&
    !claims.purpose &&
    typeof claims.id === 'string' &&
    Array.isArray(claims.amr) &&
    claims.amr.includes('otp') &&
    Number.isInteger(claims.auth_time) &&
    Number.isFinite(age) &&
    age >= 0 &&
    age <= 15 * 60
  );
}

/**
 * Protect both canonical and legacy forms before template/static middleware.
 * The public sandbox shell contains no private records, but the private
 * workspace's API independently enforces authentication and domain scope.
 * All Exchange pages stay disabled in a production environment.
 */
function exchangePageBoundary(env = process.env) {
  return (req, res, next) => {
    const filename = pages.get(canonicalPage(req.path));
    if (!filename) {
      return next();
    }
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (!sandboxEnabled(env) || !['GET', 'HEAD'].includes(req.method)) {
      return res.status(404).type('text').send('Page not found');
    }
    const serve = () =>
      res.sendFile(path.join(__dirname, '..', 'public', filename), {
        cacheControl: false,
        lastModified: false,
        acceptRanges: false,
      });
    if (filename === 'exchange.html') {
      return serve();
    }

    // The shell is privileged in its own right; never rely on client JS
    // checks or an uncompleted temporary 2FA challenge token.
    const claims = getUserFromCookie(req);
    if (claims && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
      return res.status(503).type('text').send('Secure session configuration required');
    }
    if (!claims || claims.requires2FA || !hasRecentOtp(claims)) {
      return res.redirect(302, '/auth?reason=unauthenticated&redirect=%2Fexchange-admin');
    }
    return authRequiredForHtml(req, res, () => {
      if (req.user?.role !== 'admin' || !allowlistedAdmin(req.user.id, env)) {
        return res.status(404).type('text').send('Page not found');
      }
      return serve();
    });
  };
}

module.exports = {
  exchangePageBoundary,
  sandboxEnabled,
  canonicalPage,
  hasRecentOtp,
  allowlistedAdmin,
};
