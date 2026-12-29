'use strict';

const { getAccountRestriction } = require('../utils/accountRestriction');
const { lifecycleBlockReason } = require('./seoRecordLifecycle.util');

const isStableId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

function privatePreviewHeaders(res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.vary('Cookie');
}

/**
 * Shared page/API preview authorization. Requires an exact stored ID, current
 * server-side authenticated identity and the owning trade or a current admin.
 * Never infer preview from a referrer or use public slug resolution for it.
 */
async function resolvePrivateServicePreview(req, id, db, resolveActor) {
  if (!isStableId(id)) {
    return null;
  }
  const currentUser = resolveActor || require('../middleware/auth').getCurrentUserFromCookie;
  if (typeof currentUser !== 'function') {
    return null;
  }
  const actor = await currentUser(req);
  if (!actor || !['supplier', 'admin'].includes(actor.role)) {
    return null;
  }
  // The signed-in identity is a pointer, not proof that a soft-deleted or
  // reassigned account still owns this private workspace. Private demo accounts
  // remain usable; only current role/lifecycle is authoritative here.
  const stored = await db.findOne('users', { id: actor.id }, { throwOnError: true });
  if (
    !stored ||
    stored.id !== actor.id ||
    stored.role !== actor.role ||
    stored.deleted ||
    stored.isDeleted ||
    stored.deletedAt ||
    stored.deactivated ||
    stored.deactivatedAt ||
    stored.active === false ||
    getAccountRestriction(stored)
  )
    {return null;}
  const service = await db.findOne('packages', { id }, { throwOnError: true });
  if (!service || service.id !== id || lifecycleBlockReason(service) === 'deleted') {
    return null;
  }
  const supplier = await db.findOne(
    'suppliers',
    { id: service.supplierId },
    { throwOnError: true }
  );
  if (
    !supplier ||
    supplier.id !== service.supplierId ||
    lifecycleBlockReason(supplier) === 'deleted' ||
    (actor.role !== 'admin' && supplier.ownerUserId !== actor.id)
  ) {
    return null;
  }
  return { service, supplier, actor };
}

module.exports = { resolvePrivateServicePreview, privatePreviewHeaders };
