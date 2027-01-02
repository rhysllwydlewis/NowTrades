/**
 * Quote Request Routes
 * API for managing quote requests from customers to suppliers
 */

'use strict';

const crypto = require('crypto');
const { lifecycleBlockReason } = require('../services/seoRecordLifecycle.util');
const { prepareQuotePhotos } = require('../services/quotePhotos');
const logger = require('../utils/logger');
const express = require('express');
const router = express.Router();
const dbUnified = require('../db-unified');
const { getUserFromCookie, getCurrentUserFromCookie } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter } = require('../middleware/rateLimits');
const validator = require('validator');
const { notifySupplierOfEnquiry } = require('../services/supplierEnquiryNotifier');
const { getAppWebSocketServer } = require('../utils/appWebSocket');
const { currentProfilePaths, withCurrentQuoteTargets } = require('../services/customerQuoteProfiles');
const { VALID_CATEGORIES } = require('../models/Supplier');

/** A quote request names suppliers; only this many are told, so one request cannot fan out widely. */
const MAX_SUPPLIERS_NOTIFIED = 10;

const QUOTE_RETRY_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INVALID_QUOTE_TARGET = 'One or more selected tradespeople cannot receive enquiries.';

function validQuoteRetryKey(key, user) {
  return (
    key === undefined || Boolean(user?.id && typeof key === 'string' && QUOTE_RETRY_KEY.test(key))
  );
}

function requiredQuoteText(value, max, minimum = 1) {
  return typeof value === 'string' && value.trim().length >= minimum && value.length <= max;
}

function optionalQuoteText(value, max = Infinity) {
  return (
    value === null || value === undefined || (typeof value === 'string' && value.length <= max)
  );
}

function quoteFormError(body, user) {
  const {
    name,
    email,
    eventType,
    location,
    notes,
    budget,
    eventDate,
    phone,
    suppliers,
    idempotencyKey,
  } = body;
  if (!validQuoteRetryKey(idempotencyKey, user)) {
    return 'Quote retry key requires a signed-in account and valid UUID';
  }
  if (typeof email !== 'string' || email.length > 254 || !validator.isEmail(email)) {
    return 'Valid email is required';
  }
  if (!requiredQuoteText(name, 120, 2)) {
    return 'Name is required';
  }
  if (!requiredQuoteText(eventType, 100)) {
    return 'Job type is required';
  }
  if (
    !Array.isArray(suppliers) ||
    suppliers.length === 0 ||
    suppliers.length > MAX_SUPPLIERS_NOTIFIED
  ) {
    return 'Choose between one and ten tradespeople';
  }
  if (
    ![
      requiredQuoteText(location, 100),
      requiredQuoteText(notes, 4000),
      optionalQuoteText(budget, 100),
      optionalQuoteText(eventDate),
      optionalQuoteText(phone, 40),
    ].every(Boolean)
  ) {
    return 'Enter a valid location and description of work.';
  }
  return null;
}

function cannotReceiveQuote(supplier) {
  return (
    !supplier ||
    lifecycleBlockReason(supplier) !== null ||
    supplier.ownershipStatus === 'unclaimed' ||
    supplier.isTest ||
    !supplier.ownerUserId ||
    !VALID_CATEGORIES.includes(supplier.category) ||
    !(supplier.name || supplier.businessName)
  );
}

async function resolveQuoteTargets(suppliers) {
  // The server, not a browser-supplied name/category, determines who receives the enquiry.
  const targetIds = suppliers.map(supplier => supplier && (supplier.supplierId || supplier.id));
  if (targetIds.some(id => typeof id !== 'string' || !id || id.length > 160)) {
    return { error: 'Invalid trade selection' };
  }
  const distinctIds = [...new Set(targetIds)];
  const targets = await Promise.all(distinctIds.map(id => dbUnified.findOne('suppliers', { id })));
  if (targets.some(cannotReceiveQuote)) {
    return { error: INVALID_QUOTE_TARGET };
  }
  const ownerIds = [...new Set(targets.map(supplier => supplier.ownerUserId))];
  const owners = await Promise.all(ownerIds.map(id => dbUnified.findOne('users', { id })));
  if (owners.some(owner => !owner || owner.suspended === true || owner.banned === true)) {
    return { error: INVALID_QUOTE_TARGET };
  }
  return { targets, distinctIds };
}

function quoteContactDetails(phone, eventDate) {
  let sanitizedPhone = null;
  if (phone && phone.trim().length > 0) {
    // Keep the existing allowed formatting and escape the stored public text.
    if (!/^[\d\s+\-()]+$/.test(phone) || !/\d/.test(phone)) {
      return { error: 'Invalid phone number format' };
    }
    sanitizedPhone = validator.escape(phone.trim());
  }

  const date = eventDate ? new Date(eventDate) : null;
  if (date && Number.isNaN(date.getTime())) {
    return { error: 'Invalid event date' };
  }
  return { sanitizedPhone, parsedEventDate: date };
}

function createQuoteRecord(
  { name, email, eventType, location, budget, notes },
  user,
  targets,
  details
) {
  const { sanitizedPhone, parsedEventDate } = details;
  return {
    id: `qr_${Date.now()}_${crypto.randomUUID()}`,
    userId: user?.id || null,
    name: validator.escape(name.trim()),
    email: validator.normalizeEmail(email),
    phone: sanitizedPhone,
    eventType: validator.escape(eventType.trim()),
    eventDate: parsedEventDate ? parsedEventDate.toISOString() : null,
    location: location ? validator.escape(location.trim()) : null,
    budget: budget ? validator.escape(budget.trim()) : null,
    notes: notes ? validator.escape(notes.trim()) : null,
    suppliers: targets.map(s => ({
      supplierId: validator.escape(s.id),
      supplierName: validator.escape(s.name || s.businessName),
      category: validator.escape(s.category),
    })),
    status: 'pending',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * POST /api/quote-requests
 * Create a new quote request
 */
router.post('/', writeLimiter, csrfProtection, async (req, res) => {
  try {
    const { phone, eventDate, suppliers, idempotencyKey } = req.body;
    const signed = await getUserFromCookie(req);
    const user = signed ? await getCurrentUserFromCookie(req) : null;
    // Guests can request quotes, but a revoked/restricted signed account must
    // not silently become an attributed or anonymous request.
    if (signed && !user) {
      return res
        .status(401)
        .json({ success: false, error: 'Sign in again before submitting a quote.' });
    }

    const formError = quoteFormError(req.body, user);
    if (formError) {
      return res.status(400).json({ success: false, error: formError });
    }

    const { targets, distinctIds, error: targetError } = await resolveQuoteTargets(suppliers);
    if (targetError) {
      return res.status(400).json({ success: false, error: targetError });
    }

    const {
      sanitizedPhone,
      parsedEventDate,
      error: contactError,
    } = quoteContactDetails(phone, eventDate);
    if (contactError) {
      return res.status(400).json({ success: false, error: contactError });
    }

    const photos = await prepareQuotePhotos(req.body.photos).catch(() => null);
    if (!photos) {
      return res.status(400).json({
        success: false,
        error: 'Choose up to three smaller JPEG photos or remove them and try again.',
      });
    }

    // Recheck before the write: validation and supplier resolution may have
    // taken time while a password reset or suspension revoked the account.
    if (user && !(await getCurrentUserFromCookie(req))) {
      return res
        .status(401)
        .json({ success: false, error: 'Sign in again before submitting a quote.' });
    }
    const quoteRequest = createQuoteRecord(req.body, user, targets, {
      sanitizedPhone,
      parsedEventDate,
    });
    if (photos.length) {
      quoteRequest.jobPhotos = photos;
      quoteRequest.photoRecipients = targets.map(s => ({ id: s.id, owner: s.ownerUserId }));
    }
    const response = (quote, receiptOutcome) =>
      res.json({
        success: true,
        message: 'Quote request submitted successfully',
        receiptOutcome,
        data: { quoteRequestId: quote.id, suppliersCount: quote.suppliers.length },
      });
    if (idempotencyKey !== undefined) {
      const scope = crypto
        .createHash('sha256')
        .update(JSON.stringify([user.id, idempotencyKey.toLowerCase()]))
        .digest('hex');
      const fingerprint = crypto
        .createHash('sha256')
        .update(
          JSON.stringify([
            quoteRequest.name,
            quoteRequest.email,
            quoteRequest.phone,
            quoteRequest.eventType,
            quoteRequest.eventDate,
            quoteRequest.location,
            quoteRequest.budget,
            quoteRequest.notes,
            [...distinctIds].sort(),
            // Preserve the original fingerprint for requests without photos.
            ...(photos.length ? [req.body.photos] : []),
          ])
        )
        .digest('hex');
      const saved = await dbUnified.insertIfAbsent(
        'quoteRequests',
        { userId: user.id, retryScope: scope },
        { ...quoteRequest, retryScope: scope, retryFingerprint: fingerprint }
      );
      if (!saved.inserted) {
        if (saved.document.retryFingerprint !== fingerprint) {
          return res.status(409).json({
            success: false,
            error: 'This retry key is already used for a different quote',
          });
        }
        return response(saved.document, 'replayed');
      }
    } else {
      const saved = await dbUnified.insertOne('quoteRequests', quoteRequest);
      if (!saved) {
        return res
          .status(500)
          .json({ success: false, error: 'Failed to submit quote request. Please try again.' });
      }
    }

    // Tell each supplier asked (bell and one email). Never blocks or fails the submission. A
    // supplier named twice is told once.
    const websocketServer = getAppWebSocketServer(req);
    const supplierIds = new Set(
      quoteRequest.suppliers.map(target => validator.unescape(target.supplierId)).filter(Boolean)
    );
    [...supplierIds].slice(0, MAX_SUPPLIERS_NOTIFIED).forEach(supplierId => {
      notifySupplierOfEnquiry(
        {
          supplierId,
          kind: 'quote',
          senderName: quoteRequest.name,
          message: [quoteRequest.eventType, quoteRequest.notes].filter(Boolean).join(': '),
        },
        { websocketServer }
      );
    });

    return response(quoteRequest, 'new');
  } catch (error) {
    logger.error('Create quote request error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to submit quote request',
    });
  }
});

/** A dashboard request remains bound to the account that opened its private panel. */
function quoteReadAccountMatches(req, user) {
  const expected = req.get('X-Quote-Account');
  return expected === undefined || expected === user.id;
}

function changedQuoteAccount(res) {
  return res.status(409).json({
    success: false,
    code: 'SESSION_CHANGED',
    error: 'The signed-in account changed. Reopen your quote history.',
  });
}

async function customerQuoteView(records) {
  let paths = new Map();
  try {
    paths = await currentProfilePaths(dbUnified, records);
  } catch (error) {
    // Preserve the customer's owned quote history even when the profile lookup
    // is temporarily unavailable; don't guess at a destination.
    logger.warn('Quote profile links unavailable:', error.message);
  }
  return records.map(quote => withCurrentQuoteTargets(quote, paths));
}

/**
 * GET /api/quote-requests
 * Get user's quote requests (requires authentication via cookie)
 */
router.get('/', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const user = await getCurrentUserFromCookie(req);

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
    }

    if (!quoteReadAccountMatches(req, user)) {
      return changedQuoteAccount(res);
    }

    const quoteRequests =
      (await dbUnified.find('quoteRequests', { userId: user.id }, { throwOnError: true })) || [];
    const userRequests = quoteRequests
      .filter(qr => qr.userId === user.id)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return res.json({
      success: true,
      data: { requests: await customerQuoteView(userRequests) },
    });
  } catch (error) {
    logger.error('Get quote requests error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve quote requests',
    });
  }
});

/**
 * GET /api/quote-requests/:id
 * Get a specific quote request (requires authentication)
 */
router.get('/:id', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const user = await getCurrentUserFromCookie(req);

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
    }

    if (!quoteReadAccountMatches(req, user)) {
      return changedQuoteAccount(res);
    }
    const { id } = req.params;
    const request = await dbUnified.findOne('quoteRequests', { id }, { throwOnError: true });

    if (!request) {
      return res.status(404).json({
        success: false,
        error: 'Quote request not found',
      });
    }

    // Only allow user to view their own requests
    if (request.userId !== user.id) {
      return res.status(403).json({
        success: false,
        error: 'Access denied',
      });
    }

    const [view] = await customerQuoteView([request]);
    return res.json({
      success: true,
      data: { request: view },
    });
  } catch (error) {
    logger.error('Get quote request error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve quote request',
    });
  }
});

module.exports = router;
