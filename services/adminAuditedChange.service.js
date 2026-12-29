'use strict';

const db = require('../db-unified');

function auditUnavailable() {
  return Object.assign(
    new Error('The audit could not be recorded. No account changes were saved.'),
    {
      code: 'ADMIN_AUDIT_UNAVAILABLE',
      status: 503,
    }
  );
}

/**
 * Commit an account write and its audit on one PostgreSQL client, or neither.
 * A false CAS result means nothing was written. Validation errors propagate
 * unchanged. The callbacks must perform only transactional database work;
 * disconnects, cache invalidation and delivery happen after this resolves.
 */
function commitAuditedChange(mutate, writeAudit) {
  return db.withTransaction(
    async () => {
      const result = await mutate();
      if (result === false) {
        return false;
      }
      let recorded = null;
      try {
        recorded = await writeAudit(result);
      } catch {
        throw auditUnavailable();
      }
      if (!recorded) {
        throw auditUnavailable();
      }
      return result;
    },
    { requireRollback: true }
  );
}

module.exports = { commitAuditedChange };
