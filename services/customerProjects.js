'use strict';

const { withLock } = require('../utils/asyncMutex');

// The deprecated /api/plan shortlist stored one supplierId-only record per
// saved trade in the same collection. These are not named customer projects.
function isLegacyShortlistRow(plan) {
  return Boolean(plan?.supplierId && !plan.name && !plan.eventName && !plan.eventType);
}

async function ownedProjects(db, userId) {
  const plans = await db.find('plans', { userId }, { throwOnError: true });
  return plans.filter(plan => !isLegacyShortlistRow(plan));
}

async function ownedProject(db, userId, id) {
  const plan = await db.findOne('plans', { id, userId }, { throwOnError: true });
  return isLegacyShortlistRow(plan) ? null : plan;
}

/** Serialise admission to the customer project collection, including guest claims. */
async function withProjectCreationLock(db, work) {
  const backend = await db.initializeDatabase();
  return withLock('customerProjectCreation', async () => {
    // JSON development mode runs only in one process; its in-process mutex is
    // sufficient. Hosted/non-production PostgreSQL cannot silently fall back.
    if (backend === 'local') {
      return work();
    }
    if (backend !== 'mongodb') {
      throw Error('Project database unavailable');
    }
    return db.withTransaction(async () => {
      // The compatibility adapter implements insertIfAbsent with SELECT FOR
      // UPDATE on the collection row. Keep that lock through the subsequent
      // count and insert, across processes. One sentinel contains no user data.
      const lock = await db.insertIfAbsent(
        'plan_creation_serialisation',
        { _id: 'admission' },
        { _id: 'admission' }
      );
      if (lock?.document?._id !== 'admission') {
        throw Error('Project creation lock unavailable');
      }
      return work();
    });
  });
}

module.exports = { ownedProjects, ownedProject, withProjectCreationLock };
