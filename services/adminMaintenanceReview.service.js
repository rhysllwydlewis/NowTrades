'use strict';

const { isDeepStrictEqual } = require('node:util');
const {
  maintenanceDeadline,
  DEFAULT_MAINTENANCE_MESSAGE,
} = require('../utils/maintenanceDeadline');

// The new editor submits the state it reviewed. Read and confirm under the
// existing settings lock, rather than restoring a snapshot loaded before the
// confirmation. Legacy callers remain on their existing route path.
function applyReviewedMaintenance(db, body, actor, clock = Date.now) {
  return db.withTransaction(
    async () => {
      const settings = await db.read('settings', { requireCurrent: true, throwOnError: true });
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new Error('Current maintenance settings are unavailable.');
      }
      const now = clock();
      const deadline = maintenanceDeadline(settings.maintenance, body, now);
      if (deadline.conflict) {
        return { conflict: true };
      }
      const maintenance = {
        enabled: body.enabled === true,
        message: body.message || DEFAULT_MAINTENANCE_MESSAGE,
        duration: body.duration,
        expiresAt: deadline.expiresAt,
        updatedAt: new Date(now).toISOString(),
        updatedBy: actor.email ?? null,
      };
      const result = await db.writeAndVerify('settings', { ...settings, maintenance });
      if (
        result?.success !== true ||
        result?.verified !== true ||
        !isDeepStrictEqual(result.data?.maintenance, maintenance)
      ) {
        throw new Error('Maintenance change could not be confirmed.');
      }
      return { maintenance: result.data.maintenance };
    },
    { requireRollback: true, lockCollections: ['settings'] }
  );
}

module.exports = { applyReviewedMaintenance };
