/**
 * Newsletter Routes
 * Handles newsletter subscription with double opt-in confirmation
 * Public endpoints (no auth required)
 */

'use strict';

const express = require('express');
const logger = require('../utils/logger');
const router = express.Router();
const crypto = require('crypto');
const validator = require('validator');
const dbUnified = require('../db-unified');
const { unsubscribeMarketingEmail } = require('../services/marketingUnsubscribe.service');
const postmark = require('../utils/postmark');
const rateLimit = require('express-rate-limit');
const { tokenLinkLimiter } = require('../middleware/rateLimits');

// Rate limiter for newsletter endpoints (5 requests per hour per IP)
const newsletterLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  message: 'Too many subscription attempts. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * POST /api/newsletter/subscribe
 * Subscribe to newsletter with double opt-in
 * Body: { email: string, source?: string }
 */
router.post('/subscribe', newsletterLimiter, async (req, res) => {
  try {
    const { email, source = 'homepage' } = req.body;

    // Validate email
    if (!email || !validator.isEmail(email)) {
      return res.status(400).json({
        error: 'Invalid email address',
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check if email already exists
    const subscribers = await dbUnified.read('newsletterSubscribers', {
      throwOnError: true,
      requireCurrent: true,
    });
    const existingSubscriber = subscribers.find(s => s.email === normalizedEmail);

    // Generate confirmation token (20 bytes = 40 hex chars, URL-safe)
    const confirmToken = crypto.randomBytes(20).toString('hex');
    const confirmTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    if (existingSubscriber) {
      if (existingSubscriber.status === 'active') {
        return res.json({
          success: true,
          message: 'You are already subscribed to our newsletter',
        });
      }

      // A deliberate new subscribe creates a new pending confirmation. The
      // superseded link cannot confirm a later subscription.
      const saved = await dbUnified.updateOne(
        'newsletterSubscribers',
        { id: existingSubscriber.id, status: existingSubscriber.status },
        {
          $set: {
            confirmToken,
            confirmTokenExpiry,
            status: 'pending-confirmation',
            source,
            updatedAt: new Date().toISOString(),
          },
        },
        { throwOnError: true }
      );
      if (!saved) {
        return res.status(409).json({ error: 'Subscription changed. Please try again.' });
      }
    } else {
      // Create new subscriber
      const newSubscriber = {
        id: crypto.randomUUID(),
        email: normalizedEmail,
        status: 'pending-confirmation',
        confirmToken,
        confirmTokenExpiry,
        subscribedAt: new Date().toISOString(),
        confirmedAt: null,
        unsubscribedAt: null,
        source,
        ipAddress: req.ip || null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const nlInserted = await dbUnified.insertOne('newsletterSubscribers', newSubscriber);
      if (!nlInserted) {
        logger.error('[NEWSLETTER] insertOne failed', { email: newSubscriber.email });
        return res.status(500).json({ error: 'Failed to subscribe. Please try again.' });
      }
    }

    // Send confirmation email
    const baseUrl =
      process.env.NEWSLETTER_CONFIRM_BASE_URL ||
      process.env.BASE_URL ||
      process.env.APP_BASE_URL ||
      'https://nowtrades.com';
    const confirmLink = `${baseUrl}/newsletter/confirm?token=${confirmToken}`;

    try {
      await postmark.sendMail({
        to: normalizedEmail,
        subject: 'Confirm your NowTrades newsletter subscription',
        template: 'newsletter-confirm',
        templateData: {
          confirmLink,
        },
        from: postmark.FROM_INFO,
        messageStream: 'outbound',
      });
    } catch (emailError) {
      logger.error('Failed to send confirmation email:', emailError);
      // Return error to user so they know email failed
      return res.status(500).json({
        error: 'Failed to send confirmation email. Please try again later.',
      });
    }

    res.json({
      success: true,
      message: 'Please check your email to confirm your subscription',
    });
  } catch (error) {
    logger.error('Newsletter subscription error:', error);
    res.status(500).json({
      error: 'Failed to process subscription. Please try again later.',
    });
  }
});

/**
 * GET /api/newsletter/confirm
 * Confirm newsletter subscription via email link
 * Query: token=xxx
 */
router.get('/confirm', tokenLinkLimiter, async (req, res) => {
  try {
    const { token } = req.query;

    if (typeof token !== 'string' || !token) {
      return res.redirect('/newsletter/expired');
    }

    const subscribers = await dbUnified.read('newsletterSubscribers', {
      throwOnError: true,
      requireCurrent: true,
    });
    const subscriber = subscribers.find(s => s.confirmToken === token);
    const now = new Date();
    const expiry = subscriber && Date.parse(subscriber.confirmTokenExpiry);
    if (
      !subscriber ||
      subscriber.status !== 'pending-confirmation' ||
      !Number.isFinite(expiry) ||
      expiry <= now.getTime()
    ) {
      return res.redirect('/newsletter/expired');
    }

    // The same current pending token must still be present when the write
    // takes place. A cancellation or another explicit signup invalidates it.
    const confirmedAt = now.toISOString();
    const saved = await dbUnified.updateOne(
      'newsletterSubscribers',
      {
        id: subscriber.id,
        status: 'pending-confirmation',
        confirmToken: token,
        confirmTokenExpiry: subscriber.confirmTokenExpiry,
      },
      {
        $set: {
          status: 'active',
          confirmedAt,
          confirmToken: null,
          confirmTokenExpiry: null,
          updatedAt: confirmedAt,
        },
      },
      { throwOnError: true }
    );
    if (!saved) {
      return res.redirect('/newsletter/expired');
    }

    // The confirmation was persisted. A subsequent unsubscribe or replacement
    // must not trigger a stale welcome handoff.
    try {
      const latest = (
        await dbUnified.read('newsletterSubscribers', {
          throwOnError: true,
          requireCurrent: true,
        })
      ).find(item => item.id === subscriber.id);
      if (latest?.status !== 'active' || latest.confirmedAt !== confirmedAt) {
        return res.redirect('/newsletter/expired');
      }
      const baseUrl = process.env.APP_BASE_URL || process.env.BASE_URL || 'https://nowtrades.com';
      await postmark.sendMail({
        to: subscriber.email,
        subject: 'Welcome to the NowTrades newsletter',
        template: 'newsletter-welcome',
        templateData: {
          email: subscriber.email,
          unsubscribeLink: `${baseUrl}/newsletter/unsubscribe?email=${encodeURIComponent(subscriber.email)}`,
        },
        from: postmark.FROM_INFO,
        messageStream: 'outbound',
      });
    } catch (emailError) {
      logger.error('Failed to send welcome email:', emailError);
      // Continue anyway - subscription is confirmed
    }

    res.redirect('/newsletter/confirmed');
  } catch (error) {
    logger.error('Newsletter confirmation error:', error);
    res.redirect('/newsletter/expired');
  }
});

/**
 * POST /api/newsletter/unsubscribe
 * Unsubscribe from newsletter
 * Body: { email: string }
 */
// No token/ownership proof is required here (matches the one-click
// unsubscribe pattern elsewhere) — the rate limit is the only defence
// against scripted mass opt-out of arbitrary known emails.
router.post('/unsubscribe', tokenLinkLimiter, async (req, res) => {
  try {
    const { email } = req.body;

    if (!email || !validator.isEmail(email)) {
      return res.status(400).json({
        error: 'Invalid email address',
      });
    }

    await unsubscribeMarketingEmail(email);

    res.json({
      success: true,
      message: 'Successfully unsubscribed from newsletter',
    });
  } catch (error) {
    logger.error('Newsletter unsubscribe error:', error);
    res.status(500).json({
      error: 'Failed to unsubscribe. Please try again later.',
    });
  }
});

module.exports = router;
