'use strict';

const { isActiveMarketplaceCategory } = require('../utils/marketplaceCategories');

const LISTINGS = 'marketplace_listings';
const IMAGES = 'marketplace_images';
const AUDIT = 'audit_logs';
const storedValue = value => (value === undefined ? { $exists: false } : value);

function marketplaceError(status, message) {
  return Object.assign(new Error(message), { status, marketplaceError: true });
}

// Only our typed, operator-safe decisions may expose their specific message.
function marketplaceLifecycleFailure(error, fallbackMessage) {
  if (error.marketplaceError && [400, 403, 404, 409, 503].includes(error.status)) {
    return { status: error.status, error: error.message };
  }
  if (error.code === 'TRANSACTION_REQUIRED') {
    return { status: 503, error: 'Transactional storage is temporarily unavailable.' };
  }
  return { status: 500, error: fallbackMessage };
}

// Match the reviewed state even for legacy listings without an updatedAt.
// Status, approval and category guard state transitions independently of version.
function listingMutationFilter(listing) {
  return {
    id: listing.id,
    userId: storedValue(listing.userId),
    status: storedValue(listing.status),
    approved: storedValue(listing.approved),
    category: storedValue(listing.category),
    updatedAt: storedValue(listing.updatedAt),
  };
}

function nextListingRevision(listing) {
  const previous = Date.parse(listing.updatedAt);
  return new Date(Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)).toISOString();
}

async function deleteMarketplaceListing(db, { id, actor, recordAudit }) {
  // Both the record and all its stored image variants reside in the same
  // database. Commit them together; neither can be lost by a partial failure.
  const locks = [LISTINGS, IMAGES, ...(recordAudit ? [AUDIT] : [])];
  return db.withTransaction(
    async () => {
      const listing = await db.findOne(LISTINGS, { id }, { throwOnError: true });
      if (!listing) {
        throw marketplaceError(404, 'Listing not found');
      }
      if (actor.role !== 'admin' && listing.userId !== actor.id) {
        throw marketplaceError(403, 'Not authorized');
      }
      if (!(await db.deleteOne(LISTINGS, listingMutationFilter(listing), { throwOnError: true }))) {
        throw marketplaceError(409, 'Listing changed. Refresh before deleting.');
      }
      const deletedImageCount = await db.deleteMany(
        IMAGES,
        { listingId: id },
        { throwOnError: true }
      );
      if (!Number.isInteger(deletedImageCount) || deletedImageCount < 0) {
        throw marketplaceError(503, 'Image removal could not be confirmed. Nothing was deleted.');
      }
      if (recordAudit && !(await recordAudit(listing, deletedImageCount))) {
        throw marketplaceError(503, 'Deletion could not be recorded. Nothing was deleted.');
      }
      return { deletedImageCount };
    },
    { requireRollback: true, lockCollections: locks }
  );
}

// Image CPU processing happens before this short transaction. The variants and
// optimized URL are stored together with the still-existing, authorized listing.
async function persistMarketplacePhoto(db, { id, actor, saveVariants }) {
  return db.withTransaction(
    async () => {
      const listing = await db.findOne(LISTINGS, { id }, { throwOnError: true });
      if (!listing) {
        throw marketplaceError(404, 'Listing no longer exists.');
      }
      if (
        actor.role !== 'admin' &&
        ![listing.userId, listing.ownerUserId, listing.createdBy].includes(actor.id)
      ) {
        throw marketplaceError(403, 'Listing ownership changed.');
      }
      const existing = Array.isArray(listing.images)
        ? listing.images
            .map(image => (typeof image === 'string' ? image : image?.url))
            .filter(url => typeof url === 'string' && url)
        : [];
      if (existing.length >= 5) {
        throw marketplaceError(409, 'Listing already has five images.');
      }
      const variants = await saveVariants(existing.length);
      if (typeof variants?.optimized !== 'string' || !variants.optimized) {
        throw marketplaceError(503, 'Image storage was not confirmed.');
      }
      const changed = await db.updateOne(
        LISTINGS,
        listingMutationFilter(listing),
        {
          $set: {
            images: [...existing, variants.optimized],
            updatedAt: nextListingRevision(listing),
          },
        },
        { throwOnError: true }
      );
      if (!changed) {
        throw marketplaceError(409, 'Listing changed during upload. Refresh and retry.');
      }
      return variants;
    },
    { requireRollback: true, lockCollections: [LISTINGS, IMAGES] }
  );
}

function expectedDecisionMatches(listing, expectedStatus, expectedUpdatedAt) {
  const actualUpdatedAt =
    listing.updatedAt instanceof Date
      ? listing.updatedAt.toISOString()
      : (listing.updatedAt ?? null);
  return (
    typeof expectedStatus === 'string' &&
    (typeof expectedUpdatedAt === 'string' || expectedUpdatedAt === null) &&
    expectedStatus === listing.status &&
    expectedUpdatedAt === actualUpdatedAt
  );
}

async function moderateMarketplaceListing(
  db,
  { id, action, expectedStatus, expectedUpdatedAt, recordAudit }
) {
  return db.withTransaction(
    async () => {
      const listing = await db.findOne(LISTINGS, { id }, { throwOnError: true });
      if (!listing) {
        throw marketplaceError(404, 'Listing not found');
      }
      if (action !== 'reject' && !isActiveMarketplaceCategory(listing.category)) {
        throw marketplaceError(400, 'Choose a trade category before publishing this listing.');
      }
      // An already approved active record is a no-op, not a new approval.
      if (action === 'approve' && listing.status === 'active' && listing.approved === true) {
        return { listing, unchanged: true };
      }
      if (!expectedDecisionMatches(listing, expectedStatus, expectedUpdatedAt)) {
        throw marketplaceError(409, 'Listing changed. Refresh and review before deciding.');
      }
      if (action !== 'restore' && listing.status !== 'pending') {
        throw marketplaceError(409, 'Only listings awaiting review can be approved or rejected.');
      }
      if (
        action === 'restore' &&
        !(
          ['sold', 'removed'].includes(listing.status) ||
          (listing.status === 'active' && listing.approved !== true)
        )
      ) {
        throw marketplaceError(409, 'Only an unpublished listing can be restored or relisted.');
      }
      const fields = {
        approved: action !== 'reject',
        status: action === 'reject' ? 'removed' : 'active',
        updatedAt: nextListingRevision(listing),
      };
      if (
        !(await db.updateOne(
          LISTINGS,
          listingMutationFilter(listing),
          { $set: fields },
          { throwOnError: true }
        ))
      ) {
        throw marketplaceError(409, 'Listing changed. Refresh and review before deciding.');
      }
      if (!(await recordAudit(listing, fields))) {
        throw marketplaceError(503, 'Decision could not be recorded. No change was made.');
      }
      return { listing: { ...listing, ...fields }, unchanged: false };
    },
    { requireRollback: true, lockCollections: [LISTINGS, AUDIT] }
  );
}

module.exports = {
  deleteMarketplaceListing,
  persistMarketplacePhoto,
  moderateMarketplaceListing,
  marketplaceLifecycleFailure,
  listingMutationFilter,
  nextListingRevision,
};
