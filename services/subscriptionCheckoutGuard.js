'use strict';

const dbUnified = require('../db-unified');
const subscriptionService = require('./subscriptionService');

const TERMINAL_STATUSES = new Set(['canceled', 'incomplete_expired']);
const CONTRACT_CONFLICT_MESSAGE =
  'An existing subscription needs to be managed through billing. Open your subscription page to recover, upgrade or downgrade that subscription rather than starting another one.';

/** Read every subscription belonging to this account, including canceled history for trial eligibility.
 * A storage failure must not be interpreted as "no previous subscription" for a paid checkout.
 */
async function checkoutSubscriptionRecords(userId) {
  if (!userId) {
    throw new Error('An authenticated account is required to check subscription status');
  }
  try {
    const records = await dbUnified.find('subscriptions', { userId }, { throwOnError: true });
    if (!Array.isArray(records)) {
      throw new Error('Unexpected subscription result');
    }
    return records.filter(record => record?.userId === userId);
  } catch {
    const error = new Error('Subscription status could not be checked. Please try again.');
    error.statusCode = 503;
    throw error;
  }
}

/** A Stripe contract is a potential billing obligation even when it no longer grants access.
 * Only a confirmed terminal Stripe state permits a separate subscription. Manual paid entitlements
 * with no Stripe subscription are also conflicts while live, as before.
 */
function conflictingSubscription(records) {
  return (
    records.find(
      record =>
        !TERMINAL_STATUSES.has(record.status) &&
        (Boolean(record.stripeSubscriptionId) ||
          (record.plan && record.plan !== 'free' && subscriptionService.isLiveEntitlement(record)))
    ) || null
  );
}

module.exports = {
  checkoutSubscriptionRecords,
  conflictingSubscription,
  CONTRACT_CONFLICT_MESSAGE,
};
