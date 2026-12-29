'use strict';

const { getAccountRestriction } = require('../utils/accountRestriction');

/** Only live, genuine trade accounts may publish a linked supplier's services.
 * A historic suspended flag alone is not a current suspension.
 */
function isPublicTradeOwner(user, now = Date.now()) {
  return Boolean(
    user &&
    typeof user.id === 'string' &&
    user.id &&
    user.role === 'supplier' &&
    !user.isTest &&
    !user.demoOnly &&
    !user.deleted &&
    !user.isDeleted &&
    !user.deletedAt &&
    !user.deactivated &&
    !user.deactivatedAt &&
    user.active !== false &&
    !getAccountRestriction(user, now)
  );
}
function publicTradeOwnerIds(users) {
  return new Set((users || []).filter(user => isPublicTradeOwner(user)).map(user => user.id));
}
module.exports = { isPublicTradeOwner, publicTradeOwnerIds };
