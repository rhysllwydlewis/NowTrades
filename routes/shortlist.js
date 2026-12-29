/**
 * Shortlist Routes
 * API for managing user shortlists (favorites/saved items)
 */

'use strict';

const express = require('express');
const logger = require('../utils/logger');
const router = express.Router();
const dbUnified = require('../db-unified');
const { authRequired } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter } = require('../middleware/rateLimits');
const validator = require('validator');
const { randomUUID } = require('node:crypto');
const { publicTradeOwnerIds } = require('../services/publicTradeOwner');
const { canBeViewedPublicly } = require('../services/seoEligibility.service');
const { buildPublicPackageSlug } = require('../services/publicListingSeo.service');

/**
 * Validate image URL - accepts both full URLs and relative paths
 * @param {string} url - URL to validate
 * @returns {boolean} True if valid image URL
 */
function isValidImageUrl(url) {
  if (!url || typeof url !== 'string') {
    return false;
  }

  // Decode URL to catch encoded path traversal attempts
  let decodedUrl = url;
  try {
    decodedUrl = decodeURIComponent(url);
  } catch (e) {
    // If decoding fails, use original URL
    decodedUrl = url;
  }

  // Reject path traversal attempts (including encoded)
  if (decodedUrl.includes('..')) {
    return false;
  }

  // Only accept relative paths from whitelisted prefixes
  if (url.startsWith('/')) {
    const allowedPrefixes = ['/api/photos/', '/uploads/', '/images/'];
    return allowedPrefixes.some(prefix => url.startsWith(prefix));
  }

  // Accept full URLs
  return validator.isURL(url);
}

/**
 * Validate a saved item's link to its own page. Root-relative only (no
 * protocol/host, so this can never point off-site), and never the legacy
 * `/supplier?id=` or `/category?slug=` query forms — those are barred from
 * every internally-generated link (see tests/unit/no-internal-supplier-query-links.test.js)
 * because Search Console flagged them as non-canonical internal links.
 * @param {string} href - Candidate href to validate.
 * @returns {boolean} True if safe to store and render as-is.
 */
function isValidItemHref(href) {
  if (!href || typeof href !== 'string') {
    return false;
  }
  if (!href.startsWith('/') || href.startsWith('//')) {
    return false;
  }
  if (href.includes('..')) {
    return false;
  }
  if (href.startsWith('/supplier?id=') || href.startsWith('/category?slug=')) {
    return false;
  }
  return /^\/[a-zA-Z0-9\-._~/%?=&]*$/.test(href);
}

/**
 * GET /api/shortlist
 * Get the authenticated user's shortlist (requires login)
 */
router.get('/', authRequired, async (req, res) => {
  try {
    if (!sameAccount(req, res)) {
      return res;
    }
    const userShortlist = await dbUnified.findOne('shortlists', { userId: req.user.id });

    return res.json({
      success: true,
      data: {
        items: userShortlist?.items || [],
        updatedAt: userShortlist?.updatedAt || new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.error('Get shortlist error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve shortlist',
    });
  }
});

/** New browser clients bind every write to the exact session identity. */
function sameAccount(req, res) {
  const expected = req.get('X-Shortlist-Account');
  if (expected && expected !== req.user.id) {
    res.status(409).json({ success: false, error: 'Your account changed. Reload and try again.' });
    return false;
  }
  return true;
}

/** Resolve service details from a currently public service, never from browser-supplied metadata. */
async function resolveServiceItem(id) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    return null;
  }
  const service = await dbUnified.findOne('packages', { id });
  if (!service || service.demoOnly) {
    return null;
  }
  const supplier = await dbUnified.findOne('suppliers', { id: service.supplierId });
  if (!supplier || supplier.demoOnly) {
    return null;
  }
  const owner = supplier.ownerUserId
    ? await dbUnified.findOne('users', { id: supplier.ownerUserId })
    : null;
  const validOwnerIds = publicTradeOwnerIds([owner]);
  if (!canBeViewedPublicly(service, { type: 'package', supplier, validOwnerIds }).eligible) {
    return null;
  }
  return {
    type: 'package',
    id: service.id,
    name: String(service.title || service.name),
    category: supplier.category,
    location: service.location || supplier.location,
    priceHint: service.price_display ?? service.price,
    imageUrl: service.image,
    href: `/package/${encodeURIComponent(buildPublicPackageSlug(service))}`,
  };
}

function sanitiseItem({ type, id, name, imageUrl, category, location, priceHint, rating, href }) {
  const text = (value, max = 400) =>
    value === null || value === undefined ? null : validator.escape(String(value).slice(0, max));
  return {
    type,
    id: validator.escape(id),
    name: text(name),
    imageUrl: isValidImageUrl(imageUrl) ? imageUrl : null,
    category: text(category),
    location: text(location),
    priceHint: text(priceHint),
    rating: rating && !isNaN(rating) ? Number(rating) : null,
    href: isValidItemHref(href) ? href : null,
    addedAt: new Date().toISOString(),
  };
}

/**
 * An atomic compare-and-set prevents concurrent saves from losing one another.
 * The opaque revision also covers changes in the same millisecond and existing
 * legacy rows without a revision. Storage errors must never be reported as success.
 */
async function changeShortlist(userId, decide) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await dbUnified.findOne('shortlists', { userId });
    const items = Array.isArray(current?.items) ? current.items : [];
    const decision = decide(items, Boolean(current));
    if (!decision.items) {
      return decision;
    }
    const revision = randomUUID();
    const updatedAt = new Date().toISOString();
    if (!current) {
      const result = await dbUnified.insertIfAbsent(
        'shortlists',
        { userId },
        {
          id: `shortlist_${userId}`,
          userId,
          items: decision.items,
          updatedAt,
          revision,
        }
      );
      if (result?.inserted === true) {
        return decision;
      }
    } else {
      const saved = await dbUnified.updateOne(
        'shortlists',
        {
          userId,
          revision: current.revision === undefined ? { $exists: false } : current.revision,
        },
        { $set: { items: decision.items, updatedAt, revision } },
        { throwOnError: true }
      );
      if (saved) {
        return decision;
      }
    }
  }
  return { status: 409, error: 'Your shortlist changed. Please try again.' };
}

function answerChange(res, decision, message, data) {
  if (decision.error) {
    return res.status(decision.status).json({ success: false, error: decision.error });
  }
  return res.json({ success: true, message, ...(data ? { data } : {}) });
}

/**
 * POST /api/shortlist
 * Add a supplier, listing or public service to a signed-in user's shortlist.
 */
router.post('/', writeLimiter, authRequired, csrfProtection, async (req, res) => {
  try {
    if (!sameAccount(req, res)) {
      return res;
    }
    const { type, id, name } = req.body || {};
    if (!['supplier', 'listing', 'package'].includes(type)) {
      return res
        .status(400)
        .json({ success: false, error: 'Type must be supplier, listing or package' });
    }
    if (
      typeof id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
      (type !== 'package' && (typeof name !== 'string' || !name.trim()))
    ) {
      return res.status(400).json({ success: false, error: 'Type, id, and name are required' });
    }
    let fields = req.body;
    if (type === 'package') {
      fields = await resolveServiceItem(id);
      if (!fields) {
        return res.status(404).json({ success: false, error: 'Service not found' });
      }
    }
    const item = sanitiseItem(fields);
    const decision = await changeShortlist(req.user.id, items =>
      items.some(row => row.type === item.type && row.id === item.id)
        ? { status: 409, error: 'Item already in shortlist' }
        : { items: [...items, item] }
    );
    return answerChange(res, decision, 'Item added to shortlist', { item });
  } catch (error) {
    logger.error('Add to shortlist error:', error);
    return res.status(500).json({ success: false, error: 'Failed to add item to shortlist' });
  }
});

/** DELETE /api/shortlist/:type/:id — only the authenticated user's item. */
router.delete('/:type/:id', writeLimiter, authRequired, csrfProtection, async (req, res) => {
  try {
    if (!sameAccount(req, res)) {
      return res;
    }
    const { type, id } = req.params;
    const decision = await changeShortlist(req.user.id, (items, exists) => {
      if (!exists) {
        return { status: 404, error: 'Shortlist not found' };
      }
      const next = items.filter(item => !(item.type === type && item.id === id));
      return next.length === items.length
        ? { status: 404, error: 'Item not found in shortlist' }
        : { items: next };
    });
    return answerChange(res, decision, 'Item removed from shortlist');
  } catch (error) {
    logger.error('Remove from shortlist error:', error);
    return res.status(500).json({ success: false, error: 'Failed to remove item from shortlist' });
  }
});

/** DELETE /api/shortlist — clear only the authenticated user's shortlist. */
router.delete('/', writeLimiter, authRequired, csrfProtection, async (req, res) => {
  try {
    if (!sameAccount(req, res)) {
      return res;
    }
    const decision = await changeShortlist(req.user.id, (items, exists) =>
      exists && items.length ? { items: [] } : {}
    );
    return answerChange(res, decision, 'Shortlist cleared');
  } catch (error) {
    logger.error('Clear shortlist error:', error);
    return res.status(500).json({ success: false, error: 'Failed to clear shortlist' });
  }
});

module.exports = router;
