'use strict';

const validator = require('validator');
const { getAccountRestriction } = require('../utils/accountRestriction');
const { buildPublicSupplierSlug, isPublicSupplier } = require('./publicSupplierSeo.service');

function targetId(target) {
  if (
    typeof target?.supplierId !== 'string' ||
    !target.supplierId ||
    target.supplierId.length > 512
  ) {
    return null;
  }
  return validator.unescape(target.supplierId);
}

function historicalTargets(quote) {
  return Array.isArray(quote?.suppliers) ? quote.suppliers.filter(Boolean) : [];
}

/** Use today's public record for the destination, never a path from a saved quote. */
async function currentProfilePaths(db, quotes) {
  const ids = [
    ...new Set(quotes.flatMap(quote => historicalTargets(quote).map(targetId)).filter(Boolean)),
  ];
  const paths = new Map();
  if (!ids.length) {
    return paths;
  }
  const suppliers = await db.find('suppliers', { id: { $in: ids } }, { throwOnError: true });
  const ownerIds = [...new Set(suppliers.map(supplier => supplier.ownerUserId).filter(Boolean))];
  if (!ownerIds.length) {
    return paths;
  }
  const owners = await db.find('users', { id: { $in: ownerIds } }, { throwOnError: true });
  const activeOwners = new Set(
    owners.filter(owner => !getAccountRestriction(owner)).map(owner => owner.id)
  );
  for (const supplier of suppliers) {
    if (!activeOwners.has(supplier.ownerUserId) || !isPublicSupplier(supplier, activeOwners)) {
      continue;
    }
    const slug = buildPublicSupplierSlug(supplier);
    if (slug) {
      paths.set(supplier.id, `/supplier/${slug}`);
    }
  }
  return paths;
}

function withCurrentQuoteTargets(quote, paths) {
  const record = { ...quote };
  delete record.jobPhotos;
  delete record.photoRecipients;
  delete record.retryScope;
  delete record.retryFingerprint;
  // Historic names remain part of the customer's receipt if a trade disappears.
  record.suppliers = historicalTargets(quote).map(target => ({
    supplierId: target.supplierId,
    supplierName: target.supplierName,
    category: target.category,
    publicProfilePath: paths.get(targetId(target)) || null,
  }));
  return record;
}

module.exports = { currentProfilePaths, withCurrentQuoteTargets };
