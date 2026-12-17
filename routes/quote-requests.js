/**
 * Quote Request Routes
 * API for managing quote requests from customers to suppliers
 */

'use strict';

const crypto = require('crypto');
const logger = require('../utils/logger');
const express = require('express');
const router = express.Router();
const dbUnified = require('../db-unified');
const { getUserFromCookie } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { writeLimiter } = require('../middleware/rateLimits');
const validator = require('validator');
const { notifySupplierOfEnquiry } = require('../services/supplierEnquiryNotifier');
const { getAppWebSocketServer } = require('../utils/appWebSocket');
const { VALID_CATEGORIES } = require('../models/Supplier');

/** A quote request names suppliers; only this many are told, so one request cannot fan out widely. */
const MAX_SUPPLIERS_NOTIFIED = 10;

/**
 * POST /api/quote-requests
 * Create a new quote request
 */
router.post('/', writeLimiter, csrfProtection, async (req, res) => {
  try {
    const {
      name,
      email,
      phone,
      eventType,
      eventDate,
      location,
      budget,
      notes,
      suppliers,
      idempotencyKey,
    } = req.body;

    // Get user if authenticated
    const user = await getUserFromCookie(req);

    if (
      idempotencyKey !== undefined &&
      (!user?.id ||
        typeof idempotencyKey !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          idempotencyKey
        ))
    ) {
      return res
        .status(400)
        .json({
          success: false,
          error: 'Quote retry key requires a signed-in account and valid UUID',
        });
    }

    // Validate required fields
    if (typeof email !== 'string' || email.length > 254 || !validator.isEmail(email)) {
      return res.status(400).json({
        success: false,
        error: 'Valid email is required',
      });
    }

    if (typeof name !== 'string' || name.trim().length < 2 || name.length > 120) {
      return res.status(400).json({
        success: false,
        error: 'Name is required',
      });
    }

    if (typeof eventType !== 'string' || eventType.trim().length === 0 || eventType.length > 100) {
      return res.status(400).json({
        success: false,
        error: 'Job type is required',
      });
    }

    if (
      !Array.isArray(suppliers) ||
      suppliers.length === 0 ||
      suppliers.length > MAX_SUPPLIERS_NOTIFIED
    ) {
      return res.status(400).json({
        success: false,
        error: 'Choose between one and ten tradespeople',
      });
    }

    if (
      typeof location !== 'string' ||
      !location.trim() ||
      location.length > 100 ||
      typeof notes !== 'string' ||
      !notes.trim() ||
      notes.length > 4000 ||
      (budget !== null &&
        budget !== undefined &&
        (typeof budget !== 'string' || budget.length > 100)) ||
      (eventDate !== null && eventDate !== undefined && typeof eventDate !== 'string') ||
      (phone !== null && phone !== undefined && (typeof phone !== 'string' || phone.length > 40))
    ) {
      return res
        .status(400)
        .json({ success: false, error: 'Enter a valid location and description of work.' });
    }
    // The server, not a browser-supplied name/category, determines who receives the enquiry.
    const targetIds = suppliers.map(s => s && (s.supplierId || s.id));
    if (targetIds.some(id => typeof id !== 'string' || !id || id.length > 160)) {
      return res.status(400).json({ success: false, error: 'Invalid trade selection' });
    }
    const distinctIds = [...new Set(targetIds)];
    const targets = await Promise.all(
      distinctIds.map(id => dbUnified.findOne('suppliers', { id }))
    );
    if (
      targets.some(
        s =>
          !s ||
          s.approved !== true ||
          s.isTest ||
          !s.ownerUserId ||
          !VALID_CATEGORIES.includes(s.category) ||
          !(s.name || s.businessName)
      )
    ) {
      return res.status(400).json({
        success: false,
        error: 'One or more selected tradespeople cannot receive enquiries.',
      });
    }
    const ownerIds = [...new Set(targets.map(s => s.ownerUserId))];
    const owners = await Promise.all(ownerIds.map(id => dbUnified.findOne('users', { id })));
    if (owners.some(owner => !owner || owner.suspended === true || owner.banned === true)) {
      return res.status(400).json({
        success: false,
        error: 'One or more selected tradespeople cannot receive enquiries.',
      });
    }
    // Validate and sanitize phone if provided
    let sanitizedPhone = null;
    if (phone && phone.trim().length > 0) {
      // Basic phone validation - should contain only digits, spaces, +, -, ()
      if (!/^[\d\s+\-()]+$/.test(phone)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid phone number format',
        });
      }
      sanitizedPhone = validator.escape(phone.trim());
    }

    // Validate event date if provided
    let parsedEventDate = null;
    if (eventDate) {
      parsedEventDate = new Date(eventDate);
      if (isNaN(parsedEventDate.getTime())) {
        return res.status(400).json({
          success: false,
          error: 'Invalid event date',
        });
      }
    }

    // Create quote request
    const quoteRequest = {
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

    const response = quote =>
      res.json({
        success: true,
        message: 'Quote request submitted successfully',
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
          return res
            .status(409)
            .json({
              success: false,
              error: 'This retry key is already used for a different quote',
            });
        }
        return response(saved.document);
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

    return response(quoteRequest);
  } catch (error) {
    logger.error('Create quote request error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to submit quote request',
    });
  }
});

/**
 * GET /api/quote-requests
 * Get user's quote requests (requires authentication via cookie)
 */
router.get('/', async (req, res) => {
  try {
    const user = await getUserFromCookie(req);

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
    }

    const quoteRequests = (await dbUnified.read('quoteRequests')) || [];
    const userRequests = quoteRequests
      .filter(qr => qr.userId === user.id)
      .map(publicQuote)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    res.json({
      success: true,
      data: { requests: userRequests },
    });
  } catch (error) {
    logger.error('Get quote requests error:', error);
    res.status(500).json({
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
  try {
    const user = await getUserFromCookie(req);

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
    }

    const { id } = req.params;
    const quoteRequests = (await dbUnified.read('quoteRequests')) || [];
    const request = quoteRequests.find(qr => qr.id === id);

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

    res.json({
      success: true,
      data: { request: publicQuote(request) },
    });
  } catch (error) {
    logger.error('Get quote request error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to retrieve quote request',
    });
  }
});

function publicQuote(quote) {
  const result = { ...quote };
  delete result.retryScope;
  delete result.retryFingerprint;
  return result;
}

module.exports = router;
