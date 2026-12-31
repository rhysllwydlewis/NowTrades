/**
 * Audit Logging Middleware
 * Tracks admin actions for compliance and security
 */

'use strict';

const dbUnified = require('../db-unified');
const logger = require('../utils/logger');
const { AUDIT_ACTIONS } = require('./audit-actions');
const {
  normalizeAuditRecord,
  filterNormalizedAuditRecords,
  auditDateBound,
  filterKey,
} = require('../utils/auditRecordView');

/**
 * Log an admin action to the audit log
 * Resilient: does not throw on logging failures
 * @param {Object} params - Audit log parameters
 * @param {string} params.adminId - ID of the admin user performing the action
 * @param {string} params.adminEmail - Email of the admin user
 * @param {string} params.action - Type of action performed
 * @param {string} params.targetType - Type of resource affected (user, supplier, review, etc.)
 * @param {string} params.targetId - ID of the affected resource
 * @param {Object} params.details - Additional details about the action
 * @param {string} params.ipAddress - IP address of the request
 * @param {string} params.userAgent - User agent string
 * @returns {Promise<Object|null>} The created audit log entry or null on error
 */
// skipcq: JS-0067 -- CommonJS module scope prevents this declaration becoming a browser global.
async function auditLog(params) {
  let logEntry = null;
  try {
    const {
      adminId,
      adminEmail,
      action,
      targetType,
      targetId,
      details = {},
      ipAddress = null,
      userAgent = null,
    } = params || {};

    const now = new Date().toISOString();
    logEntry = {
      id: dbUnified.uid('audit'),
      adminId,
      adminEmail,
      action,
      targetType,
      targetId,
      details,
      ipAddress,
      userAgent,
      timestamp: now,
      createdAt: now,
    };

    // dbUnified.insertOne normalises storage failures to null instead of throwing.
    // Check the return value so callers that need fail-closed auditing can
    // distinguish a durable audit record from a swallowed database failure.
    const inserted = await dbUnified.insertOne('audit_logs', logEntry);
    if (!inserted) {
      logger.error('[AUDIT ERROR] Audit storage returned no persisted entry');
      logger.error('[AUDIT ERROR] Failed log entry', {
        adminId,
        adminEmail,
        action,
        targetType,
        targetId,
      });
      return null;
    }

    logger.info('[AUDIT] Admin action recorded', { adminEmail, action, targetType, targetId });

    return logEntry;
  } catch (error) {
    // Audit logging is deliberately non-throwing. Fail-closed callers inspect the
    // null return and can compensate/rollback their own state change.
    logger.error('[AUDIT ERROR] Failed to write audit log:', error.message);
    if (logEntry) {
      logger.error('[AUDIT ERROR] Failed log entry', {
        adminId: params?.adminId,
        adminEmail: params?.adminEmail,
        action: params?.action,
        targetType: params?.targetType,
        targetId: params?.targetId,
      });
    }
    return null;
  }
}

/**
 * Express middleware to automatically log admin actions
 * Usage: router.post('/api/admin/users/:id/ban', auditMiddleware('user_ban'), handler)
 *
 * @param {string} action - The action being performed
 * @param {Function} getTargetInfo - Optional function to extract target type and ID from req
 * @returns {Function} Express middleware function
 */
// skipcq: JS-0067 -- CommonJS module scope prevents these declarations becoming browser globals.
function auditMiddleware(action, getTargetInfo = null) {
  return (req, res, next) => {
    // Store original res.json to intercept successful responses
    const originalJson = res.json.bind(res);

    res.json = function (data) {
      // Only log if the response was successful (2xx status code)
      if (res.statusCode >= 200 && res.statusCode < 300) {
        // Fire and forget - don't wait for audit log
        (async () => {
          try {
            let targetType = 'unknown';
            let targetId = 'unknown';

            // Extract target info from custom function or request params
            if (getTargetInfo) {
              const targetInfo = getTargetInfo(req, data);
              targetType = targetInfo.targetType;
              targetId = targetInfo.targetId;
            } else if (req.params.id) {
              targetId = req.params.id;
              // Try to infer type from URL
              if (req.path.includes('/users/')) {
                targetType = 'user';
              } else if (req.path.includes('/suppliers/')) {
                targetType = 'supplier';
              } else if (req.path.includes('/reviews/')) {
                targetType = 'review';
              } else if (req.path.includes('/reports/')) {
                targetType = 'report';
              }
            }

            await auditLog({
              adminId: req.user.id,
              adminEmail: req.user.email,
              action,
              targetType,
              targetId,
              details: {
                body: req.body,
                query: req.query,
                params: req.params,
              },
              ipAddress: req.ip || req.connection.remoteAddress,
              userAgent: req.get('user-agent'),
            });
          } catch (err) {
            // Error already logged in auditLog function
            // Just silently continue here
          }
        })();
      }

      return originalJson(data);
    };

    next();
  };
}

function filterAuditLogs(entries, filters) {
  return filterNormalizedAuditRecords(entries, filters);
}

/**
 * Get audit logs with optional filtering
 * Supports filtering by adminId, adminEmail, action, targetType, targetId, date range, and limit
 * @param {Object} filters - Filter options
 * @param {string} filters.adminId - Filter by admin user ID
 * @param {string} filters.adminEmail - Filter by admin email
 * @param {string} filters.action - Filter by action type
 * @param {string} filters.targetType - Filter by target type
 * @param {string} filters.targetId - Filter by target ID
 * @param {string} filters.startDate - Filter by start date (ISO string or YYYY-MM-DD)
 * @param {string} filters.endDate - Filter by end date (ISO string or YYYY-MM-DD, inclusive)
 * @param {number} filters.limit - Maximum number of results
 * @param {number} filters.offset - Number of matching entries to skip
 * @returns {Promise<Array>} Filtered audit log entries, sorted newest-first
 */
// skipcq: JS-0067 -- CommonJS module scope prevents these declarations becoming browser globals.
async function getAuditLogs(filters = {}) {
  const { limit = 100, offset = 0 } = filters;

  try {
    const logs = filterAuditLogs(
      await dbUnified.read('audit_logs', { throwOnError: true }),
      filters
    );
    return logs.slice(offset, offset + limit);
  } catch (error) {
    logger.error('Error fetching audit logs:', error.message);
    // Return empty array on error - don't fail the request
    return [];
  }
}

/**
 * One page of audit logs together with how many entries match in total, so a screen can say
 * "showing 1-100 of 342" instead of silently stopping at the first page.
 * @param {Object} filters - As getAuditLogs, plus page (1-based) and limit
 * @returns {Promise<{logs: Array, total: number, page: number, limit: number}>} The page
 */
async function getAuditLogsPage(filters = {}) {
  const limit = Math.min(100, Math.max(1, parseInt(filters.limit, 10) || 100));
  const page = Math.max(1, parseInt(filters.page, 10) || 1);

  try {
    const matches = filterAuditLogs(
      await dbUnified.read('audit_logs', { throwOnError: true }),
      filters
    );
    const offset = (page - 1) * limit;
    return { logs: matches.slice(offset, offset + limit), total: matches.length, page, limit };
  } catch (error) {
    logger.error('Error fetching audit logs:', error.message);
    return { logs: [], total: 0, page, limit, failed: true };
  }
}

/**
 * The actions and target types an admin can filter the audit log by: every one the system can
 * write, plus any that exist in stored entries (older or one-off ones such as the export).
 * @returns {Promise<{actions: string[], targetTypes: string[]}>} Sorted distinct values
 */
async function getAuditFilterOptions() {
  const actions = new Map(Object.values(AUDIT_ACTIONS).map(value => [filterKey(value), value]));
  const targetTypes = new Map();
  const actors = new Map();
  const entries = filterNormalizedAuditRecords(
    await dbUnified.read('audit_logs', { throwOnError: true })
  );
  const knownActions = new Set(actions.keys());
  for (const entry of entries) {
    const keyAction = filterKey(entry.action);
    if (
      keyAction &&
      !knownActions.has(keyAction) &&
      (!actions.has(keyAction) || entry.action.localeCompare(actions.get(keyAction)) < 0)
    ) {
      actions.set(keyAction, entry.action);
    }
    if (entry.targetType) {
      targetTypes.set(filterKey(entry.targetType), filterKey(entry.targetType));
    }
    const key = entry.adminId
      ? `id:${entry.adminId}`
      : entry.adminEmail
        ? `email:${filterKey(entry.adminEmail)}`
        : null;
    if (key && (!actors.has(key) || (!actors.get(key).email && entry.adminEmail))) {
      actors.set(key, { key, id: entry.adminId, email: entry.adminEmail });
    }
  }
  return {
    actions: [...actions.values()].sort(),
    targetTypes: [...targetTypes.values()].sort(),
    actors: [...actors.values()].sort((a, b) => a.key.localeCompare(b.key)),
  };
}

async function getAuditLogDetail(id) {
  const matching = [{ id }, { _id: id }];
  if (/^\d+$/.test(id) && Number.isSafeInteger(Number(id)) && String(Number(id)) === id) {
    matching.push({ id: Number(id) });
  }
  const entries = await dbUnified.find('audit_logs', { $or: matching }, { throwOnError: true });
  const exact = entries.filter(entry => String(entry.id ?? entry._id) === id);
  const candidates = exact.length ? exact : entries;
  if (candidates.length > 1) {
    throw Object.assign(new Error('Audit entry is ambiguous'), { status: 409 });
  }
  return candidates.length ? normalizeAuditRecord(candidates[0], { includeReason: true }) : null;
}

module.exports = {
  auditLog,
  auditMiddleware,
  getAuditLogs,
  getAuditLogsPage,
  filterAuditLogs,
  getAuditFilterOptions,
  getAuditLogDetail,
  auditDateBound,
  AUDIT_ACTIONS,
};
