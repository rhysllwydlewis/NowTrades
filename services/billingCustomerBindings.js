'use strict';

const STRICT = Object.freeze({ throwOnError: true });

// The provider may be configured correctly while two historical local accounts
// still claim the same customer. Neither account can automatically authorise it.
async function readBillingOwner(db, userId, failure) {
  const rows = await db.find('users', { id: userId }, STRICT);
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== userId) {
    throw failure();
  }
  return rows[0];
}

async function assertCustomerBindings(db, owner, customerId, failure) {
  if (typeof customerId !== 'string' || !customerId) {
    throw failure();
  }
  const filter = { stripeCustomerId: customerId };
  const [users, subscriptions, payments] = await Promise.all(
    ['users', 'subscriptions', 'payments'].map(collection => db.find(collection, filter, STRICT))
  );
  if (
    !Array.isArray(users) ||
    users.length > 1 ||
    users.some(row => row?.id !== owner.id) ||
    ![subscriptions, payments].every(
      rows => Array.isArray(rows) && rows.every(row => row?.userId === owner.id)
    )
  ) {
    throw failure();
  }
}

module.exports = { readBillingOwner, assertCustomerBindings };
