/**
 * Admin Notification Centre — API Routes
 *
 * Provides admin-scoped notification endpoints so the admin navbar bell
 * can surface unread items without mixing with customer/supplier notifications.
 *
 * These routes reuse the existing NotificationService (services/notification.service.js)
 * and the existing notifications collection — no new DB schema required.
 *
 * Mounted at: /api/admin/notifications
 * Auth: authRequired + roleRequired('admin') on every route
 */

'use strict';

const express = require('express');
const router = express.Router();
const { authRequired, roleRequired } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { notificationLimiter } = require('../middleware/rateLimits');
const mongoDb = require('../db');
const logger = require('../utils/logger');
const NotificationService = require('../services/notification.service');
const { getAdminQueueNotifications } = require('./admin-notification-work-queue');
const { getAppWebSocketServer } = require('../utils/appWebSocket');

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Instantiate NotificationService lazily so the DB connection is always current.
 */
async function getNotifSvc(req) {
  let db;
  try {
    db = await mongoDb.getDb();
  } catch {
    db = null;
  }

  if (!db) {
    throw new Error('Database not connected');
  }

  const ws = getAppWebSocketServer(req);
  return new NotificationService(db, ws);
}

function getNotificationTime(item) {
  const time = new Date(item.createdAt || 0).getTime();
  return Number.isFinite(time) ? time : 0;
}

function compareNotifications(a, b) {
  const time = getNotificationTime(b) - getNotificationTime(a);
  if (time || a.id === b.id) {
    return time;
  }
  return a.id < b.id ? 1 : -1;
}

function withAdminQueue(result, queueItems, limit, skip, storedStart) {
  const storedNotifications = Array.isArray(result.notifications) ? result.notifications : [];
  const mergedNotifications = [...queueItems, ...storedNotifications].sort(compareNotifications);
  const localSkip = skip - storedStart;
  const storedTotal = result.pagination
    ? Number(result.pagination.total) || 0
    : storedNotifications.length;
  const total = storedTotal + queueItems.length;

  return {
    notifications: mergedNotifications.slice(localSkip, localSkip + limit),
    pagination: {
      total,
      limit,
      skip,
      hasMore: total > skip + limit,
    },
    unreadCount: (Number(result.unreadCount) || 0) + queueItems.length,
    workQueue: {
      total: queueItems.length,
      items: queueItems,
    },
  };
}

// ── GET /api/admin/notifications ─────────────────────────────────────────────
/**
 * List the current admin's notifications, newest first.
 * Supports: ?unreadOnly=true, ?limit=N, ?skip=N
 */
router.get('/', authRequired, roleRequired('admin'), notificationLimiter, async (req, res) => {
  const unreadOnly = req.query.unreadOnly === 'true';
  const pageSize = Number(req.query.limit ?? 30);
  const offset = Number(req.query.skip ?? 0);
  if (!Number.isSafeInteger(pageSize) || !Number.isSafeInteger(offset) || offset < 0) {
    return res.status(400).json({ ok: false, error: 'Invalid notification page' });
  }
  const limit = Math.max(1, Math.min(pageSize, 100));
  const skip = offset;

  try {
    const [svc, queueItems] = await Promise.all([getNotifSvc(req), getAdminQueueNotifications()]);
    // At most one stored row per queue summary can be displaced before this page.
    const storedStart = Math.max(0, skip - queueItems.length);
    const result = await svc.getForUser(req.user.id, {
      adminOnly: true,
      unreadOnly,
      limit: limit + (skip - storedStart),
      skip: storedStart,
    });
    res.json({ ok: true, ...withAdminQueue(result, queueItems, limit, skip, storedStart) });
  } catch (err) {
    logger.error('[admin-notif] GET / error:', err.message);
    res.status(503).json({ ok: false, error: 'Notification service unavailable' });
  }
});

// ── GET /api/admin/notifications/unread-count ─────────────────────────────────
router.get(
  '/unread-count',
  authRequired,
  roleRequired('admin'),
  notificationLimiter,
  async (req, res) => {
    try {
      const svc = await getNotifSvc(req);
      const [count, queueItems] = await Promise.all([
        svc.getUnreadCount(req.user.id, { adminOnly: true }),
        getAdminQueueNotifications(),
      ]);
      res.json({
        ok: true,
        count: count + queueItems.length,
        storedCount: count,
        workQueueCount: queueItems.length,
      });
    } catch (err) {
      logger.warn('[admin-notif] unread-count unavailable:', err.message);
      res.status(503).json({ ok: false, error: 'Notification service unavailable' });
    }
  }
);

// ── PATCH /api/admin/notifications/:id/read ───────────────────────────────────
router.patch('/:id/read', authRequired, roleRequired('admin'), csrfProtection, async (req, res) => {
  try {
    const svc = await getNotifSvc(req);
    const ok = await svc.markAsRead(req.params.id, req.user.id, { adminOnly: true });
    res.status(ok ? 200 : 404).json({ ok });
  } catch (err) {
    logger.error('[admin-notif] mark-read error:', err.message);
    res.status(500).json({ ok: false });
  }
});

// ── POST /api/admin/notifications/read-all ────────────────────────────────────
router.post('/read-all', authRequired, roleRequired('admin'), csrfProtection, async (req, res) => {
  try {
    const svc = await getNotifSvc(req);
    const count = await svc.markAllAsRead(req.user.id, { adminOnly: true });
    res.json({ ok: true, count });
  } catch (err) {
    logger.error('[admin-notif] read-all error:', err.message);
    res.status(500).json({ ok: false });
  }
});

// ── DELETE /api/admin/notifications/:id ──────────────────────────────────────
router.delete('/:id', authRequired, roleRequired('admin'), csrfProtection, async (req, res) => {
  try {
    const svc = await getNotifSvc(req);
    const ok = await svc.dismiss(req.params.id, req.user.id, { adminOnly: true });
    res.status(ok ? 200 : 404).json({ ok });
  } catch (err) {
    logger.error('[admin-notif] dismiss error:', err.message);
    res.status(500).json({ ok: false });
  }
});

module.exports = router;
