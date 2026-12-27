'use strict';

const rateLimit = require('express-rate-limit');
const { localPreviewEnabled, localPreviewRequestAllowed } = require('./exchangeLocalPreview');

/** The isolated preview shares one loopback IP across multiple synthetic roles.
 * Count failed credential attempts rather than successful sign-ins, but keep the
 * same five-attempt window. Ordinary authentication uses its existing limiter. */
function createLocalPreviewAwareLoginLimiter(strictAuthLimiter) {
  const localFailures = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: 'Too many login attempts, please try again later.',
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    requestWasSuccessful: (_req, res) => res.statusCode >= 200 && res.statusCode < 300,
  });
  return function loginLimiter(req, res, next) {
    if (
      !localPreviewEnabled() ||
      process.env.NODE_ENV !== 'development' ||
      process.env.EXCHANGE_MODE !== 'sandbox'
    ) {
      return strictAuthLimiter(req, res, next);
    }
    if (!localPreviewRequestAllowed(req)) {
      res.set('Cache-Control', 'private, no-store');
      return res.status(404).json({ error: 'Page not found' });
    }
    return localFailures(req, res, next);
  };
}

module.exports = { createLocalPreviewAwareLoginLimiter };
