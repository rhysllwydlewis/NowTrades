'use strict';

const path = require('node:path');
const { authRequiredForHtml, getUserFromCookie } = require('./auth');
const { hasRecentOtp, hasCurrentOtpAccount } = require('./exchangeSession');
const { getAccountRestriction } = require('../utils/accountRestriction');
const {
  localPreviewEnabled,
  localPreviewRequestAllowed,
  localPreviewIdentity,
} = require('./exchangeLocalPreview');
const {
  hostedBoundaryRequired,
  exchangeSandboxEnabled,
  hostedPreviewRequestAllowed,
  hostedPreviewIdentity,
} = require('./exchangeHostedPreview');

const pages = new Map([
  ['/exchange', 'exchange.html'],
  ['/exchange.html', 'exchange.html'],
  ['/exchange-admin', 'exchange-admin.html'],
  ['/exchange-admin.html', 'exchange-admin.html'],
]);

function sandboxEnabled(env = process.env) {
  return exchangeSandboxEnabled(env);
}
function windowsFilename(segment) {
  // NTFS can resolve trailing spaces/dots and alternate stream spellings to
  // an underlying file. Compare its base name before public static serving.
  const base = segment.split(':', 1)[0].replace(/ +$/, '');
  return base === '.' || base === '..' ? base : base.replace(/[. ]+$/, '');
}
function canonicalPage(requestPath) {
  try {
    const decoded = decodeURIComponent(requestPath).replace(/\\/g, '/');
    const comparable = decoded.split('/').map(windowsFilename).join('/');
    return path.posix.normalize(comparable).replace(/\/$/, '').toLowerCase();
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
async function servePrivatePreview(req, res, env, filename, serve, hosted) {
  const navigation = { allowNavigation: true };
  const allowed = hosted
    ? hostedPreviewRequestAllowed(req, env, navigation)
    : localPreviewRequestAllowed(req, env);
  if (!allowed) {
    return res.status(404).type('text').send('Page not found');
  }
  const target = filename === 'exchange-admin.html' ? '/exchange-admin' : '/exchange';
  const signIn = `/auth?reason=unauthenticated&redirect=${encodeURIComponent(target)}`;
  if (!getUserFromCookie(req)) {
    return res.redirect(302, signIn);
  }
  try {
    const identity = await (hosted
      ? hostedPreviewIdentity(req, env, undefined, navigation)
      : localPreviewIdentity(req, env));
    if (!identity || identity.target !== target) {
      return res.status(404).type('text').send('Page not found');
    }
    if (!hasCurrentOtpAccount(identity.claims, identity.user)) {
      return res.redirect(302, `${signIn}&reauth=exchange`);
    }
    return serve();
  } catch {
    return res.status(503).type('text').send('Secure session unavailable');
  }
}
/**
 * Protect both canonical and legacy forms before template/static middleware.
 * The public sandbox shell contains no private records, but the private
 * workspace's API independently enforces authentication and domain scope.
 * All Exchange pages stay disabled in a production environment.
 */
function exchangePageBoundary(env = process.env) {
  return (req, res, next) => {
    const canonical = canonicalPage(req.path);
    const filename = pages.get(canonical);
    // Windows 8.3 short names are assigned by the filesystem and cannot be
    // safely mapped to participant vs staff shells. Refuse this reserved
    // family rather than allowing static middleware to open either file.
    const shortAlias = /^\/exchan~[0-9]+\.html?$/iu.test(canonical);
    if (!filename && !shortAlias) {
      return next();
    }
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (!filename || !sandboxEnabled(env) || !['GET', 'HEAD'].includes(req.method)) {
      return res.status(404).type('text').send('Page not found');
    }
    const serve = () =>
      res.sendFile(path.join(__dirname, '..', 'public', filename), {
        cacheControl: false,
        lastModified: false,
        acceptRanges: false,
      });
    if (hostedBoundaryRequired(env) || localPreviewEnabled(env)) {
      return servePrivatePreview(req, res, env, filename, serve, hostedBoundaryRequired(env));
    }
    if (filename === 'exchange.html') {
      return serve();
    }

    // The shell is privileged in its own right; never rely on client JS
    // checks or an uncompleted temporary 2FA challenge token.
    const claims = getUserFromCookie(req);
    if (claims && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
      return res.status(503).type('text').send('Secure session configuration required');
    }
    if (!claims) {
      return res.redirect(302, '/auth?reason=unauthenticated&redirect=%2Fexchange-admin');
    }
    const reauthenticate = () =>
      res.redirect(302, '/auth?reason=unauthenticated&redirect=%2Fexchange-admin&reauth=exchange');
    if (!hasRecentOtp(claims)) {
      return reauthenticate();
    }
    return authRequiredForHtml(req, res, async () => {
      try {
        // The shell uses the same verified/current account rule as its API.
        const user = await require('../db-unified').findOne('users', { id: req.user.id });
        if (
          !user ||
          user.role !== 'admin' ||
          !allowlistedAdmin(user.id, env) ||
          getAccountRestriction(user)
        ) {
          return res.status(404).type('text').send('Page not found');
        }
        if (!hasCurrentOtpAccount(claims, user)) {
          return reauthenticate();
        }
        return serve();
      } catch {
        return res.status(503).type('text').send('Secure session unavailable');
      }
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
