/**
 * Notification Service
 * Handles creation, retrieval, and management of user notifications
 * Integrates with WebSocket for real-time delivery
 */

'use strict';

const crypto = require('crypto');
const { NOTIFICATION_TYPES, NOTIFICATION_PRIORITIES } = require('../models/index');
const { safeActionUrl } = require('../utils/safeActionUrl');

// Use crypto.randomUUID() instead of uuid package
const uuidv4 = () => crypto.randomUUID();
const notificationIdForMessage = (messageId, recipientUserId) =>
  `message-${crypto
    .createHash('sha256')
    .update(`${messageId}:${recipientUserId}`)
    .digest('hex')
    .slice(0, 32)}`;

const VALID_TYPES = new Set(NOTIFICATION_TYPES);
const VALID_PRIORITIES = new Set(NOTIFICATION_PRIORITIES);
const NotificationType = Object.freeze({
  MESSAGE: 'message',
  BOOKING: 'booking',
  PAYMENT: 'payment',
  REVIEW: 'review',
  SYSTEM: 'system',
  TICKET: 'ticket',
});
const NotificationPriority = Object.freeze({
  NORMAL: 'normal',
  HIGH: 'high',
});
// Early community alerts used "read"; an explicit modern flag is authoritative.
// Keep filtering, badge counts and bulk actions consistent without rewriting history.
function readState(isRead) {
  return { $or: [{ isRead }, { isRead: { $exists: false }, read: isRead ? true : { $ne: true } }] };
}

// Older ticket alerts predate category tagging; only the staff ticket destination belongs here.
const legacyStaffTicket = { category: null, type: 'ticket', actionUrl: '/admin-tickets' };

function categoryConditions({ adminOnly = false, excludeCategories } = {}) {
  if (adminOnly) {
    return [{ $or: [{ category: 'admin' }, legacyStaffTicket] }];
  }
  if (!Array.isArray(excludeCategories) || !excludeCategories.length) {
    return [];
  }
  return [
    { category: { $nin: excludeCategories } },
    ...(excludeCategories.includes('admin') ? [{ $nor: [legacyStaffTicket] }] : []),
  ];
}

const categoryScope = options => Object.assign({}, ...categoryConditions(options));

/**
 * Validate notification payload against shared schema enums.
 * Throws a descriptive Error if `type` or `priority` would be rejected by the
 * Mongo `$jsonSchema` validator — surfaces drift as a JS-level error at call
 * time instead of an opaque Mongo insert failure.
 *
 * @param {Object} data
 * @private
 */
function _assertValidEnums(data) {
  if (data.type !== undefined && data.type !== null && !VALID_TYPES.has(data.type)) {
    throw new Error(
      `NotificationService: invalid type "${data.type}". Must be one of: ${NOTIFICATION_TYPES.join(', ')}`
    );
  }
  if (
    data.priority !== undefined &&
    data.priority !== null &&
    !VALID_PRIORITIES.has(data.priority)
  ) {
    throw new Error(
      `NotificationService: invalid priority "${data.priority}". Must be one of: ${NOTIFICATION_PRIORITIES.join(', ')}`
    );
  }
}

class NotificationService {
  constructor(db, websocketServer) {
    this.db = db;
    this.websocketServer = websocketServer;
    this.collection = db.collection('notifications');
  }

  /**
   * Create a new notification
   * @param {Object} data - Notification data
   * @returns {Promise<Object>} Created notification
   */
  async create(data) {
    _assertValidEnums(data);
    const notification = {
      id: data.id || uuidv4(),
      userId: data.userId,
      type: data.type || NotificationType.SYSTEM,
      title: data.title,
      message: data.message,
      actionUrl: safeActionUrl(data.actionUrl),
      actionText: data.actionText || null,
      icon: data.icon || this._getDefaultIcon(data.type),
      priority: data.priority || NotificationPriority.NORMAL,
      category: data.category || null,
      metadata: data.metadata || {},
      isRead: false,
      readAt: null,
      isDismissed: false,
      dismissedAt: null,
      expiresAt: data.expiresAt || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    try {
      await this.collection.insertOne(notification);
    } catch (error) {
      if (data.id && (error?.code === 11000 || /duplicate key/i.test(error?.message || ''))) {
        const existing = await this.collection.findOne({ id: data.id });
        if (existing) {
          return existing;
        }
      }
      throw error;
    }

    // Send real-time notification if WebSocket is available and user is online
    if (
      notification.category !== 'admin' &&
      this.websocketServer &&
      this.websocketServer.isUserOnline(data.userId)
    ) {
      this.websocketServer.sendNotification(data.userId, {
        ...notification,
        _realtime: true,
      });
    }

    return notification;
  }

  /**
   * Create multiple notifications (batch)
   * @param {Array<Object>} notifications - Array of notification data
   * @returns {Promise<Array>} Created notifications
   */
  async createBatch(notifications) {
    notifications.forEach(_assertValidEnums);
    const notificationsToInsert = notifications.map(data => ({
      id: uuidv4(),
      userId: data.userId,
      type: data.type || NotificationType.SYSTEM,
      title: data.title,
      message: data.message,
      actionUrl: safeActionUrl(data.actionUrl),
      actionText: data.actionText || null,
      icon: data.icon || this._getDefaultIcon(data.type),
      priority: data.priority || NotificationPriority.NORMAL,
      category: data.category || null,
      metadata: data.metadata || {},
      isRead: false,
      readAt: null,
      isDismissed: false,
      dismissedAt: null,
      expiresAt: data.expiresAt || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }));

    await this.collection.insertMany(notificationsToInsert);

    // Send real-time notifications
    if (this.websocketServer) {
      for (const notification of notificationsToInsert) {
        if (
          notification.category !== 'admin' &&
          this.websocketServer.isUserOnline(notification.userId)
        ) {
          this.websocketServer.sendNotification(notification.userId, {
            ...notification,
            _realtime: true,
          });
        }
      }
    }

    return notificationsToInsert;
  }

  /**
   * Get notifications for a user
   * @param {string} userId - User ID
   * @param {Object} options - Query options
   * @returns {Promise<Object>} Notifications and metadata
   */
  async getForUser(userId, options = {}) {
    const {
      limit = 50,
      skip = 0,
      unreadOnly = false,
      readOnly = false,
      type = null,
      priority = null,
    } = options;

    const conditions = [
      { userId },
      { isDismissed: { $ne: true } },
      { $or: this._buildExpiryFilter() },
    ];

    if (unreadOnly) {
      conditions.push(readState(false));
    } else if (readOnly) {
      conditions.push(readState(true));
    }

    if (type) {
      conditions.push({ type });
    }

    if (priority) {
      conditions.push({ priority });
    }

    conditions.push(...categoryConditions(options));

    const query = { $and: conditions };

    const unreadQuery = {
      $and: [
        { userId },
        { isDismissed: { $ne: true } },
        readState(false),
        { $or: this._buildExpiryFilter() },
        ...categoryConditions(options),
      ],
    };

    const [notifications, total, unreadCount] = await Promise.all([
      this.collection.find(query).sort({ createdAt: -1, id: -1 }).skip(skip).limit(limit).toArray(),
      this.collection.countDocuments(query),
      this.collection.countDocuments(unreadQuery),
    ]);

    return {
      notifications: notifications.map(item =>
        item.isRead === undefined ? { ...item, isRead: item.read === true } : item
      ),
      pagination: {
        total,
        limit,
        skip,
        hasMore: total > skip + limit,
      },
      unreadCount,
    };
  }

  /**
   * Mark notification as read
   * @param {string} notificationId - Notification ID
   * @param {string} userId - User ID (for verification)
   * @returns {Promise<boolean>} Success status
   */
  async markAsRead(notificationId, userId, options = {}) {
    const scope = {
      id: notificationId,
      userId,
      ...categoryScope(options),
      isDismissed: { $ne: true },
    };
    const live = { $or: this._buildExpiryFilter() };
    const result = await this.collection.updateOne(
      { ...scope, $and: [live, readState(false)] },
      {
        $set: {
          isRead: true,
          readAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      }
    );

    if (result.modifiedCount > 0) {
      return true;
    }
    // Retrying a successful read must not replace the original read timestamp.
    return Boolean(await this.collection.findOne({ ...scope, $and: [live, readState(true)] }));
  }

  /**
   * Mark all notifications as read for a user
   * @param {string} userId - User ID
   * @returns {Promise<number>} Number of notifications marked as read
   */
  async markAllAsRead(userId, options = {}) {
    const result = await this.collection.updateMany(
      {
        userId,
        ...categoryScope(options),
        isDismissed: { $ne: true },
        $and: [readState(false), { $or: this._buildExpiryFilter() }],
      },
      {
        $set: {
          isRead: true,
          readAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      }
    );

    return result.modifiedCount;
  }

  /**
   * Dismiss notification
   * @param {string} notificationId - Notification ID
   * @param {string} userId - User ID (for verification)
   * @returns {Promise<boolean>} Success status
   */
  async dismiss(notificationId, userId, options = {}) {
    const result = await this.collection.updateOne(
      { id: notificationId, userId, ...categoryScope(options) },
      {
        $set: {
          isDismissed: true,
          dismissedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      }
    );

    return result.modifiedCount > 0;
  }

  /**
   * Delete notification
   * @param {string} notificationId - Notification ID
   * @param {string} userId - User ID (for verification)
   * @returns {Promise<boolean>} Success status
   */
  async delete(notificationId, userId, options = {}) {
    const result = await this.collection.deleteOne({
      id: notificationId,
      userId,
      ...categoryScope(options),
    });

    return result.deletedCount > 0;
  }

  /**
   * Delete all notifications for a user
   * @param {string} userId - User ID
   * @returns {Promise<number>} Number of notifications deleted
   */
  async deleteAll(userId, options = {}) {
    const result = await this.collection.deleteMany({ userId, ...categoryScope(options) });
    return result.deletedCount;
  }

  /**
   * Get unread count for a user
   * @param {string} userId - User ID
   * @returns {Promise<number>} Unread count
   */
  async getUnreadCount(userId, options = {}) {
    return await this.collection.countDocuments({
      $and: [
        { userId },
        readState(false),
        { isDismissed: { $ne: true } },
        { $or: this._buildExpiryFilter() },
        ...categoryConditions(options),
      ],
    });
  }

  /**
   * Clean up expired notifications
   * @returns {Promise<number>} Number of notifications deleted
   */
  async cleanupExpired() {
    const now = new Date().toISOString();
    const result = await this.collection.deleteMany({
      expiresAt: { $lte: now },
    });

    return result.deletedCount;
  }

  /**
   * Clean up old notifications that have no explicit expiresAt.
   * Read notifications are pruned after readRetentionDays; unread ones
   * (which nothing else clears) are pruned after maxAgeDays so the
   * collection can't grow forever from fire-and-forget senders like
   * notifyAdmins that never set expiresAt.
   * @param {Object} [options]
   * @param {number} [options.readRetentionDays=30]
   * @param {number} [options.maxAgeDays=180]
   * @returns {Promise<number>} Number of notifications deleted
   */
  async cleanupStale({ readRetentionDays = 30, maxAgeDays = 180 } = {}) {
    const readCutoff = new Date(Date.now() - readRetentionDays * 86400000).toISOString();
    const ageCutoff = new Date(Date.now() - maxAgeDays * 86400000).toISOString();

    const result = await this.collection.deleteMany({
      $or: [
        { isRead: true, readAt: { $ne: null, $lte: readCutoff } },
        { createdAt: { $lte: ageCutoff } },
      ],
    });

    return result.deletedCount;
  }

  /**
   * Build the expiry filter used to exclude expired notifications
   * @private
   */
  _buildExpiryFilter() {
    const now = new Date().toISOString();
    return [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }];
  }

  /**
   * Get default icon for notification type
   * @private
   */
  _getDefaultIcon(type) {
    const icons = {
      message: '💬',
      booking: '📅',
      payment: '💳',
      review: '⭐',
      system: 'ℹ️',
      marketing: '📢',
      reminder: '⏰',
      approval: '✅',
      update: '🔔',
      ticket: '🎫',
    };

    return icons[type] || '🔔';
  }

  /**
   * Create notification for new message
   */
  async notifyNewMessage(
    recipientUserId,
    senderName,
    threadId,
    messagePreview = null,
    { messageId = null } = {}
  ) {
    const messageText = messagePreview
      ? `${senderName}: ${messagePreview}`
      : `${senderName} sent you a message`;

    return await this.create({
      ...(messageId ? { id: notificationIdForMessage(messageId, recipientUserId) } : {}),
      userId: recipientUserId,
      type: NotificationType.MESSAGE,
      title: 'New Message',
      message: messageText,
      actionUrl: `/messenger/?conversation=${threadId}`,
      actionText: 'View Message',
      priority: NotificationPriority.HIGH,
      metadata: {
        threadId,
        senderName,
        messagePreview: messagePreview || '',
        ...(messageId ? { messageId: String(messageId) } : {}),
      },
    });
  }

  /**
   * Create notification for booking update
   */
  async notifyBookingUpdate(userId, supplierName, status) {
    return await this.create({
      userId,
      type: NotificationType.BOOKING,
      title: 'Booking Update',
      message: `${supplierName} has ${status} your booking`,
      actionUrl: '/plan',
      actionText: 'View Details',
      priority: NotificationPriority.HIGH,
    });
  }

  /**
   * Create notification for payment
   */
  async notifyPayment(userId, amount, description) {
    return await this.create({
      userId,
      type: NotificationType.PAYMENT,
      title: 'Payment Processed',
      message: `Payment of £${amount} for ${description}`,
      actionUrl: '/settings/billing',
      actionText: 'View Receipt',
      priority: NotificationPriority.NORMAL,
    });
  }

  /**
   * Create notification for new review
   */
  async notifyNewReview(supplierUserId, customerName, rating) {
    // Clamp rating to valid range (1–5) to prevent resource exhaustion
    const safeRating = Math.min(5, Math.max(1, Math.floor(Number(rating) || 1)));
    const stars = '★'.repeat(safeRating) + '☆'.repeat(5 - safeRating);
    return await this.create({
      userId: supplierUserId,
      type: NotificationType.REVIEW,
      title: '🌟 New Review!',
      message: `${customerName} left a ${safeRating}-star review on your profile. ${stars}`,
      actionUrl: '/dashboard/supplier#reviews',
      actionText: 'View Reviews',
      priority: NotificationPriority.NORMAL,
      icon: '🌟',
      metadata: { customerName, rating: safeRating },
    });
  }

  /**
   * Create system notification
   */
  async notifySystem(userId, title, message, actionUrl = null) {
    return await this.create({
      userId,
      type: NotificationType.SYSTEM,
      title,
      message,
      actionUrl,
      actionText: actionUrl ? 'View Details' : null,
      priority: NotificationPriority.NORMAL,
    });
  }

  /**
   * Create notification for new support ticket (sent to admin)
   */
  async notifyNewTicket(adminUserId, senderName, ticketId, subject) {
    return await this.create({
      userId: adminUserId,
      type: NotificationType.TICKET,
      title: 'New Support Ticket',
      message: `${senderName} submitted a new ticket: ${subject}`,
      actionUrl: '/admin-tickets',
      category: 'admin',
      actionText: 'View Ticket',
      priority: NotificationPriority.HIGH,
      icon: '🎫',
      metadata: { ticketId, senderName, subject },
    });
  }

  /**
   * Create notification for a reply on an existing ticket (sent to admin)
   */
  async notifyTicketReply(adminUserId, senderName, ticketId, subject) {
    return await this.create({
      userId: adminUserId,
      type: NotificationType.TICKET,
      title: 'New Ticket Reply',
      message: `${senderName} replied to ticket: ${subject}`,
      actionUrl: '/admin-tickets',
      category: 'admin',
      actionText: 'View Ticket',
      priority: NotificationPriority.NORMAL,
      icon: '🎫',
      metadata: { ticketId, senderName, subject },
    });
  }
}

module.exports = NotificationService;
