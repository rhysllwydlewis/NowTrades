/**
 * Admin Homepage Manager Routes
 * Dedicated V1/V2/V3 homepage slot management.
 */

'use strict';

const express = require('express');
const dbUnified = require('../db-unified');
const logger = require('../utils/logger');
const { authRequired, roleRequired } = require('../middleware/auth');
const { csrfProtection } = require('../middleware/csrf');
const { auditLog } = require('../middleware/audit');
const { adminHomepageLimiter } = require('../middleware/rateLimits');
const {
  POPULAR_TRADE_TILES,
  buildHomepageManager,
  buildHomepageToggle,
  duplicateHomepageVersion,
  publishHomepageVersion,
  updateHomepageToggle,
  updateHomepageVersion,
  assignPexelsMediaToVersion,
  removePexelsMediaFromVersion,
  updateMediaLibraryForVersion,
  validateHomepageTogglePayload,
  validateHomepageVersionPayload,
} = require('../utils/homepage-manager');

const {
  changeHomepageSettings,
  mergeReviewedSettings,
} = require('../services/adminHomepageSettings.service');

const router = express.Router();

router.get('/', authRequired, roleRequired('admin'), adminHomepageLimiter, async (req, res) => {
  try {
    const settings = (await dbUnified.read('settings')) || {};
    res.json({ success: true, manager: buildHomepageManager(settings) });
  } catch (error) {
    logger.error('Error reading homepage manager:', error);
    res.status(500).json({ error: 'Failed to read homepage manager' });
  }
});

// On/off switches for parts of the public homepage. Each is read and saved the
// same way, so they share one set of handlers.
const TOGGLE_ROUTES = [
  { path: '/guidance', key: 'guidance', action: 'HOMEPAGE_GUIDANCE_UPDATED', label: 'guidance' },
  {
    path: '/quick-links',
    key: 'quickLinks',
    action: 'HOMEPAGE_QUICK_LINKS_UPDATED',
    label: 'quick links',
  },
];

// All homepage edits share the same verified settings writer.
async function mutateManager(change) {
  return buildHomepageManager(await changeHomepageSettings(change));
}

TOGGLE_ROUTES.forEach(({ path, key, action, label }) => {
  router.get(path, authRequired, roleRequired('admin'), adminHomepageLimiter, async (req, res) => {
    try {
      const settings = (await dbUnified.read('settings')) || {};
      res.json({ success: true, toggle: buildHomepageToggle(settings, key) });
    } catch (error) {
      logger.error(`Error reading homepage ${label}:`, error);
      res.status(500).json({ error: `Failed to read homepage ${label} setting` });
    }
  });

  router.put(
    path,
    authRequired,
    roleRequired('admin'),
    adminHomepageLimiter,
    csrfProtection,
    async (req, res) => {
      try {
        const validationError = validateHomepageTogglePayload(req.body);
        if (validationError) {
          res.status(400).json({ error: validationError });
          return;
        }

        const saved = await changeHomepageSettings(settings =>
          updateHomepageToggle(settings, key, req.body.enabled, req.user)
        );
        const toggle = buildHomepageToggle(saved, key);

        auditLog({
          adminId: req.user.id,
          adminEmail: req.user.email,
          action,
          targetType: 'homepage',
          targetId: key,
          details: { enabled: toggle.enabled },
        });

        res.json({ success: true, toggle });
      } catch (error) {
        logger.error(`Error updating homepage ${label}:`, error);
        res.status(500).json({ error: `Failed to update homepage ${label} setting` });
      }
    }
  );
});

router.get(
  '/media-library',
  authRequired,
  roleRequired('admin'),
  adminHomepageLimiter,
  async (req, res) => {
    try {
      const settings = (await dbUnified.read('settings')) || {};
      const manager = buildHomepageManager(settings);
      const versions = Object.fromEntries(
        Object.entries(manager.versions).map(([key, version]) => [
          key,
          version.settings.mediaLibrary,
        ])
      );
      res.json({ success: true, activeVersion: manager.activeVersion, versions });
    } catch (error) {
      logger.error('Error reading homepage media library:', error);
      res.status(500).json({ error: 'Unable to load homepage media library.' });
    }
  }
);

router.get(
  '/media-library/:version',
  authRequired,
  roleRequired('admin'),
  adminHomepageLimiter,
  async (req, res) => {
    try {
      const settings = (await dbUnified.read('settings')) || {};
      const manager = buildHomepageManager(settings);
      const version = manager.versions[req.params.version];
      if (!version) {
        res.status(400).json({ error: 'Choose a valid homepage version.' });
        return;
      }
      res.json({
        success: true,
        version: req.params.version,
        mediaLibrary: version.settings.mediaLibrary,
      });
    } catch (error) {
      logger.error('Error reading homepage media library version:', error);
      res.status(500).json({ error: 'Unable to load homepage media library.' });
    }
  }
);

router.post(
  '/media-library/:version/pexels',
  authRequired,
  roleRequired('admin'),
  adminHomepageLimiter,
  csrfProtection,
  async (req, res) => {
    try {
      const manager = await mutateManager(settings =>
        assignPexelsMediaToVersion(settings, req.params.version, req.body, req.user)
      );
      const mediaLibrary = manager.versions[req.params.version]?.settings.mediaLibrary;
      auditLog({
        adminId: req.user.id,
        adminEmail: req.user.email,
        action: 'HOMEPAGE_MEDIA_ASSIGNED',
        targetType: 'homepage-media',
        targetId: req.params.version,
        details: {
          version: req.params.version,
          target: req.body?.target,
          providerId: req.body?.media?.providerId,
        },
      });
      const versionLabel = String(req.params.version).toUpperCase();
      const mediaType = req.body?.media?.type === 'video' ? 'Video' : 'Photo';
      const targetLabel =
        req.body?.target === 'hero'
          ? 'hero'
          : req.body?.target === 'general'
            ? 'general homepage media'
            : 'collage';
      const modeAfterAssign = req.body?.modeAfterAssign || 'unchanged';
      const modeMessage =
        modeAfterAssign === 'selected_with_fallback'
          ? `${versionLabel} is now set to use saved Pexels media and uploads.`
          : modeAfterAssign === 'selected_pexels'
            ? `${versionLabel} is now set to use selected Pexels media only.`
            : `${versionLabel} media source was not changed.`;
      const liveMessage =
        manager.activeVersion === req.params.version
          ? `${versionLabel} is currently live.`
          : `${versionLabel} is not currently live. Preview ${versionLabel} or publish it to use this on the live homepage.`;
      res.json({
        success: true,
        version: req.params.version,
        activeVersion: manager.activeVersion,
        mediaLibrary,
        modeAfterAssign,
        modeChanged: modeAfterAssign !== 'unchanged',
        message: `${mediaType} assigned to ${versionLabel} ${targetLabel}. ${modeMessage} ${liveMessage}`,
      });
    } catch (error) {
      logger.error('Error assigning homepage media:', error);
      res
        .status(error.status || 400)
        .json({ error: error.message || 'Could not assign media. Please try again.' });
    }
  }
);

router.delete(
  '/media-library/:version/pexels/:mediaId',
  authRequired,
  roleRequired('admin'),
  adminHomepageLimiter,
  csrfProtection,
  async (req, res) => {
    try {
      const manager = await mutateManager(settings =>
        removePexelsMediaFromVersion(settings, req.params.version, req.params.mediaId, req.user)
      );
      res.json({
        success: true,
        version: req.params.version,
        mediaLibrary: manager.versions[req.params.version].settings.mediaLibrary,
      });
    } catch (error) {
      logger.error('Error removing homepage media:', error);
      res
        .status(error.status || 400)
        .json({ error: error.message || 'Could not remove selected media.' });
    }
  }
);

router.patch(
  '/media-library/:version',
  authRequired,
  roleRequired('admin'),
  adminHomepageLimiter,
  csrfProtection,
  async (req, res) => {
    try {
      const manager = await mutateManager(settings =>
        updateMediaLibraryForVersion(settings, req.params.version, req.body || {}, req.user)
      );
      res.json({
        success: true,
        version: req.params.version,
        mediaLibrary: manager.versions[req.params.version].settings.mediaLibrary,
      });
    } catch (error) {
      logger.error('Error updating homepage media library:', error);
      res
        .status(error.status || 400)
        .json({ error: error.message || 'Could not update homepage media settings.' });
    }
  }
);

router.put(
  '/version/:version/category/:slug',
  authRequired,
  roleRequired('admin'),
  adminHomepageLimiter,
  csrfProtection,
  async (req, res) => {
    const { version, slug } = req.params;
    if (!POPULAR_TRADE_TILES.includes(slug) || typeof req.body?.visible !== 'boolean') {
      return res.status(400).json({ error: 'Choose a homepage tile and its visibility.' });
    }
    try {
      const manager = await mutateManager(settings => {
        const slot = buildHomepageManager(settings).versions[version];
        if (!slot) {
          throw new Error('Invalid homepage version.');
        }
        const hidden = new Set(slot.settings.hiddenCategorySlugs || []);
        if (req.body.visible) {
          hidden.delete(slug);
        } else {
          hidden.add(slug);
        }
        return updateHomepageVersion(
          settings,
          version,
          { settings: { hiddenCategorySlugs: [...hidden].sort() } },
          req.user
        );
      });
      auditLog({
        adminId: req.user.id,
        adminEmail: req.user.email,
        action: 'HOMEPAGE_CATEGORY_VISIBILITY_UPDATED',
        targetType: 'homepage',
        targetId: version,
        details: { slug, visible: req.body.visible },
      });
      return res.json({
        success: true,
        version,
        slug,
        visible: !manager.versions[version].settings.hiddenCategorySlugs.includes(slug),
      });
    } catch (error) {
      return res
        .status(error.status || 400)
        .json({ error: error.message || 'Unable to save homepage category.' });
    }
  }
);

router.put(
  '/version/:version',
  authRequired,
  roleRequired('admin'),
  adminHomepageLimiter,
  csrfProtection,
  async (req, res) => {
    try {
      const validationError = validateHomepageVersionPayload(req.body);
      if (validationError) {
        res.status(400).json({ error: validationError });
        return;
      }

      const manager = await mutateManager(settings => {
        const version = buildHomepageManager(settings).versions[req.params.version];
        if (!version) {
          throw new Error('Invalid homepage version.');
        }
        const payload = mergeReviewedSettings(req.body, version.settings);
        const invalid = validateHomepageVersionPayload(payload);
        if (invalid) {
          throw new Error(invalid);
        }
        return updateHomepageVersion(settings, req.params.version, payload, req.user);
      });

      auditLog({
        adminId: req.user.id,
        adminEmail: req.user.email,
        action: 'HOMEPAGE_VERSION_UPDATED',
        targetType: 'homepage',
        targetId: req.params.version,
        details: {
          version: req.params.version,
          tabName: req.body.tabName,
          status: req.body.status,
        },
      });

      res.json({ success: true, manager, version: manager.versions[req.params.version] });
    } catch (error) {
      logger.error('Error updating homepage version:', error);
      res
        .status(error.status || 400)
        .json({ error: error.message || 'Failed to update homepage version' });
    }
  }
);

router.post(
  '/publish/:version',
  authRequired,
  roleRequired('admin'),
  adminHomepageLimiter,
  csrfProtection,
  async (req, res) => {
    try {
      const manager = await mutateManager(settings =>
        publishHomepageVersion(settings, req.params.version, req.user)
      );

      auditLog({
        adminId: req.user.id,
        adminEmail: req.user.email,
        action: 'HOMEPAGE_VERSION_PUBLISHED',
        targetType: 'homepage',
        targetId: req.params.version,
        details: { activeVersion: manager.activeVersion },
      });

      res.json({ success: true, manager });
    } catch (error) {
      logger.error('Error publishing homepage version:', error);
      res
        .status(error.status || 400)
        .json({ error: error.message || 'Failed to publish homepage version' });
    }
  }
);

router.post(
  '/duplicate',
  authRequired,
  roleRequired('admin'),
  adminHomepageLimiter,
  csrfProtection,
  async (req, res) => {
    try {
      const { sourceVersion, targetVersion } = req.body || {};
      const manager = await mutateManager(settings =>
        duplicateHomepageVersion(settings, sourceVersion, targetVersion, req.user)
      );

      auditLog({
        adminId: req.user.id,
        adminEmail: req.user.email,
        action: 'HOMEPAGE_VERSION_DUPLICATED',
        targetType: 'homepage',
        targetId: targetVersion,
        details: { sourceVersion, targetVersion },
      });

      res.json({ success: true, manager });
    } catch (error) {
      logger.error('Error duplicating homepage version:', error);
      res
        .status(error.status || 400)
        .json({ error: error.message || 'Failed to duplicate homepage version' });
    }
  }
);

module.exports = router;
