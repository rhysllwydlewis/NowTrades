'use strict';

const db = require('../db-unified');

const normalize = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');

async function unsubscribeMarketingEmail(rawEmail) {
  const email = normalize(rawEmail);
  await db.withTransaction(async () => {
    const readOptions = { throwOnError: true, requireCurrent: true };
    const [users, subscribers] = await Promise.all([
      db.read('users', readOptions),
      db.read('newsletterSubscribers', readOptions),
    ]);
    if (!Array.isArray(users) || !Array.isArray(subscribers)) {
      throw new Error('Marketing consent data is unavailable.');
    }

    async function update(collection, row, updates) {
      const id = row.id ? { id: row.id } : row._id ? { _id: row._id } : { email: row.email };
      const saved = await db.updateOne(
        collection,
        { ...id, email: row.email },
        { $set: updates },
        { throwOnError: true }
      );
      if (!saved) {
        throw new Error('Could not confirm marketing unsubscribe.');
      }
    }

    const now = new Date().toISOString();
    // Newsletter first: even on the nontransactional local development store,
    // a confirmed newsletter opt-out suppresses the address in both audiences.
    for (const row of subscribers) {
      if (
        normalize(row.email) === email &&
        (row.status !== 'unsubscribed' ||
          (row.confirmToken !== null && row.confirmToken !== undefined) ||
          (row.confirmTokenExpiry !== null && row.confirmTokenExpiry !== undefined))
      ) {
        await update('newsletterSubscribers', row, {
          status: 'unsubscribed',
          confirmToken: null,
          confirmTokenExpiry: null,
          unsubscribedAt: now,
          updatedAt: now,
        });
      }
    }
    for (const row of users) {
      if (
        normalize(row.email) === email &&
        (row.notify_marketing !== false || row.marketingOptIn !== false)
      ) {
        await update('users', row, { notify_marketing: false, marketingOptIn: false });
      }
    }
  });
}

module.exports = { unsubscribeMarketingEmail };
