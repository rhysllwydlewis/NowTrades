/**
 * Profile Routes
 * Handles user profile management and avatar uploads
 */

'use strict';

const express = require('express');
const multer = require('multer');
const logger = require('../utils/logger');
const validator = require('validator');

const dbUnified = require('../db-unified');
const { authRequired } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { settingsAccountAuth } = require('../middleware/settingsAccount');
const { writeLimiter, uploadLimiter, apiLimiter } = require('../middleware/rateLimits');
const photoUpload = require('../photo-upload');
const catalogCache = require('../services/catalogCache');
const { clearSearchCache } = require('../middleware/searchCache');
const { isSafePublicImageUrl } = require('../services/publicSupplierAvatar.service');
const { deleteUserAndOwnedData } = require('../services/adminUserDeletion.service');
const { SUPPLIER_AVATAR_FIELDS } = require('../utils/supplierProfilePhoto');

const router = express.Router();
const accountAuth = settingsAccountAuth(authRequired);

// Use shared photo upload configuration for avatars (memory storage)
// This ensures consistent validation and security across all uploads
const avatarUpload = photoUpload.upload;

async function invalidateAvatarDependentCaches(app) {
  const seoRouter = app?.locals?.publicSupplierSeoRouter;
  if (seoRouter && typeof seoRouter.invalidateSupplierCache === 'function') {
    seoRouter.invalidateSupplierCache();
  }
  await Promise.all([
    clearSearchCache().catch(err =>
      logger.warn('Failed to clear search cache after avatar change:', err.message)
    ),
    catalogCache
      .invalidate()
      .catch(err =>
        logger.warn('Failed to invalidate catalog cache after avatar change:', err.message)
      ),
  ]);
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function supplierBelongsToUser(supplier, user) {
  if (!supplier || !user) {
    return false;
  }
  const ownerId = supplier.ownerUserId || supplier.userId || supplier.createdByUserId;
  if (ownerId) {
    // An explicit owner id is authoritative once set: a matching email must
    // never let a different account claim (and rewrite) someone else's
    // already-owned supplier record.
    return ownerId === user.id;
  }
  // Email match is only a fallback for legacy records with no owner id at all.
  const userEmail = normalizeEmail(user.email);
  return Boolean(
    userEmail &&
    [supplier.email, supplier.ownerEmail, supplier.contactEmail]
      .map(normalizeEmail)
      .some(email => email === userEmail)
  );
}

async function syncSupplierAvatarFieldsForUser(user, avatarUrl, ownedSuppliers) {
  if (!user || !user.id) {
    return;
  }
  const updates =
    ownedSuppliers ||
    (await dbUnified.read('suppliers')).filter(supplier => supplierBelongsToUser(supplier, user));
  for (const supplier of updates) {
    const $set = { updatedAt: new Date().toISOString() };
    if (!supplier.ownerUserId) {
      $set.ownerUserId = user.id;
    }
    const update = { $set };
    if (avatarUrl) {
      $set.profilePhotoUrl = avatarUrl;
      $set.avatarUrl = avatarUrl;
      $set.displayAvatarUrl = avatarUrl;
      if (isSafePublicImageUrl(avatarUrl)) {
        $set.publicProfileAvatarUrl = avatarUrl;
      }
    } else {
      update.$unset = Object.fromEntries(SUPPLIER_AVATAR_FIELDS.map(field => [field, '']));
    }
    const saved = await dbUnified.updateOne('suppliers', { id: supplier.id }, update);
    if (saved === false) {
      throw new Error('Failed to save supplier profile photo');
    }
  }
}

/**
 * Keeps a supplier's public display name in step with the business name on
 * their account. New suppliers are provisioned with their public `name`
 * defaulted to their personal account name when no company name was given
 * at signup (see supplierProfileProvisioning.service.js) — so once they add
 * or change a real business name here, every public surface keyed off
 * `supplier.name` (search cards, profile hero, avatar initials/color)
 * should pick it up without a separate edit to the supplier profile.
 *
 * Only fires on a non-empty company name — clearing it intentionally does
 * NOT blank out the supplier's public name, since falling back to the
 * person's name is the desired behaviour, not an empty listing title.
 */
async function syncSupplierBusinessNameForUser(user, companyName) {
  const trimmed = typeof companyName === 'string' ? companyName.trim() : '';
  if (!user || !user.id || !trimmed) {
    return;
  }
  const suppliers = await dbUnified.read('suppliers');
  const updates = suppliers.filter(supplier => supplierBelongsToUser(supplier, user));
  for (const supplier of updates) {
    if (supplier.name === trimmed) {
      continue;
    }
    const wrote = await dbUnified.updateOne(
      'suppliers',
      { id: supplier.id },
      { $set: { name: trimmed, updatedAt: new Date().toISOString() } }
    );
    if (!wrote) {
      // updateOne resolves false rather than throwing on failure — surface it
      // so a supplier that silently kept its old public name is discoverable,
      // even though the account's own company field already saved.
      logger.error('Failed to sync supplier public name from account company name', {
        userId: user.id,
        supplierId: supplier.id,
      });
    }
  }
}

/**
 * GET /api/profile
 * Get current user's profile
 */
router.get('/', apiLimiter, accountAuth, async (req, res) => {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const user = await dbUnified.findOne('users', { id: req.user.id });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Return profile without sensitive data
    return res.json({
      id: user.id,
      name: user.name,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phone: user.phone || null,
      role: user.role,
      location: user.location,
      postcode: user.postcode,
      company: user.company,
      jobTitle: user.jobTitle,
      website: user.website,
      socials: user.socials || {},
      avatarUrl: user.avatarUrl,
      badges: user.badges || [],
      isPro: user.isPro || false,
      proExpiresAt: user.proExpiresAt || null,
    });
  } catch (err) {
    logger.error('Error fetching profile:', err);
    return res.status(500).json({ error: 'Failed to fetch profile' });
  }
});

function validateNameUpdates(body, user) {
  const { firstName, lastName } = body;
  const profileUpdates = {};
  // Validate required fields
  if (firstName !== undefined) {
    if (!firstName || !String(firstName).trim()) {
      return { error: 'First name is required' };
    }
    profileUpdates.firstName = String(firstName).trim().slice(0, 40);
  }

  if (lastName !== undefined) {
    if (!lastName || !String(lastName).trim()) {
      return { error: 'Last name is required' };
    }
    profileUpdates.lastName = String(lastName).trim().slice(0, 40);
  }

  // Update full name if first or last name changed
  if (firstName !== undefined || lastName !== undefined) {
    const newFirstName = profileUpdates.firstName ?? user.firstName ?? '';
    const newLastName = profileUpdates.lastName ?? user.lastName ?? '';
    profileUpdates.name = `${newFirstName} ${newLastName}`.trim().slice(0, 80);
  }

  return { profileUpdates };
}

function validateContactUpdates(body, user) {
  const { location, company, postcode, jobTitle, phone } = body;
  const profileUpdates = {};
  if (location !== undefined) {
    profileUpdates.location = location ? String(location).trim().slice(0, 100) : null;
  }

  // Role-specific validation
  if (user.role === 'supplier' && company !== undefined) {
    if (!company || !String(company).trim()) {
      return { error: 'Company name is required for suppliers' };
    }
    profileUpdates.company = String(company).trim().slice(0, 100);
  } else if (company !== undefined) {
    profileUpdates.company = company ? String(company).trim().slice(0, 100) : null;
  }

  // Optional fields
  if (postcode !== undefined) {
    profileUpdates.postcode = postcode ? String(postcode).trim().slice(0, 10) : null;
  }

  if (jobTitle !== undefined) {
    profileUpdates.jobTitle = jobTitle ? String(jobTitle).trim().slice(0, 100) : null;
  }

  const phoneResult = validatePhoneUpdate(phone);
  if (phoneResult.error) {
    return phoneResult;
  }
  Object.assign(profileUpdates, phoneResult.profileUpdates);

  return { profileUpdates };
}

function validatePhoneUpdate(phone) {
  const profileUpdates = {};
  // Optional phone field
  if (phone !== undefined) {
    if (phone && String(phone).trim()) {
      // People write numbers with spaces, brackets and dashes ("07700 900123"); the validator
      // accepts only the bare digits, so check, and keep, the number without them.
      const compactPhone = String(phone)
        .trim()
        .replace(/[\s().-]/g, '')
        .slice(0, 20);
      if (!validator.isMobilePhone(compactPhone, 'any', { strictMode: false })) {
        return { error: 'Invalid phone number format' };
      }
      profileUpdates.phone = compactPhone;
    } else {
      profileUpdates.phone = null;
    }
  }
  return { profileUpdates };
}

// Allowed hostnames per social platform for validation
const SOCIAL_PLATFORM_HOSTS = {
  instagram: ['instagram.com', 'www.instagram.com'],
  facebook: ['facebook.com', 'www.facebook.com', 'fb.com', 'www.fb.com'],
  twitter: ['twitter.com', 'www.twitter.com', 'x.com', 'www.x.com'],
  linkedin: ['linkedin.com', 'www.linkedin.com'],
};

// Sanitize and validate URLs
const sanitizeUrl = (url, platform) => {
  if (!url) {
    return null;
  }
  const trimmed = String(url).trim();
  if (!trimmed) {
    return null;
  }
  if (!validator.isURL(trimmed, { require_protocol: false })) {
    throw new Error('Invalid URL format');
  }
  // Per-platform hostname validation (optional but enforced when a URL is provided)
  if (platform && SOCIAL_PLATFORM_HOSTS[platform]) {
    try {
      const urlWithProtocol = trimmed.startsWith('http') ? trimmed : `https://${trimmed}`;
      const parsed = new URL(urlWithProtocol);
      const hostname = parsed.hostname.toLowerCase();
      if (!SOCIAL_PLATFORM_HOSTS[platform].includes(hostname)) {
        throw new Error(
          `URL must be a valid ${platform} link (e.g. ${SOCIAL_PLATFORM_HOSTS[platform][0]})`
        );
      }
    } catch (parseErr) {
      if (parseErr.message.includes('must be a valid')) {
        throw parseErr;
      }
      // If URL parsing fails for other reasons, fall through (URL was validated above)
    }
  }
  return trimmed;
};

function validateLinkUpdates(body) {
  const { website, socials } = body;
  const profileUpdates = {};
  if (website !== undefined) {
    try {
      profileUpdates.website = sanitizeUrl(website);
    } catch {
      return { error: 'Invalid website URL' };
    }
  }

  if (socials !== undefined) {
    try {
      profileUpdates.socials = {
        instagram: sanitizeUrl(socials.instagram, 'instagram'),
        facebook: sanitizeUrl(socials.facebook, 'facebook'),
        twitter: sanitizeUrl(socials.twitter, 'twitter'),
        linkedin: sanitizeUrl(socials.linkedin, 'linkedin'),
      };
    } catch (error) {
      return { error: error.message || 'Invalid social media URL' };
    }
  }

  return { profileUpdates };
}

/**
 * PUT /api/profile
 * Update current user's profile
 */
router.put('/', writeLimiter, accountAuth, csrfProtection, async (req, res) => {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const body = req.body || {};

    const user = await dbUnified.findOne('users', { id: req.user.id });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    const identity = validateNameUpdates(body, user);
    if (identity.error) {
      return res.status(400).json({ error: identity.error });
    }
    const contact = validateContactUpdates(body, user);
    if (contact.error) {
      return res.status(400).json({ error: contact.error });
    }
    const links = validateLinkUpdates(body);
    if (links.error) {
      return res.status(400).json({ error: links.error });
    }
    const profileUpdates = {
      ...identity.profileUpdates,
      ...contact.profileUpdates,
      ...links.profileUpdates,
    };

    profileUpdates.updatedAt = new Date().toISOString();
    await dbUnified.updateOne('users', { id: req.user.id }, { $set: profileUpdates });

    if (user.role === 'supplier' && profileUpdates.company) {
      await syncSupplierBusinessNameForUser(user, profileUpdates.company);
      await invalidateAvatarDependentCaches(req.app);
    }

    // Build the response from merged data
    const updated = { ...user, ...profileUpdates };
    return res.json({
      ok: true,
      message: 'Profile saved successfully',
      profile: {
        id: updated.id,
        name: updated.name,
        firstName: updated.firstName,
        lastName: updated.lastName,
        email: updated.email,
        phone: updated.phone || null,
        role: updated.role,
        location: updated.location,
        postcode: updated.postcode,
        company: updated.company,
        jobTitle: updated.jobTitle,
        website: updated.website,
        socials: updated.socials || {},
        avatarUrl: updated.avatarUrl,
        badges: updated.badges || [],
      },
    });
  } catch (err) {
    logger.error('Error updating profile:', err);
    return res.status(500).json({ error: 'Failed to update profile' });
  }
});

/**
 * POST /api/profile/avatar
 * Upload or replace user avatar
 * Uses hardened upload pipeline with magic-byte validation and metadata stripping
 */
router.post('/avatar', uploadLimiter, accountAuth, csrfProtection, (req, res) => {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  return avatarUpload.single('avatar')(req, res, async err => {
    // Handle multer errors with consistent JSON responses
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          const maxSizeMB = Math.floor(photoUpload.MAX_FILE_SIZE_AVATAR / 1024 / 1024);
          return res.status(413).json({ error: `File too large. Maximum size is ${maxSizeMB}MB` });
        }
        return res.status(400).json({ error: err.message });
      }
      return res.status(400).json({ error: err.message });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    try {
      // Process avatar using hardened upload pipeline
      // This includes: magic-byte validation, pixel limits, metadata stripping
      // Use square cover crop (400x400) for avatars
      const images = await photoUpload.processAndSaveImage(
        req.file.buffer,
        `avatar-${req.user.id}.jpg`,
        'avatar', // Use avatar-specific size limits
        { ownerUserId: req.user.id, uploadedBy: req.user.id }
      );

      const user = await dbUnified.findOne('users', { id: req.user.id });

      // Update user avatar URL (use optimized version which is square 400x400)
      const saved = await dbUnified.updateOne(
        'users',
        { id: req.user.id },
        {
          $set: {
            avatarUrl: images.optimized,
            updatedAt: new Date().toISOString(),
          },
        }
      );
      if (saved === false) {
        throw new Error('Failed to save account avatar');
      }

      await syncSupplierAvatarFieldsForUser(user || req.user, images.optimized);
      await invalidateAvatarDependentCaches(req.app);

      return res.json({
        ok: true,
        avatarUrl: images.optimized,
      });
    } catch (processError) {
      logger.error('Avatar upload failed:', processError);

      // Handle validation errors with appropriate status codes
      if (processError.name === 'ValidationError') {
        return res.status(400).json({
          error: processError.message,
          details: processError.details,
        });
      }

      return res.status(500).json({ error: 'Failed to save avatar image' });
    }
  });
});

/**
 * DELETE /api/profile/avatar
 * Delete user avatar
 */
router.delete('/avatar', writeLimiter, accountAuth, csrfProtection, async (req, res) => {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const user = await dbUnified.findOne('users', { id: req.user.id });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const suppliers = (await dbUnified.read('suppliers')).filter(supplier =>
      supplierBelongsToUser(supplier, user)
    );
    const hasSupplierPhoto = suppliers.some(supplier =>
      SUPPLIER_AVATAR_FIELDS.some(field => supplier[field])
    );
    if (!user.avatarUrl && !hasSupplierPhoto) {
      return res.status(404).json({ error: 'No avatar to delete' });
    }

    // Remove avatar URL from user
    const saved = await dbUnified.updateOne(
      'users',
      { id: req.user.id },
      {
        $set: { updatedAt: new Date().toISOString() },
        $unset: { avatarUrl: '' },
      }
    );
    if (saved === false) {
      throw new Error('Failed to remove account avatar');
    }

    await syncSupplierAvatarFieldsForUser(user, null, suppliers);

    // Persist removal before deleting the file, so a failed database write leaves
    // the existing image available for retry. Legacy URLs may be shared gallery
    // images or logos, so only clean up the account avatar's unshared file.
    if (user.avatarUrl && !suppliers.some(supplier => supplier.logo === user.avatarUrl)) {
      try {
        await photoUpload.deleteImage(user.avatarUrl);
      } catch (deleteErr) {
        logger.error('Failed to delete avatar file:', deleteErr);
      }
    }
    await invalidateAvatarDependentCaches(req.app);

    return res.json({ ok: true });
  } catch (err) {
    logger.error('Error deleting avatar:', err);
    return res.status(500).json({ error: 'Failed to delete avatar' });
  }
});

/**
 * DELETE /api/profile
 * Permanently delete the authenticated user's account.
 * Requires the user to supply their email address for confirmation.
 */
router.delete('/', writeLimiter, accountAuth, csrfProtection, async (req, res) => {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const { email } = req.body || {};

  if (!email || typeof email !== 'string') {
    return res.status(400).json({ error: 'Email confirmation is required' });
  }

  try {
    const user = await dbUnified.findOne('users', { id: req.user.id });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Email must match (case-insensitive)
    if (email.trim().toLowerCase() !== (user.email || '').toLowerCase()) {
      return res.status(400).json({ error: 'Email address does not match your account email' });
    }

    const userId = user.id;

    // Reuse the same cascade the admin "delete user" flow uses, so
    // self-service deletion cancels any live Stripe subscription, removes
    // or anonymises everything the account owns on the supplier side
    // (supplier profile, packages, photos, analytics, review requests,
    // calendar events, marketplace listings, saved items/shortlists) AND
    // on the customer side (the user's own quote requests, enquiries,
    // message threads/messages, bookings, and reviews are anonymised in
    // place — supplier-referencing PII is cleared but the record survives
    // for the other party; plans, being solely owned by the customer, are
    // hard-deleted), removes the newsletter subscription and notifications,
    // and soft-deletes the partner record — instead of only deleting the
    // supplier row (or, for a plain customer, only the user row) and
    // orphaning everything else.
    // Pass no actor (self-service, not admin-initiated) so the "cannot
    // delete your own account" admin guard doesn't apply here.
    let cascadeSummary = null;
    try {
      cascadeSummary = await deleteUserAndOwnedData(user, null);
    } catch (deleteErr) {
      logger.error('Error deleting account with owned data:', deleteErr);
      return res.status(deleteErr.status || 500).json({
        error: deleteErr.message || 'Failed to delete account. Please try again.',
        code: deleteErr.code,
      });
    }

    // Only clean up the avatar after the account deletion succeeds. A failed
    // deletion must not remove an image that the surviving account still uses.
    if (user.avatarUrl) {
      try {
        await photoUpload.deleteImage(user.avatarUrl);
      } catch (avatarErr) {
        logger.warn('Could not delete avatar during account deletion:', avatarErr);
      }
    }

    logger.info(`Account permanently deleted (self-service): ${userId}`, { cascadeSummary });

    // Clear session / cookie
    if (req.session && typeof req.session.destroy === 'function') {
      req.session.destroy(error => {
        if (error) {
          logger.warn('Could not clear the deleted account session');
        }
      });
    }
    res.clearCookie('token');

    if (cascadeSummary?.billingReconciliationPending) {
      return res.json({
        ok: true,
        billingStatus: 'pending_provider_confirmation',
        message: 'Account deleted. Subscription cancellation is awaiting provider confirmation.',
      });
    }
    return res.json({ ok: true, message: 'Account permanently deleted' });
  } catch (err) {
    logger.error('Error deleting account:', err);
    return res.status(500).json({ error: 'Failed to delete account. Please try again.' });
  }
});

module.exports = router;
