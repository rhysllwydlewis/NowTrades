/**
 * User Service
 * Handles user management operations
 */

'use strict';

const bcrypt = require('bcryptjs');
const { stripUserCredentials } = require('../utils/userCredentialProjection');
const { NotFoundError, ValidationError, AuthorizationError } = require('../errors');
const { passwordOk } = require('../middleware/validation');
const logger = require('../utils/logger');
const { paginationHelper } = require('../utils/database');

class UserService {
  constructor(dbUnified, uid) {
    this.db = dbUnified;
    this.uid = uid;
  }

  /**
   * Get user by ID
   * @param {string} id - User ID
   * @returns {Promise<Object>} - User data (sanitized)
   */
  async getUserById(id) {
    const users = await this.db.read('users');
    const user = users.find(u => u.id === id);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    return stripUserCredentials(user);
  }

  /**
   * Get user by email
   * @param {string} email - User email
   * @returns {Promise<Object>} - User data (sanitized)
   */
  async getUserByEmail(email) {
    const users = await this.db.read('users');
    const user = users.find(u => u.email.toLowerCase() === String(email).toLowerCase());

    if (!user) {
      throw new NotFoundError('User not found');
    }

    return stripUserCredentials(user);
  }

  /**
   * Update user profile
   * @param {string} id - User ID
   * @param {Object} updates - Profile updates
   * @param {string} requestUserId - ID of user making the request
   * @param {string} requestUserRole - Role of user making the request
   * @returns {Promise<Object>} - Updated user
   */
  async updateUser(id, updates, requestUserId, requestUserRole) {
    const user = await this.db.findOne('users', { id });

    if (!user) {
      throw new NotFoundError('User not found');
    }

    // Authorization check
    if (requestUserRole !== 'admin' && requestUserId !== id) {
      throw new AuthorizationError('You do not have permission to update this user');
    }

    // Allowed fields for regular users
    const allowedFields = [
      'firstName',
      'lastName',
      'name',
      'location',
      'postcode',
      'company',
      'jobTitle',
      'website',
      'socials',
      'avatarUrl',
      'notify_account',
      'notify_marketing',
    ];

    // Admins can update role
    if (requestUserRole === 'admin') {
      allowedFields.push('role', 'verified', 'isPro');
    }

    // Build the $set payload from allowed fields
    const setFields = {};
    allowedFields.forEach(field => {
      if (updates[field] !== undefined) {
        setFields[field] = updates[field];
      }
    });

    // Update full name if firstName/lastName changed
    if (updates.firstName || updates.lastName) {
      setFields.name =
        `${updates.firstName || user.firstName || ''} ${updates.lastName || user.lastName || ''}`.trim();
    }

    setFields.updatedAt = new Date().toISOString();
    await this.db.updateOne('users', { id }, { $set: setFields });

    logger.info(`User updated: ${id} by ${requestUserId}`);

    return stripUserCredentials({ ...user, ...setFields });
  }

  /**
   * Change user password
   * @param {string} userId - User ID
   * @param {string} currentPassword - Current password
   * @param {string} newPassword - New password
   * @returns {Promise<void>}
   */
  async changePassword(userId, currentPassword, newPassword) {
    if (!currentPassword || !newPassword) {
      throw new ValidationError('Current and new passwords are required');
    }

    if (!passwordOk(newPassword)) {
      throw new ValidationError('Weak password');
    }

    const user = await this.db.findOne('users', { id: userId });

    if (!user) {
      throw new NotFoundError('User not found');
    }

    // Verify current password
    const isValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isValid) {
      throw new ValidationError('Current password is incorrect');
    }

    // Update password
    const newHash = await bcrypt.hash(newPassword, 10);
    await this.db.updateOne(
      'users',
      { id: userId },
      { $set: { passwordHash: newHash, updatedAt: new Date().toISOString() } }
    );

    logger.info(`Password changed for user ${userId}`);
  }

  /**
   * List users with filters and pagination
   * @param {Object} filters - Search filters
   * @param {string} requestUserRole - Role of user making the request
   * @returns {Promise<Object>} - User list and pagination
   */
  async listUsers(filters, requestUserRole) {
    // Only admins can list all users
    if (requestUserRole !== 'admin') {
      throw new AuthorizationError('Admin access required');
    }

    const criteria = filters ?? {};
    let users = await this.db.read('users');

    // Apply filters
    if (criteria.role) {
      users = users.filter(u => u.role === criteria.role);
    }

    if (criteria.verified !== undefined) {
      users = users.filter(u => u.verified === criteria.verified);
    }

    if (criteria.search) {
      const searchTerm = criteria.search.toLowerCase();
      users = users.filter(
        u =>
          u.email.toLowerCase().includes(searchTerm) ||
          (u.name && u.name.toLowerCase().includes(searchTerm)) ||
          (u.company && u.company.toLowerCase().includes(searchTerm))
      );
    }

    // Sort
    users.sort((a, b) => {
      const aDate = new Date(a.createdAt);
      const bDate = new Date(b.createdAt);
      return bDate - aDate;
    });

    // Pagination
    const { skip, limit, page } = paginationHelper(criteria.page, criteria.limit);
    const total = users.length;
    const paginatedUsers = users.slice(skip, skip + limit).map(stripUserCredentials);

    return {
      users: paginatedUsers,
      total,
      page,
      pages: Math.ceil(total / limit),
      limit,
    };
  }

  /**
   * Update user preferences
   * @param {string} userId - User ID
   * @param {Object} preferences - Preferences to update
   * @returns {Promise<Object>} - Updated user
   */
  async updatePreferences(userId, preferences) {
    const user = await this.db.findOne('users', { id: userId });

    if (!user) {
      throw new NotFoundError('User not found');
    }

    // Build preference update set
    const setFields = {};
    if (preferences.notify_account !== undefined) {
      setFields.notify_account = Boolean(preferences.notify_account);
    }
    if (preferences.notify_marketing !== undefined) {
      setFields.notify_marketing = Boolean(preferences.notify_marketing);
      setFields.marketingOptIn = Boolean(preferences.notify_marketing); // Keep legacy field in sync
    }

    setFields.updatedAt = new Date().toISOString();
    await this.db.updateOne('users', { id: userId }, { $set: setFields });

    logger.info(`Preferences updated for user ${userId}`);

    return stripUserCredentials({ ...user, ...setFields });
  }
}

module.exports = UserService;
