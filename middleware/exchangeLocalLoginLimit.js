'use strict';

const rateLimit = require('express-rate-limit');
const { localPreviewRequestAllowed } = require('./exchangeLocalPreview');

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
    const limiter = localPreviewRequestAllowed(req) ? localFailures : strictAuthLimiter;
    return limiter(req, res, next);
  };
}

module.exports = { createLocalPreviewAwareLoginLimiter };
