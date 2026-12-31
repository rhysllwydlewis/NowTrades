'use strict';

const dbUnified = require('../db-unified');
const { auditLog, AUDIT_ACTIONS } = require('../middleware/audit');
const logger = require('../utils/logger');
const photoUpload = require('../photo-upload');
const {
  deleteUnusedStoredCopies,
  photoStoredAddresses,
  REFERENCE_FIELDS,
} = require('../utils/photoStoredCopies');
const { supplierPhotoRecords, packagePhotoRecords } = require('../utils/removedRecordPhotos');
const { invalidatePublicSupplierCaches } = require('./adminUserDeletion.service');

const strict = { throwOnError: true };
const mediaCollections = [
  ...new Set([...Object.keys(REFERENCE_FIELDS), 'marketplace_images']),
].sort();

function refusal(status, message) {
  return Object.assign(new Error(message), { status, tradeDeleteError: true });
}

async function removeTrade(id, actor) {
  const removed = await dbUnified.withTransaction(
    async () => {
      const supplier = await dbUnified.findOne('suppliers', { id }, strict);
      if (!supplier) {
        return null;
      }
      const packages = await dbUnified.find('packages', { supplierId: id }, strict);
      if (!Array.isArray(packages)) {
        throw refusal(503, 'Could not confirm related services');
      }
      if ((await dbUnified.deleteOne('suppliers', { id: supplier.id }, strict)) !== true) {
        throw refusal(409, 'Trade record was not deleted. Reload before retrying.');
      }
      if (packages.length) {
        const count = await dbUnified.deleteMany('packages', { supplierId: id }, strict);
        if (count !== packages.length) {
          throw refusal(409, 'Related services were not deleted');
        }
      }
      const audit = await auditLog({
        adminId: actor.id,
        adminEmail: actor.email,
        action: AUDIT_ACTIONS.SUPPLIER_DELETED || 'supplier_deleted',
        targetType: 'supplier',
        targetId: supplier.id,
        details: { name: supplier.name, deletedServices: packages.length },
      });
      if (!audit) {
        throw refusal(503, 'Could not record trade deletion');
      }
      return { supplier, packages };
    },
    { requireRollback: true, lockCollections: ['audit_logs', 'packages', 'suppliers'] }
  );
  if (!removed) {
    return { id, outcome: 'skipped', reason: 'not_found' };
  }

  const records = [
    ...supplierPhotoRecords(removed.supplier),
    ...removed.packages.flatMap(packagePhotoRecords),
  ];
  const addresses = [...new Set(records.flatMap(photoStoredAddresses))];
  let media = { cleared: 0, preserved: addresses.length, unconfirmed: 0 };
  if (addresses.length && removed.supplier.ownerUserId) {
    try {
      // Separate transaction after the record commit: shared/live references are inspected
      // with collection locks before any associated database-stored image is removed.
      const result = await dbUnified.withTransaction(
        () =>
          deleteUnusedStoredCopies({
            dbUnified,
            photoUpload,
            records,
            ownerUserId: removed.supplier.ownerUserId,
            confirmDeletion: true,
          }),
        { requireRollback: true, lockCollections: mediaCollections }
      );
      media = {
        cleared: result.deleted.length,
        preserved: result.kept.length - result.unconfirmed.length,
        unconfirmed: result.unconfirmed.length,
      };
    } catch (error) {
      logger.warn('Trade removed; associated media cleanup not confirmed', {
        tradeId: id,
        error: error.message,
      });
      media = { cleared: 0, preserved: 0, unconfirmed: addresses.length };
    }
  }
  await invalidatePublicSupplierCaches();
  return { id, outcome: 'deleted', deletedServices: removed.packages.length, media };
}

function deletionFailure(error) {
  if (error.tradeDeleteError) {
    return { status: error.status, error: error.message };
  }
  if (error.code === 'TRANSACTION_REQUIRED') {
    return { status: 503, error: 'Trade deletion requires transactional storage' };
  }
  return { status: 500, error: 'Could not confirm trade deletion' };
}

async function deleteTrade(req, res) {
  try {
    const result = await removeTrade(req.params.id, req.user);
    if (result.outcome === 'skipped') {
      return res.status(404).json({ error: 'Trade business not found' });
    }
    return res.json({
      success: true,
      deletedCount: 1,
      result,
      cleanupPending: result.media.unconfirmed > 0,
    });
  } catch (error) {
    logger.error('Trade deletion failed', error);
    const failure = deletionFailure(error);
    return res.status(failure.status).json({ error: failure.error });
  }
}

async function bulkDeleteTrades(req, res) {
  const { supplierIds } = req.body || {};
  if (
    !Array.isArray(supplierIds) ||
    !supplierIds.length ||
    supplierIds.some(id => typeof id !== 'string' || !id.trim())
  ) {
    return res.status(400).json({ error: 'supplierIds must be a non-empty array of IDs' });
  }
  if (supplierIds.length > 100) {
    return res.status(400).json({ error: 'Batch size cannot exceed 100 items' });
  }
  const results = [];
  for (const id of new Set(supplierIds)) {
    try {
      results.push(await removeTrade(id, req.user));
    } catch (error) {
      logger.error('Trade deletion failed', error);
      results.push({ id, outcome: 'failed', error: deletionFailure(error).error });
    }
  }
  const deletedCount = results.filter(row => row.outcome === 'deleted').length;
  const skippedCount = results.filter(row => row.outcome === 'skipped').length;
  const failedCount = results.length - deletedCount - skippedCount;
  const cleanupPending = results.filter(row => row.media?.unconfirmed > 0).length;
  return res.json({
    success: failedCount === 0,
    message: `Deleted ${deletedCount} trade business(es); ${skippedCount} skipped, ${failedCount} failed`,
    deletedCount,
    deleted: deletedCount,
    skippedCount,
    failedCount,
    cleanupPending,
    results,
  });
}

module.exports = { deleteTrade, bulkDeleteTrades };
