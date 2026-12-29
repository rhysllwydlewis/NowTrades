'use strict';

// Only these trade categories are publicly discoverable or selectable for new listings.
const ACTIVE_MARKETPLACE_CATEGORIES = Object.freeze([
  'tools',
  'materials',
  'plumbing',
  'electrical',
  'garden',
  'fixtures',
  'workwear',
]);
const active = new Set(ACTIVE_MARKETPLACE_CATEGORIES);

function isActiveMarketplaceCategory(category) {
  return active.has(category);
}

function isPublicMarketplaceListing(listing) {
  return Boolean(
    listing &&
    listing.id &&
    listing.approved === true &&
    listing.status === 'active' &&
    isActiveMarketplaceCategory(listing.category)
  );
}

module.exports = {
  ACTIVE_MARKETPLACE_CATEGORIES,
  isActiveMarketplaceCategory,
  isPublicMarketplaceListing,
};
