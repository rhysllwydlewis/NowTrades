'use strict';

const db = require('../db-unified');
const { isOwnerAccount } = require('./domain-admin');
const { getUserFromCookie } = require('./auth');
const { sessionCredentialsCurrent } = require('../utils/sessionClaims');

/** The authenticated actor must still be the configured/seeded owner in the
 * account store. A generic admin JWT, role name or custom grant is not enough. */
async function currentOwner(req) {
  if (req.user?.role !== 'admin' || !req.user.id) {
    return null;
  }
  const actor = await db.findOne('users', { id: req.user.id }, { throwOnError: true });
  if (
    !actor ||
    actor.id !== req.user.id ||
    actor.verified !== true ||
    !isOwnerAccount(actor) ||
    !sessionCredentialsCurrent(getUserFromCookie(req), actor)
  ) {
    return null;
  }
  return { id: actor.id, email: actor.email, role: actor.role };
}

async function requireCurrentOwner(req, res, next) {
  try {
    const owner = await currentOwner(req);
    if (!owner) {
      return res
        .status(403)
        .json({
          error: 'Only the account owner can manage administrative privileges.',
          code: 'OWNER_REQUIRED',
        });
    }
    return next();
  } catch {
    return res.status(503).json({ error: 'Unable to verify current owner authority.' });
  }
}

module.exports = { currentOwner, requireCurrentOwner };
