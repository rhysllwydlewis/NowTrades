/**
 * Marketplace Routes
 * Marketplace listing endpoints for buying/selling tools, materials and legacy listings
 */

'use strict';

const express = require('express');
const router = express.Router();
const photoUpload = require('../photo-upload');
const { geocodeLocation, calculateDistance } = require('../utils/geocoding');
const marketplaceListingLocation = require('../services/marketplaceListingLocation.service');
const {
  ACTIVE_MARKETPLACE_CATEGORIES,
  isActiveMarketplaceCategory,
  isPublicMarketplaceListing,
} = require('../utils/marketplaceCategories');

// These will be injected by server.js during route mounting
let dbUnified;
let authRequired;
let requireVerifiedUser;
let csrfProtection;
let writeLimiter;
let uid;
let logger;
let sentry;

/**
 * Initialize dependencies from server.js
 * @param {Object} deps - Dependencies object
 */
function initializeDependencies(deps) {
  if (!deps) {
    throw new Error('Marketplace routes: dependencies object is required');
  }

  // Validate required dependencies
  const required = [
    'dbUnified',
    'authRequired',
    'requireVerifiedUser',
    'csrfProtection',
    'writeLimiter',
    'uid',
    'logger',
    'sentry',
  ];

  const missing = required.filter(key => deps[key] === undefined);
  if (missing.length > 0) {
    throw new Error(`Marketplace routes: missing required dependencies: ${missing.join(', ')}`);
  }

  dbUnified = deps.dbUnified;
  authRequired = deps.authRequired;
  requireVerifiedUser = deps.requireVerifiedUser;
  csrfProtection = deps.csrfProtection;
  writeLimiter = deps.writeLimiter;
  uid = deps.uid;
  logger = deps.logger;
  sentry = deps.sentry;
}

/**
 * Deferred middleware wrappers
 * These are safe to reference in route definitions at require() time
 * because they defer the actual middleware call to request time,
 * when dependencies are guaranteed to be initialized.
 */
function applyAuthRequired(req, res, next) {
  if (!authRequired) {
    return res.status(503).json({ error: 'Auth service not initialized' });
  }
  return authRequired(req, res, next);
}

function applyRequireVerifiedUser(req, res, next) {
  if (!requireVerifiedUser) {
    return res.status(503).json({ error: 'Verification service not initialized' });
  }
  return requireVerifiedUser(req, res, next);
}

function applyCsrfProtection(req, res, next) {
  if (!csrfProtection) {
    return res.status(503).json({ error: 'CSRF service not initialized' });
  }
  return csrfProtection(req, res, next);
}

function applyWriteLimiter(req, res, next) {
  if (!writeLimiter) {
    return res.status(503).json({ error: 'Rate limiter not initialized' });
  }
  return writeLimiter(req, res, next);
}

function resolveListingSellerUserId(listing) {
  if (!listing || typeof listing !== 'object') {
    return null;
  }

  const candidate = listing.userId || listing.ownerUserId || listing.sellerUserId || null;
  if (candidate) {
    return String(candidate);
  }

  // Legacy fallback: some records used createdBy for user IDs.
  // Ignore obvious email values as they cannot be matched to ownerUserId.
  if (listing.createdBy && !String(listing.createdBy).includes('@')) {
    return String(listing.createdBy);
  }

  return null;
}

async function attachSellerSupplierIds(listings) {
  const suppliers = await dbUnified.read('suppliers');
  const supplierByOwner = new Map(
    suppliers.filter(s => s && s.ownerUserId && s.approved).map(s => [s.ownerUserId, s.id])
  );

  return listings.map(listing => {
    const sellerUserId = resolveListingSellerUserId(listing);
    return {
      ...listing,
      sellerUserId,
      sellerSupplierId: sellerUserId ? supplierByOwner.get(sellerUserId) || null : null,
    };
  });
}

// ---------- Geocoding ----------

// Server-side postcode geocoding (keeps API calls off the client)
router.get('/geocode-postcode', async (req, res) => {
  const { postcode } = req.query;

  if (!postcode || typeof postcode !== 'string' || !postcode.trim()) {
    return res.status(400).json({ error: 'postcode query parameter is required' });
  }

  try {
    const coords = await geocodeLocation(postcode.trim());
    if (!coords) {
      return res.status(404).json({ error: 'Postcode not found or could not be geocoded' });
    }
    return res.json({ latitude: coords.latitude, longitude: coords.longitude });
  } catch (error) {
    logger.error('Geocode postcode error:', error);
    return res.status(500).json({ error: 'Geocoding service unavailable' });
  }
});

// ---------- Marketplace Listings ----------

// Get all marketplace listings (public)
router.get('/listings', async (req, res) => {
  try {
    const { category, condition, minPrice, maxPrice, search, sort, limit, lat, lng, radius } =
      req.query;

    // Build MongoDB-style filter
    if (category && !isActiveMarketplaceCategory(category)) {
      return res.json({ listings: [] });
    }
    const filter = {
      approved: true,
      status: 'active',
      category: category || { $in: ACTIVE_MARKETPLACE_CATEGORIES },
    };

    // Apply condition filter
    if (condition) {
      filter.condition = condition;
    }

    // Apply price filters
    if (minPrice || maxPrice) {
      filter.price = {};
      if (minPrice) {
        filter.price.$gte = parseFloat(minPrice);
      }
      if (maxPrice) {
        filter.price.$lte = parseFloat(maxPrice);
      }
    }

    // Determine sort order
    let sortOption = { createdAt: -1 }; // Default: most recent
    if (sort === 'price-low') {
      sortOption = { price: 1 };
    } else if (sort === 'price-high') {
      sortOption = { price: -1 };
    }

    // Apply limit parameter (default 500, cap at 500 — client paginates with Load More)
    let resultLimit = 500;
    if (limit) {
      const parsedLimit = parseInt(limit, 10);
      if (!isNaN(parsedLimit) && parsedLimit > 0) {
        resultLimit = Math.min(parsedLimit, 500);
      }
    }

    const dbType = dbUnified.getDatabaseType();
    let listings;

    if (dbType === 'mongodb' && !search) {
      // For MongoDB without search, use efficient findWithOptions
      // Note: When search is present, we fall back to loading all data because:
      // 1. MongoDB text search requires text indexes which may not be configured
      // 2. The current implementation uses case-insensitive substring matching (not full-text search)
      // 3. This ensures consistent behavior across MongoDB and local storage
      listings = await dbUnified.findWithOptions('marketplace_listings', filter, {
        limit: resultLimit,
        sort: sortOption,
      });
    } else {
      // For local storage or when search is needed, load and filter
      let allListings = await dbUnified.read('marketplace_listings');

      // Apply filters
      allListings = allListings.filter(isPublicMarketplaceListing);

      if (category) {
        allListings = allListings.filter(l => l.category === category);
      }
      if (condition) {
        allListings = allListings.filter(l => l.condition === condition);
      }
      if (minPrice) {
        allListings = allListings.filter(l => l.price >= parseFloat(minPrice));
      }
      if (maxPrice) {
        allListings = allListings.filter(l => l.price <= parseFloat(maxPrice));
      }
      if (search) {
        const searchLower = search.toLowerCase();
        allListings = allListings.filter(
          l =>
            l.title.toLowerCase().includes(searchLower) ||
            l.description.toLowerCase().includes(searchLower)
        );
      }

      // Sort listings
      if (sort === 'price-low') {
        allListings.sort((a, b) => a.price - b.price);
      } else if (sort === 'price-high') {
        allListings.sort((a, b) => b.price - a.price);
      } else {
        // Default: most recent
        allListings.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      }

      // Apply limit
      listings = allListings.slice(0, resultLimit);
    }

    // Keep the same public category/status boundary even for optimized query results.
    listings = listings.filter(isPublicMarketplaceListing);

    // Apply geo filter when lat/lng/radius are provided
    if (lat && lng && radius) {
      const userLat = parseFloat(lat);
      const userLng = parseFloat(lng);
      const radiusMiles = parseFloat(radius);

      if (!isNaN(userLat) && !isNaN(userLng) && !isNaN(radiusMiles) && radiusMiles > 0) {
        listings = listings.filter(listing => {
          // Use stored GeoJSON coordinates if available: { type: 'Point', coordinates: [lng, lat] }
          if (
            listing.locationCoordinates &&
            typeof listing.locationCoordinates.lat === 'number' &&
            typeof listing.locationCoordinates.lng === 'number'
          ) {
            const dist = calculateDistance(
              userLat,
              userLng,
              listing.locationCoordinates.lat,
              listing.locationCoordinates.lng
            );
            return dist <= radiusMiles;
          }
          // Listings without stored coordinates are included (graceful degradation for legacy data)
          return true;
        });
      }
    }

    listings = await attachSellerSupplierIds(listings);

    logger.info('Marketplace listings fetched', {
      count: listings.length,
      filters: {
        category,
        condition,
        minPrice,
        maxPrice,
        search,
        sort,
        limit: resultLimit,
        lat,
        lng,
        radius,
      },
      usedOptimizedQuery: dbType === 'mongodb' && !search,
    });

    res.json({ listings });
  } catch (error) {
    logger.error('Error fetching marketplace listings:', error);
    sentry.captureException(error);
    res.status(500).json({
      error: 'Failed to fetch marketplace listings',
      message: 'Unable to load listings at this time. Please try again later.',
    });
  }
});

// Get single marketplace listing (public)
router.get('/listings/:id', async (req, res) => {
  try {
    const listing = await dbUnified.findOne('marketplace_listings', { id: req.params.id });

    if (!listing) {
      logger.warn('Marketplace listing not found', { listingId: req.params.id });
      return res.status(404).json({
        error: 'Listing not found',
        message: 'This listing does not exist or has been removed.',
      });
    }

    if (!isPublicMarketplaceListing(listing)) {
      logger.warn('Marketplace listing not available', {
        listingId: req.params.id,
        approved: listing.approved,
        status: listing.status,
      });
      return res.status(404).json({
        error: 'Listing not available',
        message: 'This listing is not currently available for viewing.',
      });
    }

    const [listingWithSellerInfo] = await attachSellerSupplierIds([listing]);

    logger.info('Marketplace listing fetched', { listingId: req.params.id });
    res.json({ listing: listingWithSellerInfo });
  } catch (error) {
    logger.error('Error fetching marketplace listing:', error);
    sentry.captureException(error);
    res.status(500).json({
      error: 'Failed to fetch listing',
      message: 'Unable to load this listing. Please try again later.',
    });
  }
});

/**
 * GET /api/marketplace/my-listings/:id
 * Get a single listing owned by the authenticated user (including pending/unapproved)
 */
router.get('/my-listings/:id', applyAuthRequired, async (req, res) => {
  try {
    const listing = await dbUnified.findOne('marketplace_listings', { id: req.params.id });

    if (!listing) {
      logger.warn('Marketplace listing not found', { listingId: req.params.id });
      return res.status(404).json({ error: 'Listing not found' });
    }

    // Must be owner or admin
    if (listing.userId !== req.user.id && req.user.role !== 'admin') {
      logger.warn('Unauthorized access to listing', {
        listingId: req.params.id,
        userId: req.user.id,
        ownerId: listing.userId,
      });
      return res.status(403).json({ error: 'Not authorized' });
    }

    // Return regardless of approval/status
    logger.info('Marketplace listing fetched for edit', {
      listingId: req.params.id,
      userId: req.user.id,
    });
    res.json({ listing });
  } catch (error) {
    logger.error('Error fetching user listing:', error);
    sentry.captureException(error);
    res.status(500).json({ error: 'Failed to fetch listing' });
  }
});

function listingPrice(input) {
  let value = input;
  if (typeof value === 'string' && /^\d+(?:\.\d{1,2})?$/.test(value.trim())) {
    value = Number(value);
  }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > Number.MAX_SAFE_INTEGER / 100 ||
    Number(value.toFixed(2)) !== value
  ) {
    return null;
  }
  return value;
}

function listingMutationFilter(listing) {
  const filter = { id: listing.id, userId: listing.userId };
  if (listing.updatedAt) {
    filter.updatedAt = listing.updatedAt;
  }
  return filter;
}

const LISTING_CONDITIONS = new Set(['new', 'like-new', 'good', 'fair']);

function listingFieldPresence({ title, description, price, category, condition }) {
  return {
    title: typeof title === 'string' && Boolean(title.trim()),
    description: typeof description === 'string' && Boolean(description.trim()),
    price: price !== undefined && price !== null && price !== '',
    category: Boolean(category),
    condition: Boolean(condition),
  };
}

function validateListingCreation({ title, description, price, category, condition }) {
  if (title.length > 100) {
    return {
      invalid: { error: 'Title too long', message: 'Title must be 100 characters or less.' },
    };
  }
  if (description.length > 1000) {
    return {
      invalid: {
        error: 'Description too long',
        message: 'Description must be 1000 characters or less.',
      },
    };
  }
  const priceNum = listingPrice(price);
  if (priceNum === null) {
    return {
      invalid: {
        error: 'Invalid price',
        message: 'Please enter a valid price (use pounds and up to two decimal places).',
      },
    };
  }
  if (!isActiveMarketplaceCategory(category)) {
    return {
      invalid: {
        error: 'Invalid category',
        message: 'Please select a valid category from the list.',
      },
    };
  }
  if (!LISTING_CONDITIONS.has(condition)) {
    return {
      invalid: {
        error: 'Invalid condition',
        message: 'Please select a valid condition from the list.',
      },
    };
  }
  return { priceNum };
}

async function listingCoordinates(location) {
  if (!location) {
    return null;
  }
  try {
    const coords = await geocodeLocation(location);
    return coords ? { lat: coords.latitude, lng: coords.longitude } : null;
  } catch {
    // The listing can still be saved with its location text and city-registry mapping.
    return null;
  }
}

function applyListingTextEdits(listing, { title, description }) {
  for (const [field, value, max] of [
    ['title', title, 100],
    ['description', description, 1000],
  ]) {
    if (value === undefined) {
      continue;
    }
    if (typeof value !== 'string' || !value.trim() || value.length > max) {
      return `Invalid ${field}`;
    }
    listing[field] = value.trim();
  }
  return null;
}

function applyListingOptions(listing, { price, category, condition }) {
  if (price !== undefined) {
    const priceNum = listingPrice(price);
    if (priceNum === null) {
      return 'Invalid price';
    }
    listing.price = priceNum;
  }
  if (category !== undefined) {
    if (!isActiveMarketplaceCategory(category) && category !== listing.category) {
      return 'Invalid category';
    }
    listing.category = category;
  }
  if (condition !== undefined) {
    if (!LISTING_CONDITIONS.has(condition)) {
      return 'Invalid condition';
    }
    listing.condition = condition;
  }
  return null;
}

function applyListingPhotoRemovals(listing, removeImageUrls) {
  if (removeImageUrls === undefined) {
    return null;
  }
  if (
    !Array.isArray(removeImageUrls) ||
    removeImageUrls.length > 5 ||
    removeImageUrls.some(url => typeof url !== 'string' || !url || url.length > 2048)
  ) {
    return 'Invalid list of photos to remove';
  }
  // Only detach explicitly selected references. Other listings, later uploads and files are untouched.
  if (removeImageUrls.length) {
    const toRemove = new Set(removeImageUrls);
    listing.images = (Array.isArray(listing.images) ? listing.images : []).filter(
      image => !toRemove.has(typeof image === 'string' ? image : image?.url)
    );
  }
  return null;
}

async function applyListingLocationEdit(listing, location) {
  if (location === undefined) {
    return null;
  }
  if (typeof location !== 'string') {
    return 'Invalid location';
  }
  const locationText = location.trim().slice(0, 100);
  if (locationText === listing.location) {
    return null;
  }

  listing.location = locationText;
  listing.locationCoordinates = await listingCoordinates(locationText);
  const mapping = marketplaceListingLocation.deriveListingCitySlug(listing);
  listing.citySlug = mapping?.citySlug ?? null;
  listing.citySlugSource = mapping?.source ?? null;
  listing.citySlugConfidence = mapping?.confidence ?? null;
  return null;
}

// Create marketplace listing (auth required)
router.post(
  '/listings',
  applyWriteLimiter,
  applyAuthRequired,
  applyRequireVerifiedUser,
  applyCsrfProtection,
  async (req, res) => {
    try {
      const { title, description, price, category, condition, location, images } = req.body || {};

      const presence = listingFieldPresence({ title, description, price, category, condition });
      if (!Object.values(presence).every(Boolean)) {
        logger.warn('Marketplace listing creation failed - missing fields', {
          userId: req.user.id,
          provided: presence,
        });
        return res.status(400).json({
          error: 'Missing required fields',
          message: 'Please provide title, description, price, category, and condition.',
        });
      }

      const { invalid, priceNum } = validateListingCreation({
        title,
        description,
        price,
        category,
        condition,
      });
      if (invalid) {
        return res.status(400).json(invalid);
      }

      const locationText = location ? String(location).slice(0, 100) : '';
      const locationCoordinates = await listingCoordinates(locationText);

      // Resolve a UK city so the listing can appear on that city's location
      // page. Never a guess: unresolvable text simply leaves the listing off
      // the city pages, exactly like an unmapped supplier.
      const cityMapping = marketplaceListingLocation.deriveListingCitySlug({
        location: locationText,
        locationCoordinates,
      });

      const listing = {
        id: uid('mkt'),
        userId: req.user.id,
        title: String(title).slice(0, 100),
        description: String(description).slice(0, 1000),
        price: priceNum,
        category,
        condition,
        location: locationText,
        ...(locationCoordinates ? { locationCoordinates } : {}),
        ...(cityMapping
          ? {
              citySlug: cityMapping.citySlug,
              citySlugSource: cityMapping.source,
              citySlugConfidence: cityMapping.confidence,
            }
          : {}),
        images: Array.isArray(images) ? images.slice(0, 5) : [],
        approved: true, // Auto-approve new listings
        status: 'active', // New listings start as active; status can be: active, sold, removed, or pending (for admin-moderated listings)
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const savedListing = await dbUnified.insertOne('marketplace_listings', listing);
      if (!savedListing) {
        logger.error('[MARKETPLACE] insertOne failed', { listingId: listing.id });
        return res.status(500).json({ error: 'Failed to create listing. Please try again.' });
      }

      logger.info('Marketplace listing created', {
        listingId: listing.id,
        userId: req.user.id,
        category: listing.category,
      });

      return res.json({
        ok: true,
        listing,
        message: 'Listing created successfully! It is now visible to all users.',
      });
    } catch (error) {
      logger.error('Error creating marketplace listing:', error);
      sentry.captureException(error);
      return res.status(500).json({
        error: 'Failed to create listing',
        message: 'Unable to create your listing at this time. Please try again later.',
      });
    }
  }
);

// Get user's own marketplace listings
router.get('/my-listings', applyAuthRequired, async (req, res) => {
  try {
    logger.info('Fetching marketplace listings', {
      userId: req.user.id,
      userRole: req.user.role,
      endpoint: '/api/marketplace/my-listings',
    });

    const myListings = await dbUnified.find('marketplace_listings', { userId: req.user.id });

    logger.info('Marketplace listings retrieved', {
      userId: req.user.id,
      count: myListings.length,
    });

    res.json({ listings: myListings });
  } catch (error) {
    logger.error('Error fetching user listings', {
      userId: req.user ? req.user.id : 'unknown',
      error: error.message,
      stack: error.stack,
    });
    sentry.captureException(error);
    res.status(500).json({ error: 'Failed to fetch listings' });
  }
});

// Get authenticated user's saved marketplace items
router.get('/saved', applyAuthRequired, async (req, res) => {
  try {
    const [savedItems, listings] = await Promise.all([
      dbUnified.read('marketplace_saved_items'),
      dbUnified.read('marketplace_listings'),
    ]);

    const userSaved = savedItems
      .filter(item => item.userId === req.user.id)
      .map(item => {
        const listing = listings.find(l => l.id === item.listingId);
        return {
          id: item.listingId,
          savedAt: item.savedAt,
          listing: isPublicMarketplaceListing(listing) ? listing : null,
        };
      });

    res.json({ savedItems: userSaved });
  } catch (error) {
    logger.error('Error fetching saved marketplace items:', error);
    sentry.captureException(error);
    res.status(500).json({ error: 'Failed to fetch saved items' });
  }
});

// Save a marketplace listing for authenticated user
router.post(
  '/saved/:listingId?',
  applyWriteLimiter,
  applyAuthRequired,
  applyRequireVerifiedUser,
  applyCsrfProtection,
  async (req, res) => {
    try {
      const listingId = req.params.listingId || req.body?.listingId;

      if (!listingId) {
        return res.status(400).json({ error: 'listingId is required' });
      }

      const [savedItems, listings] = await Promise.all([
        dbUnified.read('marketplace_saved_items'),
        dbUnified.read('marketplace_listings'),
      ]);

      const listing = listings.find(l => l.id === listingId);
      if (!isPublicMarketplaceListing(listing)) {
        return res.status(404).json({ error: 'Listing not available' });
      }

      if (listing.userId === req.user.id) {
        return res.status(400).json({ error: 'You cannot save your own listing' });
      }

      const alreadySaved = savedItems.some(
        item => item.userId === req.user.id && item.listingId === listingId
      );
      if (alreadySaved) {
        return res.status(200).json({ ok: true, message: 'Listing already saved' });
      }

      const mktSaveInserted = await dbUnified.insertOne('marketplace_saved_items', {
        id: uid('mkt_saved'),
        userId: req.user.id,
        listingId,
        savedAt: new Date().toISOString(),
      });
      if (!mktSaveInserted) {
        logger.error('[MARKETPLACE] saved_item insertOne failed');
        return res.status(500).json({ error: 'Failed to save item. Please try again.' });
      }

      return res.status(201).json({ ok: true, message: 'Listing saved' });
    } catch (error) {
      logger.error('Error saving marketplace listing:', error);
      sentry.captureException(error);
      return res.status(500).json({ error: 'Failed to save listing' });
    }
  }
);

// Unsave a marketplace listing for authenticated user
router.delete(
  '/saved/:listingId',
  applyWriteLimiter,
  applyAuthRequired,
  applyRequireVerifiedUser,
  applyCsrfProtection,
  async (req, res) => {
    try {
      const { listingId } = req.params;
      const savedItems = await dbUnified.read('marketplace_saved_items');

      const savedItem = savedItems.find(
        item => item.userId === req.user.id && item.listingId === listingId
      );

      if (!savedItem) {
        return res.status(404).json({ error: 'Saved listing not found' });
      }

      const removed = await dbUnified.deleteOne(
        'marketplace_saved_items',
        { id: savedItem.id, userId: req.user.id, listingId },
        { throwOnError: true }
      );
      if (!removed) {
        return res.status(404).json({ error: 'Saved listing not found' });
      }
      return res.json({ ok: true, message: 'Listing unsaved' });
    } catch (error) {
      logger.error('Error removing saved marketplace listing:', error);
      sentry.captureException(error);
      return res.status(500).json({ error: 'Failed to unsave listing' });
    }
  }
);

// Update marketplace listing (owner only)
router.put(
  '/listings/:id',
  applyWriteLimiter,
  applyAuthRequired,
  applyRequireVerifiedUser,
  applyCsrfProtection,
  async (req, res) => {
    try {
      const listings = await dbUnified.read('marketplace_listings');
      const previous = listings.find(l => l.id === req.params.id);
      const listing = previous && { ...previous };

      if (!listing) {
        return res.status(404).json({ error: 'Listing not found' });
      }

      if (listing.userId !== req.user.id && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Not authorized' });
      }

      const edits = req.body || {};
      const { location, status, removeImageUrls } = edits;
      const invalid =
        applyListingTextEdits(listing, edits) ||
        applyListingOptions(listing, edits) ||
        applyListingPhotoRemovals(listing, removeImageUrls) ||
        (await applyListingLocationEdit(listing, location));
      if (invalid) {
        return res.status(400).json({ error: invalid });
      }
      if (status !== undefined) {
        if (
          !['active', 'sold', 'removed'].includes(status) &&
          !(status === 'pending' && previous.status === 'pending')
        ) {
          return res.status(400).json({ error: 'Invalid status' });
        }
        if (
          status === 'active' &&
          previous.status !== 'active' &&
          !isActiveMarketplaceCategory(listing.category)
        ) {
          return res
            .status(400)
            .json({ error: 'Choose a trade category before reactivating this listing.' });
        }
        listing.status = status;
      }

      listing.updatedAt = new Date().toISOString();

      const saved = await dbUnified.updateOne(
        'marketplace_listings',
        listingMutationFilter(previous),
        {
          $set: {
            title: listing.title,
            description: listing.description,
            price: listing.price,
            category: listing.category,
            condition: listing.condition,
            location: listing.location,
            locationCoordinates: listing.locationCoordinates,
            citySlug: listing.citySlug,
            citySlugSource: listing.citySlugSource,
            citySlugConfidence: listing.citySlugConfidence,
            status: listing.status,
            ...(removeImageUrls?.length ? { images: listing.images } : {}),
            updatedAt: listing.updatedAt,
          },
        },
        { throwOnError: true }
      );
      if (!saved) {
        return res.status(409).json({ error: 'Listing changed. Refresh before saving again.' });
      }
      return res.json({ ok: true, listing });
    } catch (error) {
      logger.error('Error updating marketplace listing:', error);
      sentry.captureException(error);
      return res.status(500).json({ error: 'Failed to update listing' });
    }
  }
);

// Delete marketplace listing (owner only)
router.delete(
  '/listings/:id',
  applyWriteLimiter,
  applyAuthRequired,
  applyRequireVerifiedUser,
  applyCsrfProtection,
  async (req, res) => {
    try {
      const listings = await dbUnified.read('marketplace_listings');
      const listing = listings.find(l => l.id === req.params.id);

      if (!listing) {
        return res.status(404).json({ error: 'Listing not found' });
      }

      if (listing.userId !== req.user.id && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Not authorized' });
      }

      // Do not remove images from a listing that changed or failed to delete.
      const removed = await dbUnified.deleteOne(
        'marketplace_listings',
        listingMutationFilter(listing),
        { throwOnError: true }
      );
      if (!removed) {
        return res.status(409).json({ error: 'Listing changed. Refresh before deleting.' });
      }

      // Delete associated marketplace images from database
      const deletedImageCount = await photoUpload.deleteMarketplaceImages(req.params.id);

      logger.info('Marketplace listing deleted with images', {
        listingId: req.params.id,
        userId: req.user.id,
        deletedImageCount,
      });

      return res.json({ ok: true, deletedImageCount });
    } catch (error) {
      logger.error('Error deleting marketplace listing:', error);
      sentry.captureException(error);
      return res.status(500).json({ error: 'Failed to delete listing' });
    }
  }
);

module.exports = router;
module.exports.initializeDependencies = initializeDependencies;
