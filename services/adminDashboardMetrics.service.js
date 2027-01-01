'use strict';

const { lifecycleBlockReason, isConfirmedTestFixture } = require('./seoRecordLifecycle.util');
const { selectCurrentSubscription, isLiveEntitlement } = require('./subscriptionService');
const { hasExplicitActiveGrant } = require('../utils/helpers');
const { summariseReviews } = require('./supplierDashboardSummary');
const PAID_TIERS = new Set(['pro', 'pro_plus']);

// Operational service state, not the SEO indexability decision. Reuse lifecycle
// checks and exclude retired/archived records that older writers labelled by
// status rather than setting paused or deletedAt.
const NON_ACTIVE_SERVICE_STATES = new Set([
  'retired',
  'archived',
  'deleted',
  'paused',
  'draft',
  'pending',
  'pending_approval',
]);

function isActiveAdminService(pkg) {
  return Boolean(
    pkg &&
    !isConfirmedTestFixture(pkg) &&
    lifecycleBlockReason(pkg) === null &&
    !NON_ACTIVE_SERVICE_STATES.has(
      String(pkg.status || '')
        .trim()
        .toLowerCase()
    )
  );
}

function countSignups(users, days, now = Date.now()) {
  const cutoff = now - days * 86400000;
  return users.filter(user => {
    const timestamp = Date.parse(user.createdAt);
    return Number.isFinite(timestamp) && timestamp >= cutoff && timestamp <= now;
  }).length;
}

function buildGrowthSeries(users, plans, today = new Date()) {
  if (![users, plans].every(Array.isArray)) {
    throw new Error('Growth report source unavailable');
  }
  const dates = [];
  for (let index = 13; index >= 0; index--) {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() - index);
    dates.push(date.toISOString().slice(0, 10));
  }
  const counts = rows => {
    const byDate = new Map(dates.map(date => [date, 0]));
    for (const row of rows) {
      if (!row || typeof row !== 'object') {
        throw new Error('Growth report contains an invalid record');
      }
      const time = row.createdAt ? new Date(row.createdAt).getTime() : NaN;
      if (Number.isFinite(time)) {
        const key = new Date(time).toISOString().slice(0, 10);
        if (byDate.has(key)) {
          byDate.set(key, byDate.get(key) + 1);
        }
      }
    }
    return byDate;
  };
  const signups = counts(users);
  const createdPlans = counts(plans);
  return dates.map(date => ({ date, signups: signups.get(date), plans: createdPlans.get(date) }));
}

async function confirmedCount(db, collection, filter) {
  try {
    const count = await db.count(collection, filter, { throwOnError: true, requireCurrent: true });
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
  } catch {
    return null;
  }
}

async function messengerCounts(db) {
  // Same populations as the current admin conversation list and message view;
  // never add retired message/thread collections or read individual messages.
  const [threadsTotal, messagesTotal] = await Promise.all([
    confirmedCount(db, 'conversations_v4', { messageCount: { $gt: 0 } }),
    confirmedCount(db, 'chat_messages_v4', { isDeleted: false }),
  ]);
  return { threadsTotal, messagesTotal };
}

function confirmedSupplierAccess(supplier, candidates, now) {
  // This is the same owner and precedence as supplierPlanTier's strict path.
  if (!supplier?.ownerUserId) {
    return null;
  }
  const subscription = selectCurrentSubscription(candidates || []);
  if (subscription) {
    if (!isLiveEntitlement(subscription) || !PAID_TIERS.has(subscription.plan)) {
      return null;
    }
    const source =
      subscription.status === 'trialing'
        ? 'trial'
        : subscription.stripeSubscriptionId
          ? 'billing'
          : 'local';
    return { tier: subscription.plan, source };
  }
  if (!hasExplicitActiveGrant(supplier, now)) {
    return null;
  }
  const tier = String(supplier.subscription.tier).toLowerCase().replace(/[\s-]/g, '_');
  // Strict supplierPlanTier grants Pro by default for an explicit, active legacy grant.
  return { tier: tier === 'pro_plus' ? 'pro_plus' : 'pro', source: 'grant' };
}

function summariseSupplierAccess(suppliers, subscriptions, now = Date.now()) {
  const byOwner = new Map();
  for (const row of subscriptions) {
    if (!row?.userId || row.status === 'canceled') {
      continue;
    }
    if (!byOwner.has(row.userId)) {
      byOwner.set(row.userId, []);
    }
    byOwner.get(row.userId).push(row);
  }
  const breakdown = {
    pro: { billing: 0, trial: 0, grant: 0, local: 0 },
    pro_plus: { billing: 0, trial: 0, grant: 0, local: 0 },
  };
  for (const supplier of suppliers) {
    const access = confirmedSupplierAccess(supplier, byOwner.get(supplier?.ownerUserId), now);
    if (access) {
      breakdown[access.tier][access.source]++;
    }
  }
  const total = tier => Object.values(breakdown[tier]).reduce((sum, count) => sum + count, 0);
  return {
    proSuppliers: total('pro'),
    proPlusSuppliers: total('pro_plus'),
    supplierPlanBreakdown: breakdown,
  };
}

async function supplierAccessCounts(db, suppliers) {
  try {
    const subscriptions = await db.readAdminReportFields('platformSubscriptions');
    if (!Array.isArray(subscriptions)) {
      throw new Error('Subscription source unavailable');
    }
    return summariseSupplierAccess(suppliers, subscriptions);
  } catch {
    return { proSuppliers: null, proPlusSuppliers: null, supplierPlanBreakdown: null };
  }
}

// Same all-time published review population as the trade dashboard. A failed
// current read must never be presented as zero published reviews.
async function supplierReviewMetrics(db, supplierId) {
  try {
    const reviews = await db.find(
      'reviews',
      { supplierId },
      {
        throwOnError: true,
        requireCurrent: true,
      }
    );
    if (!Array.isArray(reviews)) {
      return null;
    }
    const { approvedCount, averageRating } = summariseReviews(reviews);
    return { approvedCount, averageRating };
  } catch {
    return null;
  }
}

module.exports = {
  supplierReviewMetrics,
  isActiveAdminService,
  countSignups,
  buildGrowthSeries,
  messengerCounts,
  summariseSupplierAccess,
  supplierAccessCounts,
};
