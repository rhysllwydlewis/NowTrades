/**
 * Public Calendar Routes
 *
 * Shared public calendar that can be viewed by anyone (authenticated or not)
 * but may only be written to by authorised publisher suppliers and admins.
 */

'use strict';

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const { logSafe } = require('../utils/logSafe');
const {
  authRequired,
  userExtractionMiddleware,
  requireApprovedSupplier,
  requireVerifiedUser,
} = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter, apiLimiter } = require('../middleware/rateLimits');
const dbUnified = require('../db-unified');
const { uid } = require('../store');
const { canPublishPublicCalendar } = require('../utils/calendarPermissions');
const {
  EVENT_STATUSES,
  EVENT_TYPES,
  PRICE_TYPES,
  MAX_TITLE_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_LOCATION_LENGTH,
  MAX_CATEGORY_LENGTH,
  MAX_URL_LENGTH,
  MAX_SHORT_TEXT_LENGTH,
  MAX_MEDIUM_TEXT_LENGTH,
  MAX_PHONE_LENGTH,
  MAX_EMAIL_LENGTH,
} = require('../models/PublicCalendarEvent');
const { stripHtml } = require('../utils/helpers');
const { withLock } = require('../utils/asyncMutex');

const REPORT_REASONS = [
  'Incorrect information',
  'Spam or advertising',
  'Event no longer exists',
  'Inappropriate content',
  'Duplicate event',
  'Other',
];
const REPORT_STATUSES = ['open', 'reviewed', 'dismissed', 'actioned'];

// ─── Helpers ─────────────────────────────────────────────────────────────────

function parseFilterDate(str, endOfDay = false) {
  const trimmed = String(str || '').trim();
  const isBareDate = /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  if (!isBareDate) {
    const time = new Date(trimmed);
    return Number.isFinite(time.getTime()) ? time : null;
  }
  const midnight = new Date(`${trimmed}T00:00:00.000Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== trimmed) {
    return null;
  }
  if (endOfDay) {
    midnight.setUTCDate(midnight.getUTCDate() + 1);
  }
  // At UK midnight the offset is either GMT or BST. Determine the offset
  // for the exact calendar day; the next midnight handles 23/25-hour days.
  const offsetPart = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    timeZoneName: 'longOffset',
    hour: '2-digit',
  })
    .formatToParts(midnight)
    .find(part => part.type === 'timeZoneName')?.value;
  const offset = /^GMT([+-])(\d{2}):(\d{2})$/.exec(offsetPart || '');
  const minutes = offset
    ? (Number(offset[2]) * 60 + Number(offset[3])) * (offset[1] === '-' ? -1 : 1)
    : 0;
  return new Date(midnight.getTime() - minutes * 60000 - (endOfDay ? 1 : 0));
}

// Browser datetime-local controls carry a calendar wall time, not an instant.
// Interpret them as UK time, rejecting the skipped or repeated DST hour rather
// than silently moving an event. Explicit offset/UTC API values stay absolute.
function parseCalendarEventDate(value) {
  const raw = String(value || '').trim();
  const local = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/.exec(raw);
  if (!local) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return parseFilterDate(raw);
    }
    const absolute =
      /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(raw);
    if (!absolute) {
      return null;
    }
    const wallTime = `${absolute[1]}T${absolute[2]}:${absolute[3] || '00'}`;
    const wallCheck = new Date(`${wallTime}Z`);
    const date = new Date(raw);
    return Number.isFinite(wallCheck.getTime()) &&
      wallCheck.toISOString().slice(0, 19) === wallTime &&
      Number.isFinite(date.getTime())
      ? date
      : null;
  }
  const expected = `${local[1]}T${local[2]}:${local[3] || '00'}`;
  const utc = new Date(`${expected}Z`);
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 19) !== expected) {
    return null;
  }
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const matches = [utc, new Date(utc.getTime() - 3600000)].filter(date => {
    const parts = Object.fromEntries(
      format.formatToParts(date).map(part => [part.type, part.value])
    );
    return (
      `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}` ===
      expected
    );
  });
  return matches.length === 1 ? matches[0] : null;
}

function requireExpectedCalendarAccount(req, res, next) {
  const expected = req.get('X-Public-Calendar-Account');
  const current = req.user?.id || 'guest';
  if (expected && expected !== current) {
    return res.status(409).json({
      code: 'CALENDAR_ACCOUNT_CHANGED',
      error: 'Your account changed. Reload before continuing.',
    });
  }
  return next();
}

function isAllowedUrl(str) {
  if (!str) {
    return true;
  }
  try {
    const url = new URL(str);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function makeSlug(input) {
  const base = stripHtml(String(input || 'event'))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return base || 'event';
}

function eventStatus(event) {
  return event && EVENT_STATUSES.includes(event.status) ? event.status : 'published';
}

function eventTypeFor(event) {
  if (event && EVENT_TYPES.includes(event.eventType)) {
    return event.eventType;
  }
  return event?.category || 'Other';
}

function imageFor(event) {
  return event?.featuredImageUrl || event?.imageUrl || '';
}

function bookingUrlFor(event) {
  return event?.externalBookingUrl || event?.externalUrl || '';
}

const LOCATION_FIELDS = [
  'venueName',
  'addressLine1',
  'addressLine2',
  'townCity',
  'county',
  'postcode',
];

function structuredLocation(event) {
  return LOCATION_FIELDS.map(field => String(event?.[field] || '').trim())
    .filter(Boolean)
    .join(', ');
}

function locationSummary(event) {
  return structuredLocation(event) || event?.location || (event?.isOnline ? 'Online event' : '');
}

function visibleTicketPrice(event, priceType) {
  if (
    !['paid', 'donation'].includes(priceType) ||
    event.ticketPrice === null ||
    event.ticketPrice === undefined ||
    String(event.ticketPrice).trim() === '' ||
    !['string', 'number'].includes(typeof event.ticketPrice)
  ) {
    return null;
  }
  const price = Number(event.ticketPrice);
  return Number.isFinite(price) && price >= 0 && price <= 1000000 ? price : null;
}

function isDeletedPublicCalendarEvent(event) {
  return (
    event?.deleted === true ||
    event?.isDeleted === true ||
    event?.deletedAt ||
    event?.status === 'deleted'
  );
}

async function readActivePublicCalendarEvents() {
  return (await dbUnified.read('public_calendar_events', { throwOnError: true }))
    .filter(event => !isDeletedPublicCalendarEvent(event))
    .map(normalizeEvent);
}

// Public events may contain older storage or moderation fields. Only expose
// fields intentionally entered for publication; creator account IDs are
// private except to that creator or an administrator managing their event.
function projectCalendarEvent(event, user) {
  if (user?.role === 'admin') {
    const owned = { ...event };
    delete owned._id;
    return owned;
  }
  const fields = [
    'id',
    'slug',
    'title',
    'description',
    'category',
    'eventType',
    'startDate',
    'endDate',
    'location',
    'venueName',
    'addressLine1',
    'addressLine2',
    'townCity',
    'county',
    'postcode',
    'isOnline',
    'onlineUrl',
    'priceType',
    'ticketPrice',
    'bookingRequired',
    'capacity',
    'organiserName',
    'contactEmail',
    'contactPhone',
    'accessibilityNotes',
    'parkingInfo',
    'ageSuitability',
    'imageUrl',
    'featuredImageUrl',
    'galleryImageUrls',
    'externalUrl',
    'externalBookingUrl',
    'status',
    'cancelledReason',
    'publishedAt',
    'isFeatured',
  ];
  if (user?.id && event.createdByUserId === user.id) {
    fields.push('createdByUserId', 'supplierId', 'createdAt', 'updatedAt');
  }
  return Object.fromEntries(
    fields.filter(field => Object.hasOwn(event, field)).map(field => [field, event[field]])
  );
}

function normalizeEvent(event) {
  if (!event) {
    return event;
  }
  const priceType = PRICE_TYPES.includes(event.priceType) ? event.priceType : 'unknown';
  const normalized = {
    ...event,
    status: eventStatus(event),
    eventType: eventTypeFor(event),
    featuredImageUrl: imageFor(event),
    externalBookingUrl: bookingUrlFor(event),
    location: locationSummary(event),
    priceType,
    ticketPrice: visibleTicketPrice(event, priceType),
    bookingRequired: event.bookingRequired === true,
  };
  if (!normalized.slug) {
    normalized.slug = `${makeSlug(normalized.title)}-${String(normalized.id || '')
      .replace(/^pce_/, '')
      .slice(-8)}`;
  }
  return normalized;
}

function canSeeEvent(user, event) {
  const status = eventStatus(event);
  if (status === 'published' || status === 'cancelled') {
    return true;
  }
  if (!user) {
    return false;
  }
  return user.role === 'admin' || event.createdByUserId === user.id;
}

function sanitiseText(value, max) {
  return stripHtml(String(value || '').trim()).slice(0, max);
}

function validateUrlField(body, data, errors, field) {
  if (body[field] === undefined) {
    return;
  }
  const url = String(body[field] || '').trim();
  if (!isAllowedUrl(url)) {
    errors.push(`${field} must be a valid http or https URL`);
  } else {
    data[field] = url ? url.slice(0, MAX_URL_LENGTH) : '';
  }
}

function validateEmail(value) {
  return !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function getSupplierForUser(user) {
  if (!user || user.role !== 'supplier') {
    return null;
  }
  // A failed lookup must surface (callers answer 500), not read as "no supplier profile".
  return dbUnified.findOne(
    'suppliers',
    { ownerUserId: user.id },
    { throwOnError: true, requireCurrent: true }
  );
}

async function requirePublisher(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthenticated', message: 'Please log in.' });
  }
  if (req.user.role === 'admin') {
    return next();
  }
  if (req.user.role !== 'supplier') {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Only authorised publisher suppliers and admins may modify public calendar events.',
    });
  }
  try {
    const supplier = await getSupplierForUser(req.user);
    if (!supplier) {
      return res
        .status(403)
        .json({ error: 'Forbidden', message: 'No supplier profile found for your account.' });
    }
    if (!canPublishPublicCalendar(supplier)) {
      const denied = supplier.publicCalendarPublisherOverride === false;
      // This only concerns the shared PUBLIC calendar. A supplier's private calendar
      // (/api/me/calendar-entries) is a separate feature open to every verified account.
      return res.status(403).json({
        error: 'Forbidden',
        code: 'PUBLIC_CALENDAR_PUBLISHING_NOT_AVAILABLE',
        scope: 'public_calendar',
        message: denied
          ? 'Public calendar publishing has been disabled for this supplier account by an administrator.'
          : "Public calendar publishing isn't available for your supplier type. Your private calendar is not affected.",
      });
    }
    req.supplierDoc = supplier;
    return next();
  } catch (err) {
    logger.error('requirePublisher: error fetching supplier', err);
    return res.status(500).json({ error: 'Server error during permission check' });
  }
}

/**
 * Whether new public events need admin approval.
 *
 * @returns {Promise<boolean|null>} true/false from the setting, or null when it could not be read
 *   (callers fail closed: an event waits for approval rather than being published on the strength
 *   of a switch nobody could see, and say that the setting was unreadable)
 */
async function requiresPublicCalendarApproval() {
  try {
    const settings = (await dbUnified.read('settings', { throwOnError: true })) || {};
    return settings.features?.requirePublicCalendarApproval === true;
  } catch (err) {
    logger.warn('Failed to read public calendar approval setting; requiring approval', err);
    return null;
  }
}

function validateEventTitle(body, source, data, errors, partial) {
  if (!partial || body.title !== undefined) {
    if (!source.title || !String(source.title).trim()) {
      errors.push('title is required');
    } else {
      data.title = sanitiseText(source.title, MAX_TITLE_LENGTH);
    }
  }
}

function validateEventDates(body, source, data, errors, partial) {
  let validatedStartDate = null;
  if (!partial || body.startDate !== undefined) {
    if (!source.startDate) {
      errors.push('startDate is required');
    } else {
      const parsedDate = parseCalendarEventDate(source.startDate);
      if (!parsedDate) {
        errors.push(
          'startDate must be a valid UK date and time outside the repeated or skipped clock-change hour'
        );
      } else {
        validatedStartDate = parsedDate;
        data.startDate = parsedDate.toISOString();
      }
    }
  } else if (source.startDate) {
    const parsedDate = parseCalendarEventDate(source.startDate);
    if (parsedDate) {
      validatedStartDate = parsedDate;
    }
  }

  if (
    body.endDate !== undefined ||
    (!partial && source.endDate) ||
    (partial && body.startDate !== undefined && source.endDate)
  ) {
    if (!source.endDate) {
      data.endDate = '';
    } else {
      const parsedDate = parseCalendarEventDate(source.endDate);
      if (!parsedDate) {
        errors.push(
          'endDate must be a valid UK date and time outside the repeated or skipped clock-change hour'
        );
      } else if (validatedStartDate && parsedDate < validatedStartDate) {
        errors.push('endDate must be on or after startDate');
      } else {
        data.endDate = parsedDate.toISOString();
      }
    }
  }
}

function validateEventText(body, data, errors) {
  const textFields = [
    ['description', MAX_DESCRIPTION_LENGTH],
    ['location', MAX_LOCATION_LENGTH],
    ['category', MAX_CATEGORY_LENGTH],
    ['venueName', MAX_SHORT_TEXT_LENGTH],
    ['addressLine1', MAX_SHORT_TEXT_LENGTH],
    ['addressLine2', MAX_SHORT_TEXT_LENGTH],
    ['townCity', MAX_SHORT_TEXT_LENGTH],
    ['county', MAX_SHORT_TEXT_LENGTH],
    ['postcode', 20],
    ['organiserName', MAX_SHORT_TEXT_LENGTH],
    ['contactPhone', MAX_PHONE_LENGTH],
    ['accessibilityNotes', MAX_MEDIUM_TEXT_LENGTH],
    ['parkingInfo', MAX_MEDIUM_TEXT_LENGTH],
    ['ageSuitability', MAX_SHORT_TEXT_LENGTH],
    ['cancelledReason', MAX_MEDIUM_TEXT_LENGTH],
  ];
  textFields.forEach(([field, max]) => {
    if (body[field] !== undefined) {
      data[field] = sanitiseText(body[field], max);
    }
  });

  if (body.category !== undefined) {
    data.category = data.category.toLowerCase();
  }
  if (body.eventType !== undefined) {
    const eventType = sanitiseText(body.eventType, MAX_CATEGORY_LENGTH);
    if (eventType && !EVENT_TYPES.includes(eventType)) {
      errors.push('eventType is not supported');
    } else {
      data.eventType = eventType || 'Other';
    }
  }
  if (body.priceType !== undefined) {
    const priceType = sanitiseText(body.priceType, 20).toLowerCase();
    if (priceType && !PRICE_TYPES.includes(priceType)) {
      errors.push('priceType is not supported');
    } else {
      data.priceType = priceType || 'unknown';
    }
  }
}

function validateEventLocation(body, data, existing) {
  const previousStructured = structuredLocation(existing);
  const structuredEdited = LOCATION_FIELDS.some(field => body[field] !== undefined);
  if (structuredEdited) {
    const currentStructured = structuredLocation({ ...existing, ...data });
    if (currentStructured) {
      data.location = currentStructured.slice(0, MAX_LOCATION_LENGTH);
    } else if (previousStructured && body.location === undefined) {
      data.location = '';
    }
    return;
  }
  if (
    body.location !== undefined &&
    previousStructured &&
    String(body.location || '').trim() !== previousStructured
  ) {
    // A free-text-only editor deliberately replacing the location must not leave
    // the earlier structured address overriding the new value.
    LOCATION_FIELDS.forEach(field => {
      data[field] = '';
    });
  }
}

function validateEventStatus(body, data, errors, existing, user) {
  if (body.status !== undefined) {
    const status = sanitiseText(body.status, 40);
    if (!EVENT_STATUSES.includes(status)) {
      errors.push('status is not supported');
    } else if (
      status === 'cancelled' ||
      user?.role === 'admin' ||
      status === 'draft' ||
      status === 'published'
    ) {
      data.status = status;
      if (status === 'published' && !existing?.publishedAt) {
        data.publishedAt = new Date().toISOString();
      }
      if (status === 'cancelled' && existing?.status !== 'cancelled') {
        data.cancelledAt = new Date().toISOString();
      }
    } else {
      errors.push('status change is not permitted');
    }
  }
}

function validateEventLinks(body, data, errors) {
  ['imageUrl', 'featuredImageUrl', 'externalUrl', 'externalBookingUrl', 'onlineUrl'].forEach(
    field => validateUrlField(body, data, errors, field)
  );

  if (body.galleryImageUrls !== undefined) {
    const urls = Array.isArray(body.galleryImageUrls) ? body.galleryImageUrls : [];
    const cleaned = [];
    urls.slice(0, 12).forEach(urlValue => {
      const url = String(urlValue || '').trim();
      if (url && !isAllowedUrl(url)) {
        errors.push('galleryImageUrls must contain only valid http or https URLs');
      } else if (url) {
        cleaned.push(url.slice(0, MAX_URL_LENGTH));
      }
    });
    data.galleryImageUrls = cleaned;
  }

  if (body.contactEmail !== undefined) {
    const email = sanitiseText(body.contactEmail, MAX_EMAIL_LENGTH);
    if (!validateEmail(email)) {
      errors.push('contactEmail must be a valid email address');
    } else {
      data.contactEmail = email;
    }
  }
}

function validateEventDetails(body, data, errors) {
  if (body.isOnline !== undefined) {
    data.isOnline = body.isOnline === true || body.isOnline === 'true';
  }
  if (body.bookingRequired !== undefined) {
    data.bookingRequired = body.bookingRequired === true || body.bookingRequired === 'true';
  }
  if (body.capacity !== undefined && body.capacity !== '') {
    const n = Number(body.capacity);
    if (!Number.isInteger(n) || n < 0 || n > 1000000) {
      errors.push('capacity must be a positive integer');
    } else {
      data.capacity = n;
    }
  }
}

function validateTicketPrice(body, data, errors, existing) {
  const type = data.priceType || existing?.priceType || 'unknown';
  if (!['paid', 'donation'].includes(type)) {
    if (body.priceType !== undefined || body.ticketPrice !== undefined) {
      data.ticketPrice = null;
    }
    return;
  }
  if (body.ticketPrice === undefined) {
    // A legacy non-priced event can still contain an obsolete stored amount.
    // Entering a priced type without an amount must not resurrect that value.
    if (existing && !['paid', 'donation'].includes(existing.priceType)) {
      data.ticketPrice = null;
    }
    return;
  }
  if (body.ticketPrice === null || String(body.ticketPrice).trim() === '') {
    data.ticketPrice = null;
    return;
  }
  const price = Number(body.ticketPrice);
  if (
    !['string', 'number'].includes(typeof body.ticketPrice) ||
    !Number.isFinite(price) ||
    price < 0 ||
    price > 1000000
  ) {
    errors.push('ticketPrice must be a positive number');
    return;
  }
  data.ticketPrice = Math.round(price * 100) / 100;
}

function validateEventBody(body, { partial = false, existing = null, user = null } = {}) {
  const source = { ...(existing || {}), ...(body || {}) };
  const errors = [];
  const data = {};
  validateEventTitle(body, source, data, errors, partial);
  validateEventDates(body, source, data, errors, partial);
  validateEventText(body, data, errors);
  validateEventLocation(body, data, existing);
  validateEventStatus(body, data, errors, existing, user);
  validateEventLinks(body, data, errors);
  validateEventDetails(body, data, errors);
  validateTicketPrice(body, data, errors, existing);
  return { data, errors };
}

function escapeIcs(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function icsDate(iso) {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

const MAX_CALENDAR_SEQUENCE = 2147483647;

function calendarSequence(event) {
  const value = event.calendarSequence;
  return Number.isInteger(value) && value >= 0 && value <= MAX_CALENDAR_SEQUENCE ? value : 0;
}

function calendarRevisionTime(event) {
  return (
    [event.updatedAt, event.createdAt, event.startDate].find(
      value => typeof value === 'string' && Number.isFinite(Date.parse(value))
    ) || new Date().toISOString()
  );
}

function absoluteEventUrl(req, event) {
  const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
  const host = req.get('host') || 'nowtrades.com';
  return `${proto}://${host}/events/${encodeURIComponent(normalizeEvent(event).slug)}`;
}

// ─── Core event routes ───────────────────────────────────────────────────────

router.get(
  '/events',
  apiLimiter,
  userExtractionMiddleware,
  requireExpectedCalendarAccount,
  async (req, res) => {
    try {
      res.set('Cache-Control', 'private, no-store');
      res.vary('Cookie');
      let events = await readActivePublicCalendarEvents();
      const now = new Date();
      const includePast = String(req.query.includePast || '').toLowerCase() === 'true';
      const requestedStatus = req.query.status ? String(req.query.status).trim() : '';

      if (req.user?.role === 'admin') {
        if (requestedStatus && requestedStatus !== 'all') {
          events = events.filter(e => eventStatus(e) === requestedStatus);
        }
      } else if (req.user?.role === 'supplier' && requestedStatus) {
        events = events.filter(e => e.createdByUserId === req.user.id);
        if (requestedStatus !== 'all') {
          events = events.filter(e => eventStatus(e) === requestedStatus);
        }
      } else {
        events = events.filter(e => eventStatus(e) === 'published');
      }

      if (!includePast) {
        events = events.filter(e => new Date(e.endDate || e.startDate) >= now);
      }
      if (req.query.category) {
        const cat = String(req.query.category).trim().toLowerCase();
        events = events.filter(e => (e.category || '').toLowerCase() === cat);
      }
      if (req.query.eventType) {
        const type = String(req.query.eventType).trim().toLowerCase();
        events = events.filter(e => (e.eventType || '').toLowerCase() === type);
      }
      // `location` matches the venue, town, county and postcode together.
      if (req.query.location) {
        const loc = String(req.query.location).trim().toLowerCase();
        events = events.filter(e => locationSummary(e).toLowerCase().includes(loc));
      }
      if (req.query.q) {
        const queryText = String(req.query.q).trim().toLowerCase();
        events = events.filter(e =>
          [e.title, e.description, e.organiserName, locationSummary(e)]
            .join(' ')
            .toLowerCase()
            .includes(queryText)
        );
      }
      if (req.query.startDate) {
        const from = parseFilterDate(String(req.query.startDate));
        if (from) {
          events = events.filter(e => new Date(e.startDate) >= from);
        }
      }
      if (req.query.endDate) {
        const to = parseFilterDate(String(req.query.endDate), true);
        if (to) {
          events = events.filter(e => new Date(e.startDate) <= to);
        }
      }

      events.sort((a, b) => {
        if (a.isFeatured !== b.isFeatured) {
          return a.isFeatured ? -1 : 1;
        }
        return new Date(a.startDate) - new Date(b.startDate);
      });

      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const total = events.length;
      const page = events.slice(offset, offset + limit);

      const savedSet = new Set();
      const saveCountMap = new Map();
      if (req.user) {
        const saves = await dbUnified.read('public_calendar_saves', { throwOnError: true });
        saves.filter(s => s.userId === req.user.id).forEach(s => savedSet.add(s.eventId));
        if (req.user.role === 'admin') {
          saves.forEach(save => {
            saveCountMap.set(save.eventId, (saveCountMap.get(save.eventId) || 0) + 1);
          });
        }
      }

      res.json({
        ok: true,
        events: page.map(e => ({
          ...projectCalendarEvent(e, req.user),
          savedByMe: savedSet.has(e.id),
          ...(req.user?.role === 'admin' ? { savesCount: saveCountMap.get(e.id) || 0 } : {}),
        })),
        total,
        limit,
        offset,
      });
    } catch (err) {
      logger.error('GET /public-calendar/events error:', err);
      res.status(500).json({ error: 'Failed to fetch events' });
    }
  }
);

router.get(
  '/events/saved',
  authRequired,
  apiLimiter,
  requireExpectedCalendarAccount,
  async (req, res) => {
    try {
      res.set('Cache-Control', 'private, no-store');
      res.vary('Cookie');
      const saves = await dbUnified.read('public_calendar_saves', { throwOnError: true });
      const userSaves = saves.filter(s => s.userId === req.user.id);
      const events = await readActivePublicCalendarEvents();
      const eventMap = new Map(events.map(e => [e.id, e]));
      const staleSaveKeys = new Set();
      const savedEvents = userSaves
        .map(s => {
          const ev = eventMap.get(s.eventId);
          if (!ev || !['published', 'cancelled'].includes(eventStatus(ev))) {
            staleSaveKeys.add(`${s.userId}:${s.eventId}`);
            return null;
          }
          return { ...projectCalendarEvent(ev, req.user), savedAt: s.savedAt, savedByMe: true };
        })
        .filter(Boolean);

      if (staleSaveKeys.size > 0) {
        // Remove stale saves with targeted deleteOne calls — avoids wiping the collection
        for (const key of staleSaveKeys) {
          const [userId, eventId] = key.split(':');
          await dbUnified.deleteMany('public_calendar_saves', { userId, eventId });
        }
        logger.info(
          `Cleaned ${staleSaveKeys.size} stale public calendar save(s) for user ${req.user.id}`
        );
      }

      res.json({ ok: true, events: savedEvents, count: savedEvents.length });
    } catch (err) {
      logger.error('GET /public-calendar/events/saved error:', err);
      res.status(500).json({ error: 'Failed to fetch saved events' });
    }
  }
);

router.get('/events/:id/ics', apiLimiter, userExtractionMiddleware, async (req, res) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie');
    const events = await readActivePublicCalendarEvents();
    const event = events.find(e => e.id === req.params.id || e.slug === req.params.id);
    if (!event || !canSeeEvent(req.user, event)) {
      return res.status(404).json({ error: 'Event not found' });
    }
    const status = eventStatus(event);
    const calendarStatus =
      status === 'cancelled' ? 'CANCELLED' : status === 'published' ? 'CONFIRMED' : 'TENTATIVE';
    const title = status === 'cancelled' ? `CANCELLED: ${event.title}` : event.title;
    const revision = icsDate(calendarRevisionTime(event));
    const end = event.endDate || event.startDate;
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//NowTrades//Trade Calendar//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      // Preserve existing import identity. This one-off file is not a scheduling message.
      `UID:${escapeIcs(event.id)}@event-flow.co.uk`,
      `DTSTAMP:${revision}`,
      `LAST-MODIFIED:${revision}`,
      `SEQUENCE:${calendarSequence(event)}`,
      `STATUS:${calendarStatus}`,
      `DTSTART:${icsDate(event.startDate)}`,
      `DTEND:${icsDate(end)}`,
      `SUMMARY:${escapeIcs(title)}`,
      `DESCRIPTION:${escapeIcs(event.description || '')}`,
      `LOCATION:${escapeIcs(locationSummary(event))}`,
      `URL:${escapeIcs(absoluteEventUrl(req, event))}`,
    ];
    if (event.organiserName || event.contactEmail) {
      lines.push(
        `ORGANIZER${event.contactEmail ? `;CN=${escapeIcs(event.organiserName || 'NowTrades trade business')}:mailto:${escapeIcs(event.contactEmail)}` : `:${escapeIcs(event.organiserName)}`}`
      );
    }
    lines.push('END:VEVENT', 'END:VCALENDAR');
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${makeSlug(title)}.ics"`);
    return res.send(`${lines.join('\r\n')}\r\n`);
  } catch (err) {
    logger.error('GET /public-calendar/events/:id/ics error:', err);
    return res.status(500).json({ error: 'Failed to export event' });
  }
});

router.get(
  '/events/:id',
  apiLimiter,
  userExtractionMiddleware,
  requireExpectedCalendarAccount,
  async (req, res) => {
    try {
      res.set('Cache-Control', 'private, no-store');
      res.vary('Cookie');
      const events = await readActivePublicCalendarEvents();
      const event = events.find(e => e.id === req.params.id || e.slug === req.params.id);
      if (!event || !canSeeEvent(req.user, event)) {
        return res.status(404).json({ error: 'Event not found' });
      }
      let savedByMe = false;
      if (req.user) {
        const saves = await dbUnified.read('public_calendar_saves', { throwOnError: true });
        savedByMe = saves.some(s => s.userId === req.user.id && s.eventId === event.id);
      }
      return res.json({ ok: true, event: { ...projectCalendarEvent(event, req.user), savedByMe } });
    } catch (err) {
      logger.error('GET /public-calendar/events/:id error:', err);
      return res.status(500).json({ error: 'Failed to fetch event' });
    }
  }
);

router.post(
  '/events',
  writeLimiter,
  authRequired,
  requireVerifiedUser,
  requireApprovedSupplier,
  csrfProtection,
  requireExpectedCalendarAccount,
  requirePublisher,
  async (req, res) => {
    try {
      const { data, errors } = validateEventBody(req.body, { user: req.user });
      if (errors.length) {
        return res.status(400).json({ error: 'Validation failed', details: errors });
      }
      const now = new Date().toISOString();
      const eventId = uid('pce');
      const approvalSetting =
        req.user.role === 'admin' ? false : await requiresPublicCalendarApproval();
      const settingUnreadable = approvalSetting === null;
      const manualApprovalRequired = approvalSetting !== false;
      const status = manualApprovalRequired ? 'pending_review' : data.status || 'published';
      if (manualApprovalRequired) {
        delete data.publishedAt;
      }
      const event = normalizeEvent({
        id: eventId,
        ...data,
        status,
        publishedAt: status === 'published' ? now : data.publishedAt || null,
        slug: `${makeSlug(data.title)}-${eventId.replace(/^pce_/, '').slice(-8)}`,
        createdByUserId: req.user.id,
        supplierId: req.supplierDoc ? req.supplierDoc.id : null,
        organiserName: data.organiserName || req.supplierDoc?.name || '',
        createdAt: now,
        updatedAt: now,
        calendarSequence: 0,
      });
      const eventSaved = await dbUnified.insertOne('public_calendar_events', event);
      if (!eventSaved) {
        logger.error('[PUBLIC-CAL] event insertOne failed', { eventId: event.id });
        return res.status(500).json({ error: 'Failed to create event. Please try again.' });
      }
      logger.info(`Public calendar event created: ${event.id} by user ${req.user.id}`);
      return res.status(201).json({
        ok: true,
        event,
        ...(settingUnreadable
          ? {
              notice:
                'Your event is waiting for admin approval because the approval setting could not be read just now.',
            }
          : {}),
      });
    } catch (err) {
      logger.error('POST /public-calendar/events error:', err);
      return res.status(500).json({ error: 'Failed to create event' });
    }
  }
);

router.put(
  '/events/:id',
  writeLimiter,
  authRequired,
  requireVerifiedUser,
  requireApprovedSupplier,
  csrfProtection,
  requireExpectedCalendarAccount,
  requirePublisher,
  async (req, res) => {
    try {
      // Find event by id or slug — $or object filter lets MongoDB use both indexes
      const rawEvent = await dbUnified.findOne('public_calendar_events', {
        $or: [{ id: req.params.id }, { slug: req.params.id }],
      });
      if (!rawEvent) {
        return res.status(404).json({ error: 'Event not found' });
      }
      const existing = normalizeEvent(rawEvent);
      if (req.user.role !== 'admin' && existing.createdByUserId !== req.user.id) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'You can only edit your own public calendar events.',
        });
      }
      const currentVersion = rawEvent.updatedAt || null;
      const expectedVersion = req.body?.expectedUpdatedAt ?? null;
      if (expectedVersion !== currentVersion) {
        return res.status(409).json({ error: 'Calendar event changed. Refresh before editing.' });
      }
      const { data, errors } = validateEventBody(req.body, {
        partial: true,
        existing,
        user: req.user,
      });
      if (errors.length) {
        return res.status(400).json({ error: 'Validation failed', details: errors });
      }
      // When admin approval is switched on, creating an event queues it for review; editing
      // must not be a way round that by flipping an unpublished event to "published".
      if (
        req.user.role !== 'admin' &&
        data.status === 'published' &&
        existing.status !== 'published'
      ) {
        const approvalSetting = await requiresPublicCalendarApproval();
        if (approvalSetting === null) {
          // Not "approval is required" (it may well not be): the setting could not be read.
          return res.status(503).json({
            error: 'Service unavailable',
            code: 'PUBLIC_CALENDAR_SETTING_UNAVAILABLE',
            message: 'Could not check whether events need approval. Please try again in a moment.',
          });
        }
        if (approvalSetting) {
          return res.status(403).json({
            error: 'Forbidden',
            code: 'PUBLIC_CALENDAR_APPROVAL_REQUIRED',
            message: 'New public events need admin approval before they can be published.',
          });
        }
      }
      const previousTime = Date.parse(rawEvent.updatedAt);
      const sequence = calendarSequence(rawEvent);
      if (sequence === MAX_CALENDAR_SEQUENCE) {
        return res.status(409).json({ error: 'Calendar revision limit reached.' });
      }
      const updatedEvent = normalizeEvent({
        ...existing,
        ...data,
        calendarSequence: sequence + 1,
        updatedAt: new Date(
          Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0)
        ).toISOString(),
        updatedByUserId: req.user.id,
      });
      if (data.title && data.title !== existing.title && !existing.slug) {
        updatedEvent.slug = `${makeSlug(data.title)}-${String(existing.id).replace(/^pce_/, '').slice(-8)}`;
      }
      // A fetched record includes the adapter's immutable _id. Only write
      // edited fields; never replay the entire previously read document.
      const changes = {
        ...data,
        calendarSequence: updatedEvent.calendarSequence,
        updatedAt: updatedEvent.updatedAt,
        updatedByUserId: req.user.id,
      };
      if (updatedEvent.slug !== rawEvent.slug) {
        changes.slug = updatedEvent.slug;
      }
      const filter = { id: existing.id, createdByUserId: existing.createdByUserId };
      filter.updatedAt = Object.hasOwn(rawEvent, 'updatedAt')
        ? rawEvent.updatedAt
        : { $exists: false };
      const saved = await dbUnified.updateOne(
        'public_calendar_events',
        filter,
        { $set: changes },
        { throwOnError: true }
      );
      if (!saved) {
        return res.status(409).json({ error: 'Calendar event changed. Refresh before editing.' });
      }
      logger.info(
        `Public calendar event updated: ${updatedEvent.id} by user ${req.user.id}${req.user.role === 'admin' ? ' [admin]' : ''}`
      );
      return res.json({ ok: true, event: updatedEvent });
    } catch (err) {
      logger.error('PUT /public-calendar/events/:id error:', err);
      return res.status(500).json({ error: 'Failed to update event' });
    }
  }
);

router.delete(
  '/events/:id',
  writeLimiter,
  authRequired,
  requireVerifiedUser,
  requireApprovedSupplier,
  csrfProtection,
  requireExpectedCalendarAccount,
  requirePublisher,
  async (req, res) => {
    try {
      let earlyExit = null;
      let cascadeCount = 0;
      await withLock('public_calendar_events', async () => {
        const events = await dbUnified.read('public_calendar_events');
        const idx = events.findIndex(e => e.id === req.params.id || e.slug === req.params.id);
        if (idx === -1) {
          earlyExit = { status: 404, body: { error: 'Event not found' } };
          return;
        }
        const existing = events[idx];
        if (req.user.role !== 'admin' && existing.createdByUserId !== req.user.id) {
          earlyExit = {
            status: 403,
            body: {
              error: 'Forbidden',
              message: 'You can only delete your own public calendar events.',
            },
          };
          return;
        }
        if ((req.body?.expectedUpdatedAt ?? null) !== (existing.updatedAt || null)) {
          earlyExit = {
            status: 409,
            body: { error: 'Calendar event changed. Refresh before deleting.' },
          };
          return;
        }
        const filter = {
          id: existing.id,
          createdByUserId: existing.createdByUserId,
          updatedAt: Object.hasOwn(existing, 'updatedAt') ? existing.updatedAt : { $exists: false },
        };
        await dbUnified.withTransaction(async () => {
          const deleted = await dbUnified.deleteOne('public_calendar_events', filter, {
            throwOnError: true,
          });
          if (!deleted) {
            earlyExit = {
              status: 409,
              body: { error: 'Calendar event changed. Refresh before deleting.' },
            };
            return;
          }
          cascadeCount = await dbUnified.deleteMany(
            'public_calendar_saves',
            {
              eventId: existing.id,
            },
            { throwOnError: true }
          );
        });
      });
      if (earlyExit) {
        return res.status(earlyExit.status).json(earlyExit.body);
      }
      logger.info(
        `Public calendar event deleted: ${logSafe(req.params.id)} by user ${logSafe(req.user.id)}; ${cascadeCount} save(s) cascaded`
      );
      return res.json({ ok: true, message: 'Event deleted' });
    } catch (err) {
      logger.error('DELETE /public-calendar/events/:id error:', err);
      return res.status(500).json({ error: 'Failed to delete event' });
    }
  }
);

router.post(
  '/events/:id/save',
  writeLimiter,
  authRequired,
  requireVerifiedUser,
  csrfProtection,
  requireExpectedCalendarAccount,
  async (req, res) => {
    try {
      const allEvents = await readActivePublicCalendarEvents();
      const event = allEvents.find(e => e.id === req.params.id || e.slug === req.params.id);
      if (!event || eventStatus(event) !== 'published') {
        return res.status(404).json({ error: 'Event not found' });
      }
      const newSave = {
        id: uid('pcs'),
        userId: req.user.id,
        eventId: event.id,
        savedAt: new Date().toISOString(),
      };
      const saved = await dbUnified.insertIfAbsent(
        'public_calendar_saves',
        { userId: req.user.id, eventId: event.id },
        newSave
      );
      if (!saved?.document) {
        logger.error('[PUBLIC-CAL] save insertOne failed');
        return res.status(500).json({ error: 'Failed to save event. Please try again.' });
      }
      return res.status(saved.inserted ? 201 : 200).json({
        ok: true,
        message: saved.inserted ? 'Saved to your planning calendar' : 'Already saved',
        save: saved.document,
      });
    } catch (err) {
      logger.error('POST /public-calendar/events/:id/save error:', err);
      return res.status(500).json({ error: 'Failed to save event' });
    }
  }
);

router.delete(
  '/events/:id/save',
  writeLimiter,
  authRequired,
  requireVerifiedUser,
  csrfProtection,
  requireExpectedCalendarAccount,
  async (req, res) => {
    try {
      const allEvents = await readActivePublicCalendarEvents();
      const event = allEvents.find(e => e.id === req.params.id || e.slug === req.params.id);
      const eventId = event ? event.id : req.params.id;
      const deleted = await dbUnified.deleteMany(
        'public_calendar_saves',
        { userId: req.user.id, eventId },
        { throwOnError: true }
      );
      if (!deleted) {
        return res.status(404).json({ error: 'Save record not found' });
      }
      return res.json({ ok: true, message: 'Event removed from your calendar' });
    } catch (err) {
      logger.error('DELETE /public-calendar/events/:id/save error:', err);
      return res.status(500).json({ error: 'Failed to remove saved event' });
    }
  }
);

// ─── Publishing access request workflow ──────────────────────────────────────

router.get(
  '/publisher-request',
  apiLimiter,
  authRequired,
  requireExpectedCalendarAccount,
  async (req, res) => {
    try {
      const supplier = await getSupplierForUser(req.user);
      if (!supplier) {
        return res.status(403).json({ error: 'Supplier profile required' });
      }
      const requests = await dbUnified.read('public_calendar_publisher_requests', {
        throwOnError: true,
        requireCurrent: true,
      });
      const supplierRequests = requests
        .filter(r => r.supplierId === supplier.id)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return res.json({
        ok: true,
        // Only what the publishing screen needs, not the whole supplier document.
        supplier: {
          id: supplier.id,
          name: supplier.name,
          category: supplier.category,
          publicCalendarPublisherOverride:
            typeof supplier.publicCalendarPublisherOverride === 'boolean'
              ? supplier.publicCalendarPublisherOverride
              : null,
        },
        canPublish: canPublishPublicCalendar(supplier),
        requests: supplierRequests,
      });
    } catch (err) {
      logger.error('GET /public-calendar/publisher-request error:', err);
      return res.status(500).json({ error: 'Failed to fetch request status' });
    }
  }
);

router.post(
  '/publisher-request',
  writeLimiter,
  authRequired,
  requireVerifiedUser,
  requireApprovedSupplier,
  csrfProtection,
  requireExpectedCalendarAccount,
  async (req, res) => {
    try {
      const supplier = await getSupplierForUser(req.user);
      if (!supplier) {
        return res.status(403).json({ error: 'Supplier profile required' });
      }
      if (canPublishPublicCalendar(supplier)) {
        return res.status(400).json({ error: 'Supplier already has calendar publishing access' });
      }
      const reason = sanitiseText(req.body.reason, MAX_MEDIUM_TEXT_LENGTH);
      if (!reason) {
        return res
          .status(400)
          .json({ error: 'Validation failed', details: ['reason is required'] });
      }
      const supportingUrl = String(req.body.supportingUrl || '').trim();
      if (supportingUrl && !isAllowedUrl(supportingUrl)) {
        return res.status(400).json({
          error: 'Validation failed',
          details: ['supportingUrl must be a valid http or https URL'],
        });
      }
      let requestDoc = null;
      let duplicate = null;
      await withLock('public_calendar_publisher_requests', async () => {
        const requests = await dbUnified.read('public_calendar_publisher_requests', {
          throwOnError: true,
          requireCurrent: true,
        });
        duplicate = requests.find(r => r.supplierId === supplier.id && r.status === 'pending');
        if (duplicate) {
          return;
        }
        const now = new Date().toISOString();
        requestDoc = {
          id: uid('pcpr'),
          supplierId: supplier.id,
          supplierName: supplier.name,
          supplierCategory: supplier.category,
          requesterUserId: req.user.id,
          reason,
          eventTypes: sanitiseText(req.body.eventTypes, MAX_MEDIUM_TEXT_LENGTH),
          exampleEventTitle: sanitiseText(req.body.exampleEventTitle, MAX_TITLE_LENGTH),
          expectedFrequency: sanitiseText(req.body.expectedFrequency, 80),
          supportingUrl: supportingUrl.slice(0, MAX_URL_LENGTH),
          notes: sanitiseText(req.body.notes, MAX_MEDIUM_TEXT_LENGTH),
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        };
        const reqInserted = await dbUnified.insertOne(
          'public_calendar_publisher_requests',
          requestDoc
        );
        if (!reqInserted) {
          logger.error('[PUBLIC-CAL] publisher request insertOne failed', {
            supplierId: supplier.id,
          });
          throw new Error('Failed to save publishing request');
        }
      });
      if (duplicate) {
        return res.status(409).json({
          error: 'A pending calendar publishing request already exists',
          request: duplicate,
        });
      }
      return res.status(201).json({ ok: true, request: requestDoc });
    } catch (err) {
      logger.error('POST /public-calendar/publisher-request error:', err);
      return res.status(500).json({ error: 'Failed to submit publishing request' });
    }
  }
);

router.get(
  '/publisher-requests',
  apiLimiter,
  authRequired,
  requireExpectedCalendarAccount,
  async (req, res) => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin required' });
    }
    try {
      let requests = await dbUnified.read('public_calendar_publisher_requests', {
        throwOnError: true,
        requireCurrent: true,
      });
      if (req.query.status) {
        requests = requests.filter(r => r.status === req.query.status);
      }
      requests.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return res.json({ ok: true, requests, total: requests.length });
    } catch (err) {
      logger.error('GET /public-calendar/publisher-requests error:', err);
      return res.status(500).json({ error: 'Failed to fetch publishing requests' });
    }
  }
);

router.post(
  '/publisher-requests/:id/:action',
  writeLimiter,
  authRequired,
  requireVerifiedUser,
  csrfProtection,
  requireExpectedCalendarAccount,
  async (req, res) => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin required' });
    }
    const action = req.params.action;
    if (!['approve', 'reject', 'cancel'].includes(action)) {
      return res.status(400).json({ error: 'Unsupported request action' });
    }
    const status =
      action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'cancelled';
    const strict = { throwOnError: true, requireCurrent: true };
    const exact = value => (value === undefined ? { $exists: false } : value);
    const nextRevision = row =>
      new Date(Math.max(Date.now(), (Date.parse(row.updatedAt) || 0) + 1)).toISOString();
    try {
      const outcome = await dbUnified.withTransaction(
        async () => {
          const existing = await dbUnified.findOne(
            'public_calendar_publisher_requests',
            { id: req.params.id },
            strict
          );
          if (!existing) {
            return { status: 404, body: { error: 'Publishing request not found' } };
          }
          const supplier = await dbUnified.findOne(
            'suppliers',
            { id: existing.supplierId },
            strict
          );
          if (!supplier) {
            return {
              status: 409,
              body: { error: 'The trade business is no longer available. Request not changed.' },
            };
          }
          const canPublish = canPublishPublicCalendar(supplier);
          if (existing.status === status) {
            // A replay never re-grants permission after a separate deliberate withdrawal.
            return {
              status: 200,
              body: { ok: true, request: existing, changed: false, canPublish },
            };
          }
          if (existing.status !== 'pending') {
            return {
              status: 409,
              body: {
                error: `Publishing request already ${existing.status}. Current publishing permission: ${canPublish ? 'allowed' : 'read-only'}. Use the separate trade override to change access.`,
                request: existing,
                canPublish,
              },
            };
          }
          if (
            Object.hasOwn(req.body || {}, 'expectedUpdatedAt') &&
            req.body.expectedUpdatedAt !== (existing.updatedAt ?? null)
          ) {
            return {
              status: 409,
              body: {
                error: 'Publishing request changed. Refresh and review it again.',
                request: existing,
                canPublish,
              },
            };
          }
          const now = nextRevision(existing);
          const fields = {
            status,
            adminReason: sanitiseText(req.body?.reason, MAX_MEDIUM_TEXT_LENGTH),
            actionedByAdminUserId: req.user.id,
            actionedAt: now,
            updatedAt: now,
          };
          const saved = await dbUnified.updateOne(
            'public_calendar_publisher_requests',
            {
              id: existing.id,
              status: 'pending',
              updatedAt: exact(existing.updatedAt),
            },
            { $set: fields },
            strict
          );
          if (!saved) {
            throw Object.assign(
              new Error('Publishing request changed. Refresh and review it again.'),
              { calendarDecisionConflict: true }
            );
          }
          let currentSupplier = supplier;
          if (action === 'approve' && supplier.publicCalendarPublisherOverride !== true) {
            const updatedAt = nextRevision(supplier);
            const granted = await dbUnified.updateOne(
              'suppliers',
              {
                id: supplier.id,
                updatedAt: exact(supplier.updatedAt),
                publicCalendarPublisherOverride: exact(supplier.publicCalendarPublisherOverride),
              },
              { $set: { publicCalendarPublisherOverride: true, updatedAt } },
              strict
            );
            if (!granted) {
              throw new Error('Publisher grant failed');
            }
            currentSupplier = await dbUnified.findOne('suppliers', { id: supplier.id }, strict);
            if (
              !currentSupplier ||
              currentSupplier.publicCalendarPublisherOverride !== true ||
              currentSupplier.updatedAt !== updatedAt
            ) {
              throw new Error('Publisher grant could not be confirmed');
            }
          }
          const confirmed = await dbUnified.findOne(
            'public_calendar_publisher_requests',
            { id: existing.id },
            strict
          );
          if (
            !confirmed ||
            !Object.entries(fields).every(([key, value]) => confirmed[key] === value)
          ) {
            throw new Error('Publishing request decision could not be confirmed');
          }
          return {
            status: 200,
            body: {
              ok: true,
              request: confirmed,
              changed: true,
              canPublish: canPublishPublicCalendar(currentSupplier),
            },
          };
        },
        {
          requireRollback: true,
          lockCollections: ['public_calendar_publisher_requests', 'suppliers'],
        }
      );
      return res.status(outcome.status).json(outcome.body);
    } catch (err) {
      if (err.calendarDecisionConflict) {
        return res.status(409).json({ error: err.message });
      }
      logger.error('POST /public-calendar/publisher-requests/:id/:action error:', err);
      return res
        .status(err.code === 'TRANSACTION_REQUIRED' ? 503 : 500)
        .json({ error: 'Failed to update publishing request' });
    }
  }
);

// ─── Reporting ───────────────────────────────────────────────────────────────

router.post(
  '/events/:id/report',
  writeLimiter,
  authRequired,
  requireVerifiedUser,
  csrfProtection,
  requireExpectedCalendarAccount,
  async (req, res) => {
    try {
      const events = await readActivePublicCalendarEvents();
      const event = events.find(e => e.id === req.params.id || e.slug === req.params.id);
      if (!event) {
        return res.status(404).json({ error: 'Event not found' });
      }
      const reason = sanitiseText(req.body.reason, 80);
      if (!REPORT_REASONS.includes(reason)) {
        return res
          .status(400)
          .json({ error: 'Validation failed', details: ['reason is not supported'] });
      }
      const now = new Date().toISOString();
      const reportId = uid('pcer');
      const notes = sanitiseText(req.body.notes, MAX_MEDIUM_TEXT_LENGTH);
      const ticketSubject = `Public event report: ${event.title}`.slice(0, 180);
      const ticketMessage = [
        'A user reported a public calendar event.',
        `Event: ${event.title}`,
        `Event ID: ${event.id}`,
        `Reason: ${reason}`,
        notes ? `Notes: ${notes}` : '',
        `Event URL: /events/${event.slug || event.id}`,
      ]
        .filter(Boolean)
        .join('\n');
      const ticket = {
        id: uid(),
        senderId: req.user.id,
        senderType: req.user.role === 'supplier' ? 'supplier' : 'customer',
        senderName: req.user.name || req.user.firstName || req.user.email || 'NowTrades user',
        senderEmail: req.user.email || '',
        subject: ticketSubject,
        message: ticketMessage,
        status: 'open',
        priority: 'medium',
        accountTier: 'standard',
        prioritySource: 'system',
        assignedTo: null,
        lastReplyAt: now,
        lastReplyBy: req.user.role === 'supplier' ? 'supplier' : 'customer',
        responses: [],
        source: 'public_calendar_report',
        relatedReportId: reportId,
        relatedEventId: event.id,
        createdAt: now,
        updatedAt: now,
      };
      const calTicketInserted = await dbUnified.insertOne('tickets', ticket);
      if (!calTicketInserted) {
        logger.error('[PUBLIC-CAL] ticket insertOne failed', { ticketId: ticket.id });
        return res.status(500).json({ error: 'Failed to submit ticket. Please try again.' });
      }
      return res.status(201).json({
        ok: true,
        ticketId: ticket.id,
        report: {
          id: reportId,
          eventId: event.id,
          reporterUserId: req.user.id,
          reason,
          notes,
          status: 'open',
          createdAt: now,
          ticketId: ticket.id,
        },
      });
    } catch (err) {
      logger.error('POST /public-calendar/events/:id/report error:', err);
      return res.status(500).json({ error: 'Failed to report event' });
    }
  }
);

router.get(
  '/reports',
  apiLimiter,
  authRequired,
  requireExpectedCalendarAccount,
  async (req, res) => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin required' });
    }
    try {
      let reports = await dbUnified.read('public_calendar_event_reports');
      if (req.query.status && REPORT_STATUSES.includes(req.query.status)) {
        reports = reports.filter(r => r.status === req.query.status);
      }
      const events = await readActivePublicCalendarEvents();
      const eventMap = new Map(events.map(event => [event.id, event]));
      const enrichedReports = reports.map(report => {
        const event = eventMap.get(report.eventId);
        return event
          ? { ...report, eventTitle: event.title, eventSlug: event.slug, eventStatus: event.status }
          : report;
      });
      return res.json({ ok: true, reports: enrichedReports, total: enrichedReports.length });
    } catch (err) {
      logger.error('GET /public-calendar/reports error:', err);
      return res.status(500).json({ error: 'Failed to fetch reports' });
    }
  }
);

router.put(
  '/reports/:id',
  writeLimiter,
  authRequired,
  requireVerifiedUser,
  csrfProtection,
  requireExpectedCalendarAccount,
  async (req, res) => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin required' });
    }
    const status = sanitiseText(req.body.status, 40);
    if (!REPORT_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Unsupported report status' });
    }
    try {
      const existingReport = await dbUnified.findOne('public_calendar_event_reports', {
        id: req.params.id,
      });
      let updated = null;
      if (existingReport) {
        const reportUpdates = {
          status,
          adminNotes: sanitiseText(req.body.adminNotes, MAX_MEDIUM_TEXT_LENGTH),
          reviewedByAdminUserId: req.user.id,
          reviewedAt: new Date().toISOString(),
        };
        const saved = await dbUnified.updateOne(
          'public_calendar_event_reports',
          { id: req.params.id },
          { $set: reportUpdates }
        );
        if (!saved) {
          throw Error('Could not save report');
        }
        updated = { ...existingReport, ...reportUpdates };
      }
      if (!updated) {
        return res.status(404).json({ error: 'Report not found' });
      }
      return res.json({ ok: true, report: updated });
    } catch (err) {
      logger.error('PUT /public-calendar/reports/:id error:', err);
      return res.status(500).json({ error: 'Failed to update report' });
    }
  }
);

module.exports = router;
