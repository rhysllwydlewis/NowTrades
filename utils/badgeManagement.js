/**
 * Badge Management and Automated Issuance
 * Handles automated badge awarding based on supplier performance metrics
 */

'use strict';

const dbUnified = require('../db-unified');
const logger = require('./logger');
const { loadConversationEnquiries } = require('../services/supplierEngagementMetrics');
const { isApprovedReview, reviewRating } = require('./reviewShape');
const STRICT = Object.freeze({ throwOnError: true });
const DAY = 86400000;

/**
 * Badge type definitions with auto-award criteria.
 *
 * Trust credentials (PLI / DBS / licence) are deliberately non-automatic.
 * They can only be confirmed through the dedicated audited admin trust endpoint.
 * Suppliers and generic badge mutation paths must never be able to self-assert
 * these trust claims.
 */
const BADGE_DEFINITIONS = {
  FAST_RESPONDER: {
    id: 'fast-responder',
    name: 'Fast Responder',
    slug: 'fast-responder',
    type: 'custom',
    description:
      'Replies within 24 hours on average across 5+ recent enquiries, with none overdue.',
    icon: '⚡',
    color: '#F59E0B',
    autoAssign: true,
    autoAssignCriteria: {
      avgResponseTime: { lt: 24 }, // Less than 24 hours
      minMessages: 5, // Must have at least 5 messages
    },
    displayOrder: 5,
  },
  TOP_RATED: {
    id: 'top-rated',
    name: 'Top Rated',
    slug: 'top-rated',
    type: 'custom',
    description: '4.5 stars or higher across 3+ published reviews.',
    icon: '🌟',
    color: '#EAB308',
    autoAssign: true,
    autoAssignCriteria: {
      avgRating: { gte: 4.5 }, // Greater than or equal to 4.5
      minReviews: 3, // Must have at least 3 reviews
    },
    displayOrder: 4,
  },
  ESTABLISHED: {
    id: 'established',
    name: 'Established',
    slug: 'established',
    type: 'custom',
    description: '10+ completed jobs recorded by NowTrades.',
    icon: '🧰',
    color: '#805000',
    autoAssign: true,
    autoAssignCriteria: { completedEvents: { gte: 10 } },
    displayOrder: 3,
  },
  EXPERIENCED: {
    id: 'experienced',
    name: 'Experienced',
    slug: 'experienced',
    type: 'custom',
    description: '25+ completed jobs recorded by NowTrades.',
    icon: '🛠️',
    color: '#835100',
    autoAssign: true,
    autoAssignCriteria: { completedEvents: { gte: 25 } },
    displayOrder: 3,
  },
  EXPERT: {
    id: 'expert',
    name: 'Expert',
    slug: 'expert',
    type: 'custom',
    description: '51+ completed jobs recorded by NowTrades.',
    icon: '🛠️',
    color: '#8B5CF6',
    autoAssign: true,
    autoAssignCriteria: {
      completedEvents: { gt: 50 }, // Greater than 50 events
    },
    displayOrder: 3,
  },
  VERIFIED: {
    id: 'verified',
    name: 'Verified',
    slug: 'verified',
    type: 'verified',
    description: 'Verified supplier with confirmed business details',
    icon: '✓',
    color: '#10B981',
    autoAssign: false,
    displayOrder: 2,
  },
  PUBLIC_LIABILITY_VERIFIED: {
    id: 'public-liability-verified',
    name: 'Public Liability Insurance Verified',
    slug: 'public-liability-verified',
    type: 'verified',
    description: 'Public liability insurance evidence reviewed',
    icon: '🛡️',
    color: '#0B8073',
    autoAssign: false,
    displayOrder: 2,
  },
  DBS_CHECKED: {
    id: 'dbs-checked',
    name: 'DBS Check Confirmed',
    slug: 'dbs-checked',
    type: 'verified',
    description: 'DBS evidence confirmed',
    icon: '✓',
    color: '#0B8073',
    autoAssign: false,
    displayOrder: 2,
  },
  LICENCE_VERIFIED: {
    id: 'licence-verified',
    name: 'Licence Verified',
    slug: 'licence-verified',
    type: 'verified',
    description: 'Relevant licence evidence reviewed',
    icon: '✓',
    color: '#0B8073',
    autoAssign: false,
    displayOrder: 2,
  },
  FEATURED: {
    id: 'featured',
    name: 'Featured',
    slug: 'featured',
    type: 'featured',
    description: 'Featured supplier on the platform',
    icon: '⭐',
    color: '#F59E0B',
    autoAssign: false,
    displayOrder: 1,
  },
  FOUNDING: {
    id: 'founding',
    name: 'Founding Supplier',
    slug: 'founding',
    type: 'founding',
    description: 'Early supporter and founding supplier',
    icon: '⭐',
    color: '#f59e0b',
    autoAssign: false,
    displayOrder: 0,
  },
};

const TRUST_BADGE_IDS = new Set([
  BADGE_DEFINITIONS.PUBLIC_LIABILITY_VERIFIED.id,
  BADGE_DEFINITIONS.DBS_CHECKED.id,
  BADGE_DEFINITIONS.LICENCE_VERIFIED.id,
]);

// skipcq: JS-0067 -- CommonJS module scope prevents these declarations becoming browser globals.
async function isDocumentaryBadge(badgeId, db = dbUnified) {
  if (TRUST_BADGE_IDS.has(badgeId)) {
    return true;
  }
  if (!/^bdg_/.test(badgeId)) {
    return false;
  }
  const row = await db.findOne('badges', { id: badgeId }, STRICT);
  return Boolean(row && TRUST_BADGE_IDS.has(legacySeed(row)?.id));
}

async function assertGenericBadgeMutationAllowed(badgeId) {
  if (await isDocumentaryBadge(badgeId)) {
    const error = new Error(
      'Trust credential badges must be changed through the dedicated audited trust verification endpoint'
    );
    error.code = 'TRUST_BADGE_DEDICATED_ENDPOINT_REQUIRED';
    throw error;
  }
}

/**
 * Initialize default badges in the database if they don't exist
 * @returns {Promise<void>}
 */
// skipcq: JS-0067 -- CommonJS module scope prevents these declarations becoming browser globals.
async function initializeDefaultBadges() {
  const existing = await dbUnified.read('badges', STRICT);
  const existingIds = new Set(existing.map(badge => badge.id));
  for (const definition of Object.values(BADGE_DEFINITIONS)) {
    if (existingIds.has(definition.id)) {
      continue;
    }
    const now = new Date().toISOString();
    // Upsert on the canonical id; don't overwrite an administrator's edits.
    const written = await dbUnified.upsertOne(
      'badges',
      { id: definition.id },
      {},
      {
        ...definition,
        createdAt: now,
        updatedAt: now,
        active: true,
      }
    );
    if (!written) {
      throw new Error('Could not initialize a default badge');
    }
  }
}

// The public page shows at most ONE recorded-experience rank. The two other
// earned signals (responsiveness and reviews) measure independent things.
const EXPERIENCE_RANKS = ['established', 'experienced', 'expert'];
const DEFAULTS = new Map(Object.values(BADGE_DEFINITIONS).map(def => [def.id, def]));
const COMPARATORS = {
  gt: (a, b) => a > b,
  gte: (a, b) => a >= b,
  lt: (a, b) => a < b,
  lte: (a, b) => a <= b,
  eq: (a, b) => a === b,
};

function meetsCriteria(supplier, criteria, stats = {}) {
  if (!criteria || typeof criteria !== 'object' || Array.isArray(criteria)) {
    return false;
  }
  const entries = Object.entries(criteria);
  return (
    entries.length > 0 &&
    entries.every(([field, condition]) => {
      if (field.startsWith('min')) {
        const value = stats[field.slice(3).toLowerCase()];
        return Number.isFinite(value) && Number.isFinite(condition) && value >= condition;
      }
      // Observed activity is authoritative, even when null (no evidence).
      // Imported aggregates on a profile must never replace a real sample.
      const value = Object.hasOwn(stats, field) ? stats[field] : supplier[field];
      if (
        value === null ||
        value === undefined ||
        (typeof value === 'number' && !Number.isFinite(value))
      ) {
        return false;
      }
      if (condition === null || typeof condition !== 'object') {
        return value === condition;
      }
      const comparisons = Object.entries(condition);
      return (
        comparisons.length > 0 &&
        comparisons.every(
          ([op, threshold]) =>
            Object.hasOwn(COMPARATORS, op) &&
            (op === 'eq' || (Number.isFinite(value) && Number.isFinite(threshold))) &&
            COMPARATORS[op](value, threshold)
        )
      );
    })
  );
}

// The original seed assigned random ids to built-ins before initialization
// inserted them again under canonical ids. Only recognise the exact old seed
// shape; a custom badge sharing a similar name is not a built-in.
const OLD_DESCRIPTIONS = {
  'fast-responder': 'Responds to enquiries within 24 hours',
  'top-rated': 'Maintains an average rating of 4.5 stars or higher',
  expert: 'Awarded for experience recorded on the platform',
};
function sameLegacyCriteria(actual, expected) {
  if (actual === expected) {return true;}
  if (
    !actual ||
    !expected ||
    typeof actual !== 'object' ||
    typeof expected !== 'object' ||
    Array.isArray(actual) ||
    Array.isArray(expected)
  )
    {return false;}
  const keys = Object.keys(expected);
  return (
    keys.length === Object.keys(actual).length &&
    keys.every(key => Object.hasOwn(actual, key) && sameLegacyCriteria(actual[key], expected[key]))
  );
}
function legacySeed(row) {
  const seed = DEFAULTS.get(row.slug);
  // Original seeder used uid('bdg'): 16 random hex characters + a base-36 timestamp.
  // Established and Experienced were introduced after that seeder was retired.
  if (
    !/^bdg_[0-9a-f]{16}[0-9a-z]{7,10}$/.test(row.id) ||
    !seed ||
    seed.id === 'established' ||
    seed.id === 'experienced'
  )
    {return null;}
  const description = OLD_DESCRIPTIONS[seed.id] || seed.description;
  const icon = seed.id === 'expert' ? '🎓' : seed.icon;
  return row.name === seed.name &&
    row.type === seed.type &&
    row.displayOrder === seed.displayOrder &&
    row.autoAssign === seed.autoAssign &&
    row.description === description &&
    row.icon === icon &&
    row.color === seed.color &&
    sameLegacyCriteria(row.autoAssignCriteria, seed.autoAssignCriteria)
    ? seed
    : null;
}
function catalogue(rows) {
  const definitions = new Map([...DEFAULTS].map(([id, def]) => [id, { ...def, active: true }]));
  const aliases = new Map();
  for (const row of rows) {
    const seed = legacySeed(row);
    if (seed) {
      aliases.set(row.id, seed.id);
      continue;
    }
    const standard = DEFAULTS.get(row.id);
    // Built-in criteria describe the public promise. Preserve administrative
    // activation and custom definitions; a documentary mark is never automatic.
    if (!standard) {
      definitions.set(row.id, row);
      continue;
    }
    const resolved = { ...standard, ...row, active: row.active !== false };
    if (!standard.autoAssign) {
      resolved.autoAssign = false;
    }
    if (row.description === OLD_DESCRIPTIONS[row.id]) {
      resolved.description = standard.description;
    }
    definitions.set(row.id, resolved);
  }
  return { definitions, aliases };
}

function emptyStats(completedEvents = 0) {
  return {
    messages: 0,
    reviews: 0,
    avgResponseTime: null,
    avgRating: null,
    overdue: 0,
    completedEvents,
  };
}

async function ratingSample(db, supplierId) {
  if (db.getDatabaseType?.() === 'local') {
    const records = await db.find('reviews', { supplierId }, STRICT);
    const stars = records.filter(isApprovedReview).map(reviewRating).filter(Number.isInteger);
    return { reviews: stars.length, total: stars.reduce((sum, star) => sum + star, 0) };
  }
  // Both review writers persist whole stars. Group into a single result in the
  // database; never fetch review texts, author ids, or the whole review list.
  const [row] = await db.aggregate(
    'reviews',
    [
      {
        $match: {
          supplierId,
          rating: { $in: [1, 2, 3, 4, 5, '1', '2', '3', '4', '5'] },
          $or: [{ 'moderation.state': 'approved' }, { moderation: null, approved: true }],
        },
      },
      { $group: { _id: null, reviews: { $sum: 1 }, total: { $sum: { $toDouble: '$rating' } } } },
    ],
    STRICT
  );
  return row || { reviews: 0, total: 0 };
}

async function statsFor(supplier, db = dbUnified, nowMs = Date.now(), allowPartial = false) {
  const evidence = [
    ratingSample(db, supplier.id),
    loadConversationEnquiries(supplier.ownerUserId, nowMs - 90 * DAY, { db, recognitionAt: nowMs }),
  ];
  // Persistence requires every source. On a public view an unrelated outage
  // must not hide a known job rank or turn an unknown reply time into zero.
  const [ratings, replies] = await Promise.all(
    allowPartial ? evidence.map(source => source.catch(() => null)) : evidence
  );
  const stats = emptyStats(
    Number.isSafeInteger(supplier.completedEvents) && supplier.completedEvents > 0
      ? supplier.completedEvents
      : 0
  );
  stats.reviews = ratings?.reviews ?? null;
  stats.avgRating = stats.reviews ? ratings.total / stats.reviews : null;
  stats.replySampleComplete = replies !== null && !replies.truncated;
  if (!stats.replySampleComplete) {
    stats.messages = null;
    stats.overdue = null;
    return stats;
  }
  let responseMs = 0;
  for (const { customerFirstMs, supplierFirstMs } of replies.enquiries) {
    if (supplierFirstMs !== null) {
      stats.messages += 1; // Actual first replies in distinct customer-started conversations.
      responseMs += supplierFirstMs - customerFirstMs;
    } else if (nowMs - customerFirstMs >= DAY) {
      stats.overdue += 1;
    }
  }
  stats.avgResponseTime = stats.messages ? responseMs / stats.messages / 3600000 : null;
  return stats;
}

async function calculateSupplierStats(supplierId) {
  const supplier = await dbUnified.findOne('suppliers', { id: supplierId }, STRICT);
  return supplier ? statsFor(supplier) : emptyStats();
}

function badgeView(supplier, { definitions, aliases }, stats, preserveUnknown = false) {
  const previous = Array.isArray(supplier.badges) ? supplier.badges : [];
  const selected = new Set();
  if (stats) {
    for (const def of definitions.values()) {
      if (
        def.autoAssign !== true ||
        def.active === false ||
        (def.id === 'fast-responder' && (stats.overdue > 0 || !stats.replySampleComplete))
      ) {
        continue;
      }
      const standard = DEFAULTS.get(def.id);
      // Admins may tighten or pause a built-in, but its public evidence floor
      // must not silently become weaker than its published name and criteria.
      if (
        (!standard?.autoAssign || meetsCriteria(supplier, standard.autoAssignCriteria, stats)) &&
        meetsCriteria(supplier, def.autoAssignCriteria, stats)
      ) {
        selected.add(def.id);
      }
    }
    const best = EXPERIENCE_RANKS.filter(id => selected.has(id)).pop();
    for (const id of EXPERIENCE_RANKS) {
      if (id !== best) {
        selected.delete(id);
      }
    }
  }
  const ids = new Set();
  for (const original of previous) {
    const id = aliases.get(original) || original;
    const rule = definitions.get(id);
    // A capped reply sample is unknown, not evidence of deterioration. On
    // persistence retain an existing award; hide it on public reads and never
    // grant a new one until a complete observation supports it again.
    if (
      preserveUnknown &&
      id === 'fast-responder' &&
      rule?.active !== false &&
      rule?.autoAssign === true &&
      stats?.replySampleComplete === false
    ) {
      ids.add(id);
      continue;
    }
    if ((!DEFAULTS.get(id)?.autoAssign && !definitions.get(id)?.autoAssign) || selected.has(id)) {
      ids.add(id);
    }
  }
  for (const id of selected) {
    ids.add(id);
  }
  const badges = [...ids];
  const badgeDetails = badges
    .map(id => definitions.get(id))
    .filter(def => def && def.active !== false)
    .sort((a, b) => (a.displayOrder ?? 99) - (b.displayOrder ?? 99));
  return { badges, badgeDetails };
}

// Public DETAIL pages project the current observation without any write. No
// per-result evidence queries are added to directory/search/listing endpoints.
async function publicBadgeView(supplier, db = dbUnified) {
  let current = catalogue([]);
  try {
    current = catalogue(await db.read('badges', STRICT));
    return badgeView(supplier, current, await statsFor(supplier, db, Date.now(), true));
  } catch (error) {
    // A missing sample is not a downgrade: hide unconfirmed earned claims in
    // this response only. Keep manual recognition and do not erase persisted ids.
    logger.warn('Current supplier badge evidence unavailable', { message: error.message });
    return badgeView(supplier, current, null);
  }
}

async function evaluateSupplierBadges(supplierId, sharedCatalogue = null) {
  // Re-read after a concurrent manual award/rank reconciliation instead of
  // replacing another writer's badge changes with a stale array.
  for (let attempt = 0; attempt < 3; attempt++) {
    const supplier = await dbUnified.findOne('suppliers', { id: supplierId }, STRICT);
    if (!supplier) {
      throw new Error('Supplier not found');
    }
    const current = sharedCatalogue || catalogue(await dbUnified.read('badges', STRICT));
    const stats = await statsFor(supplier);
    const { badges } = badgeView(supplier, current, stats, true);
    const before = Array.isArray(supplier.badges) ? supplier.badges : [];
    if (before.length === badges.length && before.every((id, i) => id === badges[i])) {
      return { awarded: [], revoked: [] };
    }
    const snapshot = field =>
      supplier[field] === undefined ? { $exists: false } : { $eq: supplier[field] };
    const changed = await dbUnified.updateOne(
      'suppliers',
      {
        id: supplierId,
        badges: snapshot('badges'),
        completedEvents: snapshot('completedEvents'),
        ownerUserId: snapshot('ownerUserId'),
      },
      { $set: { badges } },
      STRICT
    );
    if (changed) {
      return {
        awarded: badges.filter(id => !before.includes(id)),
        revoked: before.filter(id => !badges.includes(id)),
      };
    }
  }
  throw new Error('Badge state changed during reconciliation; retry later.');
}

/**
 * Evaluate badges for all suppliers
 * @returns {Promise<Object>} - Summary of results
 */
// skipcq: JS-0067 -- CommonJS module scope prevents these declarations becoming browser globals.
async function evaluateAllSupplierBadges() {
  try {
    // Freeze the upper bound for this pass and page by the unique supplier id.
    // Process one account at a time, holding at most 100 ids, not every profile.
    const pageSize = 100;
    const limits = await dbUnified.aggregate(
      'suppliers',
      [
        { $match: { id: { $gt: '' } } },
        { $sort: { id: -1 } },
        { $limit: 1 },
        { $project: { _id: 0, id: 1 } },
      ],
      STRICT
    );
    const last = limits[0]?.id;
    const shared = catalogue(await dbUnified.read('badges', STRICT));
    const results = { total: 0, evaluated: 0, awarded: 0, revoked: 0, errors: 0 };
    let after = '';
    while (last && after < last) {
      const page = await dbUnified.aggregate(
        'suppliers',
        [
          { $match: { id: { $gt: after, $lte: last } } },
          { $sort: { id: 1 } },
          { $limit: pageSize },
          { $project: { _id: 0, id: 1 } },
        ],
        STRICT
      );
      if (!page.length) {break;}
      const next = page[page.length - 1].id;
      if (typeof next !== 'string' || next <= after)
        {throw new Error('Invalid supplier badge batch cursor');}
      after = next;
      results.total += page.length;
      for (const supplier of page) {
        try {
          const { awarded, revoked } = await evaluateSupplierBadges(supplier.id, shared);
          results.evaluated++;
          results.awarded += awarded.length;
          results.revoked += revoked.length;
        } catch (error) {
          logger.error(`Error evaluating badges for supplier ${supplier.id}:`, error);
          results.errors++;
        }
      }
      if (page.length < pageSize) {break;}
    }

    logger.info(
      `Badge evaluation complete: ${results.evaluated}/${results.total} evaluated, ` +
        `${results.awarded} awarded, ${results.revoked} revoked, ${results.errors} errors`
    );

    return results;
  } catch (error) {
    logger.error('Error evaluating all supplier badges:', error);
    throw error;
  }
}

/**
 * Manually award a badge to a supplier
 * @param {string} supplierId - Supplier ID
 * @param {string} badgeId - Badge ID
 * @param {string} awardedBy - User ID who awarded the badge
 * @returns {Promise<Object>}
 */
// skipcq: JS-0067 -- CommonJS module scope prevents these declarations becoming browser globals.
async function awardBadge(supplierId, badgeId, awardedBy) {
  try {
    await assertGenericBadgeMutationAllowed(badgeId);

    const [supplier, badge] = await Promise.all([
      dbUnified.findOne('suppliers', { id: supplierId }, STRICT),
      dbUnified.findOne('badges', { id: badgeId }, STRICT),
    ]);
    if (!supplier) {
      throw new Error('Supplier not found');
    }
    if (!badge) {
      throw new Error('Badge not found');
    }
    if (!supplier.badges?.includes(badgeId)) {
      const changed = await dbUnified.updateOne(
        'suppliers',
        { id: supplierId },
        { $addToSet: { badges: badgeId } },
        STRICT
      );
      if (changed) {
        logger.info('Manually awarded supplier badge', { awardedBy, badgeId, supplierId });
        return { success: true, badge };
      }
    }
    return { success: false, reason: 'Badge already awarded' };
  } catch (error) {
    logger.error('Error manually awarding badge:', error);
    throw error;
  }
}

/**
 * Manually revoke a badge from a supplier
 * @param {string} supplierId - Supplier ID
 * @param {string} badgeId - Badge ID
 * @param {string} revokedBy - User ID who revoked the badge
 * @returns {Promise<Object>}
 */
// skipcq: JS-0067 -- CommonJS module scope prevents these declarations becoming browser globals.
async function revokeBadge(supplierId, badgeId, revokedBy) {
  try {
    await assertGenericBadgeMutationAllowed(badgeId);

    const [supplier, badge] = await Promise.all([
      dbUnified.findOne('suppliers', { id: supplierId }, STRICT),
      dbUnified.findOne('badges', { id: badgeId }, STRICT),
    ]);
    if (!supplier) {
      throw new Error('Supplier not found');
    }
    if (!badge) {
      throw new Error('Badge not found');
    }
    if (supplier.badges?.includes(badgeId)) {
      const changed = await dbUnified.updateOne(
        'suppliers',
        { id: supplierId },
        { $pull: { badges: badgeId } },
        STRICT
      );
      if (changed) {
        logger.info('Manually revoked supplier badge', { revokedBy, badgeId, supplierId });
        return { success: true, badge };
      }
    }
    return { success: false, reason: 'Badge not currently awarded' };
  } catch (error) {
    logger.error('Error manually revoking badge:', error);
    throw error;
  }
}

module.exports = {
  BADGE_DEFINITIONS,
  TRUST_BADGE_IDS,
  isDocumentaryBadge,
  initializeDefaultBadges,
  meetsCriteria,
  calculateSupplierStats,
  publicBadgeView,
  evaluateSupplierBadges,
  evaluateAllSupplierBadges,
  awardBadge,
  revokeBadge,
};
