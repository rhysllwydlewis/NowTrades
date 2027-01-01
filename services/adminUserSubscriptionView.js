'use strict';

const dbUnified = require('../db-unified');
const {
  selectCurrentSubscription,
  isLiveEntitlement,
  fallbackTierFromUser,
  entitlementEnd,
} = require('./subscriptionService');
const { hasExplicitActiveGrant } = require('../utils/helpers');
const { PLAN_FEATURES } = require('../models/Subscription');

const STRICT = { throwOnError: true, requireCurrent: true };
const paidTiers = new Set(['pro', 'pro_plus', 'enterprise']);

function validDate(value) {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function manualGrant(record, now) {
  if (!record || (record.tier === 'free' && record.status !== 'cancelled')) {
    return null;
  }
  const tier = record.tier;
  const expiresAt = validDate(record.endDate);
  let state = 'inactive';
  if (tier === 'free' && record.status === 'cancelled') {
    state = 'removed';
  } else if (paidTiers.has(tier) && record.status === 'active') {
    state =
      !Object.hasOwn(record, 'endDate') || (record.endDate !== null && !expiresAt)
        ? 'unknown'
        : expiresAt && Date.parse(expiresAt) <= now
          ? 'expired'
          : 'active';
  }
  return { tier, state, expiresAt, recordedAt: validDate(record.grantedAt) };
}

function canonicalPlan(subscription) {
  if (typeof subscription.status !== 'string' || typeof subscription.plan !== 'string') {
    return null;
  }
  const live = isLiveEntitlement(subscription);
  const recordedTier = subscription.plan;
  const expiresAt = validDate(entitlementEnd(subscription));
  const supported = Object.hasOwn(PLAN_FEATURES, recordedTier);
  const source =
    subscription.status === 'trialing'
      ? 'trial'
      : subscription.stripeSubscriptionId
        ? 'billing'
        : 'local';
  const state = !supported
    ? 'unsupported'
    : live
      ? subscription.status === 'trialing'
        ? 'trialing'
        : 'active'
      : expiresAt && Date.parse(expiresAt) <= Date.now()
        ? 'expired'
        : 'inactive';
  return {
    tier: live && supported ? recordedTier : 'free',
    recordedTier,
    source,
    state,
    expiresAt,
  };
}

function fallbackPlan(user) {
  // The same fallback fields and expiry rule used by account feature access.
  const candidate = user.id ? fallbackTierFromUser(user) : 'free';
  const tier = Object.hasOwn(PLAN_FEATURES, candidate) ? candidate : 'free';
  const recordedTier = user.subscriptionTier;
  const expiresAt = validDate(user.proExpiresAt);
  if (recordedTier && recordedTier !== 'free' && expiresAt) {
    return {
      tier,
      recordedTier,
      source: 'legacy',
      state: !Object.hasOwn(PLAN_FEATURES, recordedTier)
        ? 'unsupported'
        : tier === 'free'
          ? 'expired'
          : 'active',
      expiresAt,
    };
  }
  return { tier, recordedTier: tier, source: 'starter', state: 'active', expiresAt: null };
}

function projectSubscriptionView(
  user,
  candidates,
  supplier,
  now = Date.now(),
  supplierConfirmed = true
) {
  const manual = manualGrant(user.subscription, now);
  const subscription = Array.isArray(candidates)
    ? selectCurrentSubscription(candidates.filter(row => row.status !== 'canceled'))
    : null;
  const account = Array.isArray(candidates)
    ? subscription
      ? canonicalPlan(subscription)
      : fallbackPlan(user)
    : null;
  // A trade profile grant is separate from the account billing record, and
  // canonical subscription evidence takes precedence in the strict trade-plan resolver.
  const tradeGrant =
    supplierConfirmed && supplier?.subscription?.grantedBy
      ? {
          ...manualGrant(supplier.subscription, now),
          currentForTrade:
            account === null ? null : !subscription && hasExplicitActiveGrant(supplier, now),
        }
      : null;
  return {
    account,
    manual,
    tradeGrant,
    tradeGrantStatus: supplierConfirmed ? 'confirmed' : 'unavailable',
  };
}

async function confirmedRowsForUsers(ids) {
  if (!ids.length) {
    return [];
  }
  try {
    const rows = await dbUnified.find(
      'subscriptions',
      {
        userId: { $in: ids },
        status: { $ne: 'canceled' },
      },
      STRICT
    );
    return Array.isArray(rows) && rows.every(row => row && typeof row.userId === 'string')
      ? rows
      : null;
  } catch {
    return null;
  }
}

async function subscriptionViewsForUsers(entries) {
  const ids = entries.map(entry => entry.id).filter(Boolean);
  const rows = await confirmedRowsForUsers(ids);
  const byUser = new Map();
  for (const row of rows || []) {
    const owner = String(row.userId || '');
    if (!byUser.has(owner)) {
      byUser.set(owner, []);
    }
    byUser.get(owner).push(row);
  }
  return new Map(
    entries.map(({ id, user, supplier, supplierConfirmed = true }) => [
      id,
      projectSubscriptionView(
        user,
        rows === null ? null : byUser.get(id) || [],
        supplier,
        Date.now(),
        supplierConfirmed
      ),
    ])
  );
}

module.exports = { projectSubscriptionView, subscriptionViewsForUsers };
