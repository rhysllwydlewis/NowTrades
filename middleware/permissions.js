/**
 * Role-Based Access Control (RBAC) Permissions Middleware
 * Implements granular permission checking with caching for performance
 */

'use strict';

const dbUnified = require('../db-unified');
const logger = require('../utils/logger');

// Owner email (cannot be demoted)
const { isOwnerAccount } = require('./domain-admin');
const { accountWriteProof, protectedAccountReason } = require('../utils/adminAccountSafety');
const { commitAuditedChange } = require('../services/adminAuditedChange.service');
const { createAuditLog } = require('../utils/auditTrail');
const { dropLiveSessions } = require('../utils/accountRestriction');

/**
 * Permission definitions
 * Organized by resource type for clarity
 */
const PERMISSIONS = {
  // User Permissions
  USERS_READ: 'admin:users:read',
  USERS_CREATE: 'admin:users:create',
  USERS_UPDATE: 'admin:users:update',
  USERS_DELETE: 'admin:users:delete',
  USERS_BAN: 'admin:users:ban',
  USERS_GRANT_ADMIN: 'admin:users:grant-admin',
  USERS_REVOKE_ADMIN: 'admin:users:revoke-admin',

  // Supplier Permissions
  SUPPLIERS_READ: 'admin:suppliers:read',
  SUPPLIERS_UPDATE: 'admin:suppliers:update',
  SUPPLIERS_DELETE: 'admin:suppliers:delete',
  SUPPLIERS_VERIFY: 'admin:suppliers:verify',

  // Package Permissions
  PACKAGES_READ: 'admin:packages:read',
  PACKAGES_UPDATE: 'admin:packages:update',
  PACKAGES_DELETE: 'admin:packages:delete',
  PACKAGES_FEATURE: 'admin:packages:feature',

  // Review Permissions
  REVIEWS_READ: 'admin:reviews:read',
  REVIEWS_APPROVE: 'admin:reviews:approve',
  REVIEWS_REJECT: 'admin:reviews:reject',

  // Photo Permissions
  PHOTOS_READ: 'admin:photos:read',
  PHOTOS_APPROVE: 'admin:photos:approve',
  PHOTOS_REJECT: 'admin:photos:reject',

  // System Permissions
  SYSTEM_AUDIT_LOG: 'admin:system:audit-log',
  SYSTEM_HEALTH: 'admin:system:health',
  SYSTEM_METRICS: 'admin:system:metrics',

  // Audit Permissions
  AUDIT_READ: 'admin:audit:read',

  // SEO Insights Permissions
  SEO_DASHBOARD_VIEW: 'admin:seo:view',
  SEO_DASHBOARD_MANAGE: 'admin:seo:manage',
};

// These powers cannot be delegated through administrator roles or custom grants.
const OWNER_ONLY_PERMISSIONS = new Set([
  PERMISSIONS.USERS_GRANT_ADMIN,
  PERMISSIONS.USERS_REVOKE_ADMIN,
]);

/**
 * Role definitions with their associated permissions
 */
const ROLES = {
  owner: {
    name: 'Owner',
    description: 'Platform owner with all permissions',
    permissions: Object.values(PERMISSIONS), // All permissions
    canBeRevoked: false,
  },
  admin: {
    name: 'Administrator',
    description: 'Full operational access; only the owner manages administrative privileges',
    permissions: Object.values(PERMISSIONS).filter(
      permission => !OWNER_ONLY_PERMISSIONS.has(permission)
    ),
    canBeRevoked: true,
  },
  moderator: {
    name: 'Moderator',
    description: 'Content moderation and review management',
    permissions: [
      PERMISSIONS.REVIEWS_READ,
      PERMISSIONS.REVIEWS_APPROVE,
      PERMISSIONS.REVIEWS_REJECT,
      PERMISSIONS.PHOTOS_READ,
      PERMISSIONS.PHOTOS_APPROVE,
      PERMISSIONS.PHOTOS_REJECT,
      PERMISSIONS.SUPPLIERS_READ,
      PERMISSIONS.PACKAGES_READ,
    ],
    canBeRevoked: true,
  },
  support: {
    name: 'Support',
    description: 'User support and read-only access',
    permissions: [PERMISSIONS.USERS_READ, PERMISSIONS.AUDIT_READ],
    canBeRevoked: true,
  },
};

/**
 * Permission cache to improve performance
 * Cache user permissions to avoid repeated database lookups
 */
class PermissionCache {
  constructor(ttlMs = 300000) {
    // 5 minutes default TTL
    this.cache = new Map();
    this.ttl = ttlMs;
  }

  get(userId, signature) {
    const entry = this.cache.get(userId);
    if (!entry || entry.signature !== signature) {
      return null;
    }

    // Check if expired
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(userId);
      return null;
    }

    return entry.permissions;
  }

  set(userId, permissions, signature) {
    this.cache.set(userId, {
      signature,
      permissions,
      expiresAt: Date.now() + this.ttl,
    });
  }

  clear(userId) {
    if (userId) {
      this.cache.delete(userId);
    } else {
      this.cache.clear();
    }
  }

  getStats() {
    return {
      size: this.cache.size,
      ttl: this.ttl,
    };
  }
}

// Global cache instance
const permissionCache = new PermissionCache();

/**
 * Get all permissions for a user based on their role and custom grants
 * @param {Object} user - User object with role and customPermissions
 * @returns {Set<string>} Set of permission strings
 */
function getUserPermissions(user) {
  if (!user) {
    return new Set();
  }

  // Invalidate immediately when role, owner status or grants change.
  const isOwner = isOwnerAccount(user);
  if (!isOwner && user.role === 'owner') {
    return new Set();
  }
  const effectiveRole = isOwner ? 'owner' : user.role === 'owner' ? 'unknown' : user.role;
  const signature = JSON.stringify([effectiveRole, user.customPermissions]);
  const cached = user.id && permissionCache.get(user.id, signature);
  if (cached) {
    return new Set(cached);
  }

  const permissions = new Set();
  const roleConfig = ROLES[effectiveRole];

  if (roleConfig) {
    roleConfig.permissions.forEach(p => permissions.add(p));
  }

  // Add custom user-specific permissions
  if (Array.isArray(user.customPermissions)) {
    user.customPermissions.forEach(permission => {
      if (isOwner || !OWNER_ONLY_PERMISSIONS.has(permission)) {
        permissions.add(permission);
      }
    });
  }

  // Cache the result
  const permissionsArray = Array.from(permissions);
  if (user.id) {
    permissionCache.set(user.id, permissionsArray, signature);
  }

  return permissions;
}

/**
 * Check if a user has a specific permission
 * @param {Object} user - User object
 * @param {string} permission - Permission to check
 * @returns {boolean} True if user has the permission
 */
function hasPermission(user, permission) {
  if (!user) {
    return false;
  }

  // Owner always has all permissions
  const isOwner = isOwnerAccount(user);
  if (isOwner) {
    return true;
  }

  const userPermissions = getUserPermissions(user);
  return userPermissions.has(permission);
}

/**
 * Check if a user has any of the specified permissions
 * @param {Object} user - User object
 * @param {string[]} permissions - Array of permissions to check
 * @returns {boolean} True if user has at least one permission
 */
function hasAnyPermission(user, permissions) {
  if (!user || !Array.isArray(permissions)) {
    return false;
  }

  // Owner always has all permissions
  const isOwner = isOwnerAccount(user);
  if (isOwner) {
    return true;
  }

  const userPermissions = getUserPermissions(user);
  return permissions.some(p => userPermissions.has(p));
}

/**
 * Check if a user has all of the specified permissions
 * @param {Object} user - User object
 * @param {string[]} permissions - Array of permissions to check
 * @returns {boolean} True if user has all permissions
 */
function hasAllPermissions(user, permissions) {
  if (!user || !Array.isArray(permissions)) {
    return false;
  }

  // Owner always has all permissions
  const isOwner = isOwnerAccount(user);
  if (isOwner) {
    return true;
  }

  const userPermissions = getUserPermissions(user);
  return permissions.every(p => userPermissions.has(p));
}

/**
 * Express middleware to require a specific permission
 * @param {string} permission - Required permission
 * @returns {Function} Express middleware
 */
function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
        code: 'AUTHENTICATION_REQUIRED',
        timestamp: new Date().toISOString(),
      });
    }

    if (!hasPermission(req.user, permission)) {
      logger.warn('Permission denied', {
        userId: req.user.id,
        userEmail: req.user.email,
        requiredPermission: permission,
        path: req.path,
      });

      return res.status(403).json({
        success: false,
        error: 'Permission denied',
        code: 'PERMISSION_DENIED',
        requiredPermission: permission,
        timestamp: new Date().toISOString(),
      });
    }

    next();
  };
}

/**
 * Express middleware to require any of the specified permissions
 * @param {string[]} permissions - Array of permissions (user needs at least one)
 * @returns {Function} Express middleware
 */
function requireAnyPermission(permissions) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
        code: 'AUTHENTICATION_REQUIRED',
        timestamp: new Date().toISOString(),
      });
    }

    if (!hasAnyPermission(req.user, permissions)) {
      logger.warn('Permission denied (any)', {
        userId: req.user.id,
        userEmail: req.user.email,
        requiredPermissions: permissions,
        path: req.path,
      });

      return res.status(403).json({
        success: false,
        error: 'Permission denied',
        code: 'PERMISSION_DENIED',
        requiredPermissions: permissions,
        timestamp: new Date().toISOString(),
      });
    }

    next();
  };
}

/**
 * Express middleware to require all of the specified permissions
 * @param {string[]} permissions - Array of permissions (user needs all)
 * @returns {Function} Express middleware
 */
function requireAllPermissions(permissions) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
        code: 'AUTHENTICATION_REQUIRED',
        timestamp: new Date().toISOString(),
      });
    }

    if (!hasAllPermissions(req.user, permissions)) {
      logger.warn('Permission denied (all)', {
        userId: req.user.id,
        userEmail: req.user.email,
        requiredPermissions: permissions,
        path: req.path,
      });

      return res.status(403).json({
        success: false,
        error: 'Permission denied',
        code: 'PERMISSION_DENIED',
        requiredPermissions: permissions,
        timestamp: new Date().toISOString(),
      });
    }

    next();
  };
}

/** The route also verifies the signed owner's current session. This store-level
 * check prevents direct utility use from bypassing the owner-only policy. */
async function mutateCustomPermission(userId, permission, actorId, grant, context = {}) {
  const actor = await dbUnified.findOne('users', { id: actorId }, { throwOnError: true });
  if (!actor || actor.id !== actorId || actor.verified !== true || !isOwnerAccount(actor)) {
    const error = new Error('Only the account owner can manage custom permissions');
    error.status = 403;
    throw error;
  }
  if (typeof permission !== 'string' || !Object.values(PERMISSIONS).includes(permission)) {
    const error = new Error('Unknown permission');
    error.status = 400;
    throw error;
  }
  if (grant && OWNER_ONLY_PERMISSIONS.has(permission)) {
    const error = new Error('Owner-only permissions cannot be delegated');
    error.status = 403;
    throw error;
  }

  const user = await dbUnified.findOne('users', { id: userId }, { throwOnError: true });
  if (!user) {
    const error = new Error('User not found');
    error.status = 404;
    throw error;
  }
  if (['owner', 'self'].includes(protectedAccountReason(user, actor))) {
    const error = new Error('The owner account cannot be modified');
    error.status = 403;
    throw error;
  }

  const existing = Array.isArray(user.customPermissions) ? user.customPermissions : [];
  const nextPermissions = grant
    ? [...new Set([...existing, permission])]
    : existing.filter(value => value !== permission);
  if (
    nextPermissions.length === existing.length &&
    nextPermissions.every((value, index) => existing[index] === value)
  ) {
    return { ...user, customPermissions: [...existing] };
  }

  const revision = user.customPermissionsRevision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
    const error = new Error('Permission state needs administrative review');
    error.status = 409;
    throw error;
  }
  const now = new Date().toISOString();
  const changes = {
    customPermissions: nextPermissions,
    customPermissionsRevision: revision + 1,
    accessChangedAt: now,
    updatedAt: now,
  };
  const changed = await commitAuditedChange(
    async () =>
      (await dbUnified.updateOne(
        'users',
        accountWriteProof(user, ['customPermissionsRevision', 'accessChangedAt']),
        { $set: changes },
        { throwOnError: true }
      )) === true,
    () =>
      createAuditLog(
        {
          actor: { id: actor.id, email: actor.email, role: actor.role },
          action: grant ? 'PERMISSION_GRANTED' : 'PERMISSION_REVOKED',
          resource: { type: 'user', id: user.id },
          changes: { permission },
          details: { permission },
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
        { throwOnError: true }
      )
  );
  if (changed !== true) {
    const error = new Error(
      'Account permissions changed or could not be saved. Refresh and retry.'
    );
    error.status = 409;
    throw error;
  }
  permissionCache.clear(userId);
  dropLiveSessions(userId);
  return { ...user, ...changes };
}

/** Grant/revoke an ordinary explicitly named permission, never ownership. */
function grantPermission(userId, permission, actorId, context) {
  return mutateCustomPermission(userId, permission, actorId, true, context);
}

function revokePermission(userId, permission, actorId, context) {
  return mutateCustomPermission(userId, permission, actorId, false, context);
}

/**
 * Clear permission cache (useful for testing or after bulk updates)
 * @param {string} userId - Optional user ID to clear specific user's cache
 */
function clearPermissionCache(userId) {
  permissionCache.clear(userId);
}

/**
 * Get permission cache statistics
 * @returns {Object} Cache stats
 */
function getPermissionCacheStats() {
  return permissionCache.getStats();
}

module.exports = {
  PERMISSIONS,
  ROLES,
  getUserPermissions,
  hasPermission,
  hasAnyPermission,
  hasAllPermissions,
  requirePermission,
  requireAnyPermission,
  requireAllPermissions,
  grantPermission,
  revokePermission,
  clearPermissionCache,
  getPermissionCacheStats,
};
