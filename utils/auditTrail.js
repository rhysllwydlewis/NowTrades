/**
 * Enhanced Audit Trail Utilities
 * Provides comprehensive audit logging with filtering and querying
 */

'use strict';

const dbUnified = require('../db-unified');
const logger = require('./logger');
const {
  normalizeAuditRecord,
  filterNormalizedAuditRecords,
  filterKey,
} = require('./auditRecordView');

/**
 * Create a detailed audit log entry
 * @param {Object} params - Audit log parameters
 * @param {Object} params.actor - Actor information (who performed the action)
 * @param {string} params.actor.id - Actor's user ID
 * @param {string} params.actor.email - Actor's email
 * @param {string} params.actor.role - Actor's role
 * @param {string} params.action - Action type (e.g., 'APPROVE_REVIEW')
 * @param {Object} params.resource - Resource affected by the action
 * @param {string} params.resource.type - Resource type (e.g., 'review', 'user')
 * @param {string} params.resource.id - Resource ID
 * @param {Object} params.changes - Before/after changes (optional)
 * @param {string} params.ipAddress - IP address of the request
 * @param {string} params.userAgent - User agent string
 * @param {Object} params.details - Additional details (optional)
 * @param {Object} [options] - Persistence options
 * @param {boolean} [options.throwOnError=false] - Require a stored audit entry
 * @returns {Promise<Object>} Created audit log entry
 */
async function createAuditLog(params, options = {}) {
  const {
    actor,
    action,
    resource,
    changes = null,
    ipAddress = null,
    userAgent = null,
    details = {},
  } = params;

  // Validate required parameters
  if (!actor || !actor.id || !action || !resource || !resource.type) {
    throw new Error('Missing required audit log parameters');
  }

  const timestamp = new Date().toISOString();
  const logEntry = {
    _id: dbUnified.uid('audit'),
    id: dbUnified.uid('audit'), // For backward compatibility
    actor: {
      id: actor.id,
      email: actor.email || 'unknown',
      role: actor.role || 'unknown',
    },
    action,
    resource: {
      type: resource.type,
      id: resource.id || 'unknown',
    },
    changes: changes || null,
    ipAddress,
    userAgent,
    timestamp,
    createdAt: timestamp,
    details,
  };

  try {
    const saved = await dbUnified.insertOne('audit_logs', logEntry, options);
    if (options.throwOnError && !saved) {
      throw new Error('Audit log was not persisted');
    }

    logger.info('Audit log created', {
      action,
      actorId: actor.id,
      resourceType: resource.type,
      resourceId: resource.id,
    });

    return logEntry;
  } catch (error) {
    logger.error('Failed to create audit log', {
      error: error.message,
      action,
      actorId: actor.id,
    });
    throw error;
  }
}

/**
 * Query audit logs with advanced filtering
 * @param {Object} filters - Query filters
 * @param {string} filters.actorId - Filter by actor ID
 * @param {string} filters.actorEmail - Filter by actor email
 * @param {string} filters.action - Filter by action type
 * @param {string} filters.resourceType - Filter by resource type
 * @param {string} filters.resourceId - Filter by resource ID
 * @param {string} filters.startDate - Start date for time range filter (ISO string)
 * @param {string} filters.endDate - End date for time range filter (ISO string)
 * @param {number} filters.page - Page number (1-based)
 * @param {number} filters.limit - Number of results per page
 * @param {string} filters.sortBy - Sort field (default: 'timestamp')
 * @param {string} filters.sortOrder - Sort order ('asc' or 'desc', default: 'desc')
 * @returns {Promise<Object>} Query results with pagination metadata
 */
async function queryAuditLogs(filters = {}) {
  const {
    actorId,
    actorEmail,
    action,
    resourceType,
    resourceId,
    startDate,
    endDate,
    page = 1,
    limit = 50,
    sortBy = 'timestamp',
    sortOrder = 'desc',
  } = filters;

  try {
    const raw = await dbUnified.read('audit_logs', { throwOnError: true });
    const logs = filterNormalizedAuditRecords(raw, {
      actorId,
      actorEmail,
      action,
      resourceType,
      resourceId,
      startDate,
      endDate,
    });
    // Retain the existing sort selection on safe, normalized fields.
    if (sortBy !== 'timestamp') {
      logs.sort((a, b) => {
        const first = String(a[sortBy] ?? '');
        const second = String(b[sortBy] ?? '');
        return sortOrder === 'asc' ? first.localeCompare(second) : second.localeCompare(first);
      });
    } else if (sortOrder === 'asc') {
      logs.reverse();
    }

    // Pagination
    const total = logs.length;
    const totalPages = Math.ceil(total / limit);
    const offset = (page - 1) * limit;
    const paginatedLogs = logs.slice(offset, offset + limit);

    return {
      success: true,
      data: paginatedLogs,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    logger.error('Failed to query audit logs', {
      error: error.message,
      filters,
    });
    throw error;
  }
}

/**
 * Get a specific audit log entry by ID
 * @param {string} logId - Audit log ID
 * @returns {Promise<Object>} Audit log entry
 */
async function getAuditLogById(logId) {
  try {
    const { getAuditLogDetail } = require('../middleware/audit');
    const log = await getAuditLogDetail(String(logId));

    if (!log) {
      throw new Error('Audit log not found');
    }

    return {
      success: true,
      data: log,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    logger.error('Failed to get audit log', {
      error: error.message,
      logId,
    });
    throw error;
  }
}

/**
 * Get all audit logs for a specific user
 * @param {string} userId - User ID
 * @param {Object} options - Query options
 * @returns {Promise<Object>} User's audit logs
 */
function getUserAuditLogs(userId, options = {}) {
  return queryAuditLogs({
    actorId: userId,
    ...options,
  });
}

/**
 * Get audit statistics
 * @param {Object} filters - Optional filters for statistics
 * @returns {Promise<Object>} Audit statistics
 */
async function getAuditStatistics(filters = {}) {
  try {
    const logs = filterNormalizedAuditRecords(
      await dbUnified.read('audit_logs', { throwOnError: true }),
      filters
    );

    // Group using the same normalized keys as the list filters, across all writer shapes.
    // Individual entries retain the recorded action spelling; statistics have stable keys.
    const actionCounts = new Map();
    const resourceTypeCounts = new Map();
    const actors = new Map();
    const dates = [];

    for (const log of logs) {
      const action = filterKey(log.action);
      if (action) {
        actionCounts.set(action, (actionCounts.get(action) || 0) + 1);
      }
      const resourceType = filterKey(log.targetType);
      if (resourceType) {
        resourceTypeCounts.set(resourceType, (resourceTypeCounts.get(resourceType) || 0) + 1);
      }
      if (log.adminId) {
        const actor = actors.get(log.adminId) || {
          actorId: log.adminId,
          actorEmail: null,
          count: 0,
        };
        actor.count += 1;
        actor.actorEmail ||= log.adminEmail;
        actors.set(log.adminId, actor);
      }
      if (log.timestamp) {
        dates.push(log.timestamp);
      }
    }

    const topActors = [...actors.values()]
      .sort((a, b) => b.count - a.count || a.actorId.localeCompare(b.actorId))
      .slice(0, 10);

    return {
      success: true,
      data: {
        totalLogs: logs.length,
        actionCounts: Object.fromEntries(actionCounts),
        resourceTypeCounts: Object.fromEntries(resourceTypeCounts),
        topActors,
        dateRange: {
          earliest: dates.length ? dates[dates.length - 1] : null,
          latest: dates.length ? dates[0] : null,
        },
      },
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    logger.error('Failed to get audit statistics', {
      error: error.message,
      filters,
    });
    throw error;
  }
}

/**
 * Format audit log entry for display
 * @param {Object} log - Audit log entry
 * @returns {Object} Formatted audit log
 */
function formatAuditLog(log) {
  return normalizeAuditRecord(log);
}

/**
 * Express middleware to automatically create audit logs
 * @param {string} action - Action type
 * @param {Function} getResourceInfo - Function to extract resource info from request
 * @returns {Function} Express middleware
 */
function auditMiddleware(action, getResourceInfo) {
  return (req, res, next) => {
    // Store original res.json to intercept response
    const originalJson = res.json.bind(res);

    res.json = function (data) {
      // Only log successful responses
      if (res.statusCode >= 200 && res.statusCode < 300) {
        // Create audit log asynchronously (fire and forget)
        (async () => {
          try {
            let resourceInfo = {
              type: 'unknown',
              id: 'unknown',
            };

            if (getResourceInfo) {
              resourceInfo = getResourceInfo(req, data);
            } else if (req.params.id) {
              resourceInfo.id = req.params.id;
              // Infer resource type from URL
              if (req.path.includes('/users/')) {
                resourceInfo.type = 'user';
              } else if (req.path.includes('/suppliers/')) {
                resourceInfo.type = 'supplier';
              } else if (req.path.includes('/packages/')) {
                resourceInfo.type = 'package';
              } else if (req.path.includes('/reviews/')) {
                resourceInfo.type = 'review';
              }
            }

            await createAuditLog({
              actor: {
                id: req.user.id,
                email: req.user.email,
                role: req.user.role,
              },
              action,
              resource: resourceInfo,
              changes: req.body.changes || null,
              ipAddress: req.ip || req.connection?.remoteAddress,
              userAgent: req.get('user-agent'),
              details: {
                body: req.body,
                query: req.query,
                params: req.params,
              },
            });
          } catch (error) {
            logger.error('Audit middleware error', {
              error: error.message,
              action,
            });
          }
        })();
      }

      return originalJson(data);
    };

    next();
  };
}

module.exports = {
  createAuditLog,
  queryAuditLogs,
  getAuditLogById,
  getUserAuditLogs,
  getAuditStatistics,
  formatAuditLog,
  auditMiddleware,
};
