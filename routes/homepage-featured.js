'use strict';

const express = require('express');
const { apiLimiter } = require('../middleware/rateLimits');
const { hasFeature, PLAN_FEATURES } = require('../models/Subscription');
const { isLiveEntitlement } = require('../services/subscriptionService');
const { supplierPlanTier } = require('../utils/helpers');
const { getAccountRestriction } = require('../utils/accountRestriction');
const { addPublicProfilePath } = require('../utils/publicSupplierProfilePath');
const { resolveSupplierProfilePhoto } = require('../utils/supplierProfilePhoto');
const { safePublicSupplier, safePublicPackage } = require('../utils/supplierPublicProfile');
const { canonicalCategoryValue } = require('../public/assets/js/utils/category-link');
const { canAppearInDirectory } = require('../services/seoEligibility.service');
const {
  isPublishedUnclaimedSupplierBotProfile,
} = require('../services/supplierBotPilotVisibility.util');

const MAX_PLACEMENTS = 3;
const ROTATION_PERIOD_MS = 60 * 60 * 1000;
const ENTITLEMENT_BATCH_SIZE = 8;
const PUBLIC_RECORD = { approved: true, isTest: { $ne: true } };

function validId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

function eligibleSupplier(supplier, owner, validOwnerIds, now) {
  return (
    supplier.approved === true &&
    !supplier.isTest &&
    validId(supplier.id) &&
    validId(supplier.ownerUserId) &&
    canonicalCategoryValue(supplier.category) &&
    !isPublishedUnclaimedSupplierBotProfile(supplier) &&
    owner?.role === 'supplier' &&
    !owner.isTest &&
    !owner.deleted &&
    !owner.isDeleted &&
    !owner.deletedAt &&
    !getAccountRestriction(owner, now) &&
    canAppearInDirectory(supplier, { validOwnerIds }).eligible
  );
}

function chooseService(packages, supplier, validOwnerIds) {
  // A business receives one placement, regardless of the number of services
  // it creates. A stable order prevents service edits from gaming rotation.
  return packages.find(
    pkg =>
      pkg.supplierId === supplier.id &&
      pkg.approved === true &&
      !pkg.isTest &&
      validId(pkg.id) &&
      canAppearInDirectory(pkg, { type: 'package', supplier, validOwnerIds }).eligible
  );
}

function publicPlacement(supplier, owner, pkg) {
  const profile = safePublicSupplier(supplier, {
    profilePhotoUrl: resolveSupplierProfilePhoto(supplier, owner),
  });
  const service = safePublicPackage(pkg);
  return addPublicProfilePath({
    id: profile.id,
    name: profile.name,
    category: canonicalCategoryValue(supplier.category),
    location: profile.location,
    description_short: profile.description_short,
    averageRating: profile.averageRating,
    reviewCount: profile.reviewCount,
    profilePhotoUrl: profile.profilePhotoUrl,
    approved: true,
    canRequestQuote: true,
    promotedService: { id: service.id, title: service.title },
  });
}

function byId(first, second) {
  return String(first.id).localeCompare(String(second.id), 'en');
}

async function loadCandidates(dbUnified, now) {
  // Authoritative subscriptions plus current-grant candidate flags avoid
  // scanning the entire free catalogue for every public homepage request.
  // These are only search hints: every candidate is re-resolved strictly below.
  const placementPlans = Object.keys(PLAN_FEATURES).filter(plan =>
    hasFeature(plan, 'homepageCarousel')
  );
  const possibleSubscriptions = await dbUnified.find(
    'subscriptions',
    {
      plan: { $in: placementPlans },
      status: { $in: ['active', 'trialing'] },
    },
    { throwOnError: true }
  );
  const subscriptionOwnerIds = [
    ...new Set(
      possibleSubscriptions
        .filter(isLiveEntitlement)
        .map(subscription => subscription.userId)
        .filter(validId)
    ),
  ];
  const suppliers = await dbUnified.find(
    'suppliers',
    {
      ...PUBLIC_RECORD,
      $or: [{ ownerUserId: { $in: subscriptionOwnerIds } }, { isPro: true }],
    },
    { throwOnError: true }
  );
  const supplierIds = suppliers.map(supplier => supplier.id).filter(validId);
  if (!supplierIds.length) {
    return [];
  }
  const packages = await dbUnified.find(
    'packages',
    {
      ...PUBLIC_RECORD,
      paused: { $ne: true },
      supplierId: { $in: supplierIds },
    },
    { throwOnError: true }
  );
  const packageSupplierIds = new Set(packages.map(pkg => pkg.supplierId));
  const suppliersWithServices = suppliers.filter(supplier => packageSupplierIds.has(supplier.id));
  const ownerIds = [
    ...new Set(suppliersWithServices.map(supplier => supplier.ownerUserId).filter(validId)),
  ];
  if (!ownerIds.length) {
    return [];
  }
  const owners = await dbUnified.find('users', { id: { $in: ownerIds } }, { throwOnError: true });
  const ownerById = new Map(owners.map(owner => [owner.id, owner]));
  const validOwnerIds = new Set(ownerById.keys());
  const packagesBySupplier = new Map();
  for (const pkg of packages.sort(byId)) {
    const items = packagesBySupplier.get(pkg.supplierId) || [];
    items.push(pkg);
    packagesBySupplier.set(pkg.supplierId, items);
  }
  const candidates = [];
  for (const supplier of suppliersWithServices.sort(byId)) {
    const owner = ownerById.get(supplier.ownerUserId);
    if (!eligibleSupplier(supplier, owner, validOwnerIds, now)) {
      continue;
    }
    const pkg = chooseService(packagesBySupplier.get(supplier.id) || [], supplier, validOwnerIds);
    if (pkg) {
      candidates.push({ supplier, owner, pkg });
    }
  }
  return candidates;
}

async function resolvePlacements(candidates, resolveTier) {
  const placements = [];
  const placedOwners = new Set();
  for (let start = 0; start < candidates.length; start += ENTITLEMENT_BATCH_SIZE) {
    const batch = candidates.slice(start, start + ENTITLEMENT_BATCH_SIZE);
    const tiers = await Promise.all(
      batch.map(({ supplier }) => resolveTier(supplier, { throwOnError: true }))
    );
    for (const [index, candidate] of batch.entries()) {
      const { supplier, owner, pkg } = candidate;
      if (!hasFeature(tiers[index], 'homepageCarousel') || placedOwners.has(owner.id)) {
        continue;
      }
      const placement = publicPlacement(supplier, owner, pkg);
      if (!placement.publicProfilePath || !placement.promotedService.title) {
        continue;
      }
      placements.push(placement);
      placedOwners.add(owner.id);
    }
  }
  return placements;
}

/** A small rotating, entitlement-checked commercial placement, not search ranking. */
async function homepagePlacements({ dbUnified, resolveTier = supplierPlanTier, now = Date.now() }) {
  const candidates = await loadCandidates(dbUnified, now);
  const eligible = await resolvePlacements(candidates, resolveTier);
  if (eligible.length <= MAX_PLACEMENTS) {
    return eligible;
  }
  const offset = Math.floor(now / ROTATION_PERIOD_MS) % eligible.length;
  return [...eligible.slice(offset), ...eligible.slice(0, offset)].slice(0, MAX_PLACEMENTS);
}

function createHomepageFeaturedRouter({ dbUnified, logger = require('../utils/logger') }) {
  const router = express.Router();
  router.get('/', apiLimiter, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      return res.json({ items: await homepagePlacements({ dbUnified }) });
    } catch (error) {
      logger.warn('[homepage-featured] Unable to verify placement eligibility.', error.message);
      // No stale entitlement, synthetic business or billing information is
      // returned on a failed check; the homepage still loads ordinary results.
      return res.status(503).json({ items: [] });
    }
  });
  return router;
}

module.exports = { createHomepageFeaturedRouter, homepagePlacements };
