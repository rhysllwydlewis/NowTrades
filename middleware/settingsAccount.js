'use strict';

/**
 * The settings page binds its writes (and its second account read) to the
 * account that populated the form. An account switch in another tab must
 * never let stale settings mutate a different authenticated account.
 * Existing API clients without the header retain their authenticated behavior.
 */
function requireSettingsAccount(req, res, next) {
  const expected = req.get('X-Settings-Account');
  if (expected !== undefined && expected !== req.user?.id) {
    return res.status(409).json({
      code: 'SESSION_CHANGED',
      error: 'Your account changed. Reload settings before continuing.',
    });
  }
  return next();
}

function settingsAccountAuth(authenticate) {
  return (req, res, next) =>
    authenticate(req, res, error => (error ? next(error) : requireSettingsAccount(req, res, next)));
}

module.exports = { requireSettingsAccount, settingsAccountAuth };
