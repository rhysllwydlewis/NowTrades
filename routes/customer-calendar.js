/**
 * Customer Calendar Entries Routes
 *
 * Personal calendar entries for customer dashboards.
 * Customers can create meetings, events, and appointments on their own calendar.
 *
 * Mounted at:
 *   /api/v1/me/calendar-entries  (canonical)
 *   /api/me/calendar-entries     (backward compat)
 *
 * Routes:
 *   GET    /      - list current user's entries
 *   POST   /      - create a new entry
 *   PUT    /:id   - update an existing entry (owner only)
 *   DELETE /:id   - delete an entry (owner only)
 */

'use strict';

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const { authRequired, requireVerifiedUser } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter } = require('../middleware/rateLimits');
const dbUnified = require('../db-unified');
const { uid } = require('../store');
const { stripHtml } = require('../utils/helpers');
const { withLock } = require('../utils/asyncMutex');

const VALID_ENTRY_TYPES = ['meeting', 'event', 'appointment'];
const MAX_TITLE_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 500;

function validCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const londonDateFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
function londonDateTime(date) {
  const parts = Object.fromEntries(
    londonDateFormatter.formatToParts(date).map(part => [part.type, part.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/**
 * Validate and sanitise customer calendar entry fields.
 * Returns { data, errors }.
 */
function validateEntryBody(body) {
  const errors = [];
  const data = {};

  const title = body.title;
  if (!title || typeof title !== 'string' || !title.trim()) {
    errors.push('Title is required');
  } else if (title.trim().length > MAX_TITLE_LENGTH) {
    errors.push(`Title must be at most ${MAX_TITLE_LENGTH} characters`);
  } else {
    const cleaned = stripHtml(title.trim()).trim();
    if (!cleaned) {
      errors.push('Title is required');
    } else {
      data.title = cleaned;
    }
  }

  const type = body.type;
  if (!type || !VALID_ENTRY_TYPES.includes(type)) {
    errors.push(`Type must be one of: ${VALID_ENTRY_TYPES.join(', ')}`);
  } else {
    data.type = type;
  }

  const date = body.date;
  if (!validCalendarDate(date)) {
    errors.push('Date is required and must be a valid calendar date in YYYY-MM-DD format');
  } else {
    data.date = date;
  }

  const time = body.time;
  if (time !== undefined) {
    if (time === null || time === '') {
      data.time = null;
    } else if (typeof time === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(time.trim())) {
      data.time = time.trim();
    } else {
      errors.push('Time must be in HH:MM format (24-hour)');
    }
  }

  const description = body.description;
  if (description !== undefined) {
    if (description !== null && typeof description !== 'string') {
      errors.push('Description must be text');
    } else if (typeof description === 'string' && description.length > MAX_DESCRIPTION_LENGTH) {
      errors.push(`Description must be at most ${MAX_DESCRIPTION_LENGTH} characters`);
    } else {
      data.description = description
        ? stripHtml(String(description).trim()).substring(0, MAX_DESCRIPTION_LENGTH)
        : '';
    }
  }

  return { data, errors };
}

function daysUntilDate(dateStr, now = new Date()) {
  if (!validCalendarDate(dateStr)) {
    return null;
  }
  const today = new Date(`${londonDateTime(now).date}T00:00:00Z`);
  const target = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(target.getTime())) {
    return null;
  }
  return Math.round((target - today) / 86400000);
}

function reminderNotificationForEntry(userId, entry, daysUntil) {
  const label = daysUntil === 1 ? 'tomorrow' : `in ${daysUntil} days`;
  const time = entry.time ? ` at ${entry.time}` : '';
  const source = entry.source || 'personal';
  const reminderId =
    source === 'personal'
      ? `calrem_${userId}_${entry.id}_${daysUntil}_${entry.date}`
      : `calrem_${source}_${userId}_${entry.id}_${daysUntil}_${entry.date}`;
  const typeLabel = entry.type || (source === 'public' ? 'public event' : 'an event');
  return {
    id: reminderId,
    userId,
    type: 'reminder',
    title: `Calendar reminder: ${entry.title}`,
    message: `You have ${typeLabel} ${label}${time}.`,
    actionUrl: entry.actionUrl || '/dashboard/customer#events-calendar',
    actionText: 'View calendar',
    icon: '⏰',
    priority: daysUntil === 1 ? 'high' : 'normal',
    category: 'calendar',
    metadata: {
      calendarEntryId: entry.id,
      reminderDays: daysUntil,
      entryDate: entry.date,
      entryType: entry.type,
      source,
    },
    isRead: false,
    readAt: null,
    isDismissed: false,
    dismissedAt: null,
    expiresAt: new Date(`${entry.date}T23:59:59.999Z`).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Where a calendar reminder should send the person who receives it. Suppliers
 * are redirected away from the customer dashboard, so their reminders must point
 * at their own calendar.
 *
 * @param {string} role - The recipient's role
 * @returns {string} Dashboard path
 */
function calendarActionUrlForRole(role) {
  return role === 'supplier'
    ? '/dashboard/supplier#availability-calendar'
    : '/dashboard/customer#events-calendar';
}

/**
 * Shape a personal calendar entry as a reminder candidate.
 *
 * @param {Object} entry - Calendar entry
 * @param {string} role - The recipient's role (decides the link target)
 * @returns {Object} Reminder item
 */
function calendarEntryReminderItem(entry, role) {
  return {
    id: entry.id,
    title: entry.title,
    type: entry.type,
    date: entry.date,
    time: entry.time,
    source: 'personal',
    actionUrl: calendarActionUrlForRole(role),
  };
}

function publicEventReminderItem(event) {
  if (
    !event?.startDate ||
    event.deleted === true ||
    event.isDeleted === true ||
    event.deletedAt ||
    ![undefined, null, '', 'published'].includes(event.status)
  ) {
    return null;
  }
  const start = new Date(event.startDate);
  if (Number.isNaN(start.getTime())) {
    return null;
  }
  return {
    id: event.id,
    title: event.title || 'Saved public event',
    type: 'public event',
    ...londonDateTime(start),
    source: 'public',
    actionUrl: `/events/${encodeURIComponent(event.slug || event.id)}`,
  };
}

async function getSavedPublicEventReminderItems(userId) {
  const saves = await dbUnified.read('public_calendar_saves', { throwOnError: true });
  const savedEventIds = new Set(
    saves.filter(save => save.userId === userId).map(save => save.eventId)
  );
  if (!savedEventIds.size) {
    return [];
  }
  const publicEvents = await dbUnified.read('public_calendar_events', { throwOnError: true });
  return publicEvents
    .filter(event => savedEventIds.has(event.id))
    .map(publicEventReminderItem)
    .filter(Boolean);
}

/**
 * Create the 7-day and 1-day reminder notifications that are due and not yet stored.
 *
 * @param {string} userId - Recipient
 * @param {Object[]} entries - The recipient's personal calendar entries
 * @param {string} role - The recipient's role (decides the link target)
 * @returns {Promise<Object[]>} Notifications created by this call
 */
async function ensureCalendarReminderNotifications(userId, entries, role) {
  const reminderItems = entries.map(entry => calendarEntryReminderItem(entry, role));
  try {
    reminderItems.push(...(await getSavedPublicEventReminderItems(userId)));
  } catch (err) {
    logger.warn('Failed to include saved public events in calendar reminders:', err.message);
  }

  const dueReminders = reminderItems
    .map(entry => ({ entry, daysUntil: daysUntilDate(entry.date) }))
    .filter(({ daysUntil }) => daysUntil === 7 || daysUntil === 1)
    .map(({ entry, daysUntil }) => reminderNotificationForEntry(userId, entry, daysUntil));

  if (!dueReminders.length) {
    return [];
  }

  const created = [];
  await withLock('notifications', async () => {
    for (const reminder of dueReminders) {
      // Atomic in the PostgreSQL adapter and serialised by the mutex in local
      // development. Concurrent calendar loads cannot create duplicate alerts.
      const result = await dbUnified.insertIfAbsent('notifications', { id: reminder.id }, reminder);
      if (result.inserted) {
        created.push(result.document);
      }
    }
  });
  return created;
}

// Bind a new browser's calendar form to the account that originally rendered it.
function assertCalendarAccount(req, res, next) {
  const expected = req.get('X-Calendar-Account');
  if (expected !== undefined && expected !== req.user.id) {
    return res.status(409).json({
      code: 'SESSION_CHANGED',
      error: 'The signed-in account changed. Reopen your calendar before continuing.',
    });
  }
  res.set('Cache-Control', 'private, no-store');
  return next();
}

/**
 * GET /api/me/calendar-entries
 * List current user's personal calendar entries.
 */
router.get('/', authRequired, assertCalendarAccount, async (req, res) => {
  try {
    const userId = req.user.id;
    const userEntries = await dbUnified.find(
      'customer_calendar_entries',
      { userId },
      { throwOnError: true }
    );
    let remindersCreated = null;
    try {
      remindersCreated = (
        await ensureCalendarReminderNotifications(userId, userEntries, req.user.role)
      ).length;
    } catch (error) {
      // The user's entries are still valid. A reminder write failure must not
      // hide appointments or imply no reminders were needed.
      logger.warn('Calendar reminders unavailable:', error.message);
    }
    res.json({ ok: true, entries: userEntries, remindersCreated });
  } catch (error) {
    logger.error('Error fetching calendar entries:', error);
    res.status(500).json({ error: 'Failed to fetch calendar entries' });
  }
});

/**
 * POST /api/me/calendar-entries
 * Create a new personal calendar entry.
 */
router.post(
  '/',
  authRequired,
  assertCalendarAccount,
  requireVerifiedUser,
  csrfProtection,
  writeLimiter,
  async (req, res) => {
    try {
      const userId = req.user.id;
      const { data, errors } = validateEntryBody(req.body || {});
      if (errors.length) {
        return res.status(400).json({ error: errors[0] });
      }

      const entry = {
        id: uid('ce'),
        userId,
        title: data.title,
        type: data.type,
        date: data.date,
        time: data.time !== undefined ? data.time : null,
        description: data.description !== undefined ? data.description : '',
        createdAt: new Date().toISOString(),
      };

      const entrySaved = await dbUnified.insertOne('customer_calendar_entries', entry);
      if (!entrySaved) {
        logger.error('[CALENDAR] entry insertOne failed', { entryId: entry.id });
        return res.status(500).json({ error: 'Failed to save calendar entry. Please try again.' });
      }

      logger.info(`Calendar entry created: ${entry.id} by user ${userId}`);
      return res.status(201).json({ ok: true, entry });
    } catch (error) {
      logger.error('Error creating calendar entry:', error);
      return res.status(500).json({ error: 'Failed to create calendar entry' });
    }
  }
);

/**
 * PUT /api/me/calendar-entries/:id
 * Update an existing personal calendar entry (owner only).
 */
router.put(
  '/:id',
  authRequired,
  assertCalendarAccount,
  requireVerifiedUser,
  csrfProtection,
  writeLimiter,
  async (req, res) => {
    try {
      const userId = req.user.id;
      const entryId = req.params.id;
      const { data, errors } = validateEntryBody(req.body || {});
      if (errors.length) {
        return res.status(400).json({ error: errors[0] });
      }

      const existing = await dbUnified.findOne('customer_calendar_entries', {
        id: entryId,
        userId,
      });
      if (!existing) {
        return res.status(404).json({ error: 'Entry not found' });
      }

      const patch = {
        title: data.title,
        type: data.type,
        date: data.date,
        time: data.time !== undefined ? data.time : existing.time,
        description: data.description !== undefined ? data.description : existing.description,
        updatedAt: new Date().toISOString(),
      };
      const saved = await dbUnified.updateOne(
        'customer_calendar_entries',
        { id: entryId, userId },
        { $set: patch }
      );
      if (!saved) {
        throw Error('Calendar entry was not saved');
      }
      const updatedEntry = { ...existing, ...patch };

      logger.info(`Calendar entry updated: ${entryId} by user ${userId}`);
      return res.json({ ok: true, entry: updatedEntry });
    } catch (error) {
      logger.error('Error updating calendar entry:', error);
      return res.status(500).json({ error: 'Failed to update calendar entry' });
    }
  }
);

/**
 * DELETE /api/me/calendar-entries/:id
 * Delete a personal calendar entry (owner only).
 */
router.delete(
  '/:id',
  authRequired,
  assertCalendarAccount,
  requireVerifiedUser,
  csrfProtection,
  writeLimiter,
  async (req, res) => {
    try {
      const userId = req.user.id;
      const entryId = req.params.id;
      const deleted = await dbUnified.deleteOne(
        'customer_calendar_entries',
        { id: entryId, userId },
        { throwOnError: true }
      );
      if (!deleted) {
        return res.status(404).json({ error: 'Entry not found' });
      }
      return res.json({ ok: true });
    } catch (error) {
      logger.error('Error deleting calendar entry:', error);
      return res.status(500).json({ error: 'Failed to delete calendar entry' });
    }
  }
);

module.exports = router;
