'use strict';

const express = require('express');
const { getCurrentUserFromCookie } = require('../middleware/auth');
const router = express.Router();
const {
  ENDPOINT_META,
  getSupplierProfilePackageCards,
  toSupplierProfilePackageCard,
} = require('../services/supplierProfilePackageCards');
const {
  isPublishedUnclaimedSupplierBotProfile,
  publishedUnclaimedPresentationSupplier,
} = require('../services/supplierBotPilotVisibility.util');
const { lifecycleBlockReason } = require('../services/seoRecordLifecycle.util');

let dbUnified;
let getUserFromCookie;
let logger;

function initializeDependencies(deps = {}) {
  dbUnified = deps.dbUnified;
  getUserFromCookie = deps.getUserFromCookie;
  logger = deps.logger || console;
}

async function currentUser(req) {
  try {
    return await getCurrentUserFromCookie(req, {
      readSession: getUserFromCookie,
      lookupUser: id => dbUnified.findOne('users', { id }, { throwOnError: true }),
    });
  } catch {
    return null;
  }
}

function previewMode(req) {
  return req.query.preview === 'true';
}

function canPreview(user, supplier) {
  return Boolean(
    user &&
    supplier &&
    (user.role === 'admin' || (user.role === 'supplier' && user.id === supplier.ownerUserId))
  );
}

function canReadSupplier(req, supplier, user) {
  if (!supplier) {
    return false;
  }
  if (supplier.demoOnly === true) {
    return (
      process.env.NOWTRADES_PRIVATE_DEMO === 'true' &&
      previewMode(req) &&
      canPreview(user, supplier)
    );
  }
  if (isPublishedUnclaimedSupplierBotProfile(supplier)) {
    return true;
  }
  if (supplier.approved === true && lifecycleBlockReason(supplier) === null) {
    return true;
  }
  return previewMode(req) && canPreview(user, supplier);
}

function supplierBotPackageFallback(supplier, debug) {
  const presentation = publishedUnclaimedPresentationSupplier(supplier);
  const packages = Array.isArray(presentation.topPackages) ? presentation.topPackages : [];
  const supplierProfileUrl = supplier.slug
    ? `/supplier/${encodeURIComponent(supplier.slug)}`
    : '#sp-section-packages';
  const items = packages.map(pkg => ({
    ...toSupplierProfilePackageCard(
      {
        ...pkg,
        id: '',
        slug: '',
        supplierId: supplier.id,
        approved: true,
      },
      { debug }
    ),
    detailUrl: supplierProfileUrl,
  }));

  return {
    supplierId: String(supplier.id),
    count: items.length,
    items,
    meta: {
      endpoint: ENDPOINT_META,
      renderer: 'v2',
      source: 'supplier_bot_publication_evidence_fallback',
      unclaimed: true,
    },
  };
}

router.get('/supplier-profile/:supplierId/package-cards', async (req, res) => {
  try {
    if (!dbUnified) {
      return res
        .status(503)
        .json({ error: 'Supplier profile package cards service not initialized' });
    }

    const supplier = await dbUnified.findOne('suppliers', { id: req.params.supplierId });
    const user = await currentUser(req);
    if (user || previewMode(req)) {
      res.set('Cache-Control', 'private, no-store');
    }
    if (!canReadSupplier(req, supplier, user)) {
      return res.status(404).json({ error: 'Supplier not found' });
    }

    const debug = req.query.debugImages === '1';
    const includeUnapproved = previewMode(req) && canPreview(user, supplier);
    let payload = await getSupplierProfilePackageCards(req.params.supplierId, {
      db: dbUnified,
      debug,
      includeUnapproved,
    });

    if (isPublishedUnclaimedSupplierBotProfile(supplier)) {
      // Published Supplier Bot packages are materialised as normal EventFlow
      // package records, so they get the same detail URLs, plan actions and
      // marketplace behaviour as supplier-created packages. Keep the old
      // acquisition-evidence adapter only as a fail-soft bridge while a legacy
      // record is waiting for the startup reconciliation/backfill.
      if (payload.count === 0) {
        payload = supplierBotPackageFallback(supplier, debug);
      } else {
        payload.meta = {
          ...payload.meta,
          source: 'supplier_bot_marketplace_packages',
          unclaimed: true,
        };
      }
    }

    res.set('X-EventFlow-Supplier-Packages-Renderer', 'v2');
    res.set('X-EventFlow-Supplier-Packages-Endpoint', ENDPOINT_META);
    return res.json(payload);
  } catch (error) {
    logger.error('Supplier profile package cards v2 route failed:', error);
    return res.status(500).json({ error: 'Failed to fetch supplier package cards' });
  }
});

module.exports = router;
module.exports.initializeDependencies = initializeDependencies;
