'use strict';

const { withLock } = require('../utils/asyncMutex');

// Only a supplierId-only row belongs to the deprecated shortlist. Rows with
// meaningful project data must never be deleted or excluded from the cap.
const NAME_FIELDS = ['name', 'eventName', 'eventType'];
const PROJECT_FIELDS = [
  'eventDate',
  'date',
  'location',
  'guests',
  'budget',
  'budgetItems',
  'notes',
  'timeline',
  'checklist',
  'packages',
  'isGuestPlan',
  'guestToken',
  'projectContacts',
  'projectChecklist',
  'detailsVersion',
];
const emptyLegacyName = value => value === undefined || value === null || value === '';

function isLegacyShortlistRow(plan) {
  return Boolean(
    plan &&
    typeof plan.supplierId === 'string' &&
    plan.supplierId &&
    NAME_FIELDS.every(field => emptyLegacyName(plan[field])) &&
    PROJECT_FIELDS.every(field => !Object.hasOwn(plan, field))
  );
}

function legacyShortlistFilter(userId, supplierId) {
  return {
    userId,
    supplierId,
    ...Object.fromEntries(NAME_FIELDS.map(field => [field, { $in: [null, '', undefined] }])),
    ...Object.fromEntries(PROJECT_FIELDS.map(field => [field, { $exists: false }])),
  };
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
  return withLock('customerProjectCreation', () => {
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

module.exports = {
  ownedProjects,
  ownedProject,
  withProjectCreationLock,
  isLegacyShortlistRow,
  legacyShortlistFilter,
};
