'use strict';

const express = require('express');
const { listAvailableUploads } = require('../services/homepageMediaIntegrity.service');

const dbUnified = require('../db-unified');
const logger = require('../utils/logger');
const { authRequired, roleRequired } = require('../middleware/auth');
const { getPexelsService } = require('../utils/pexels-service');
const { buildAdminManagementOverview } = require('../utils/admin-management-overview');

const router = express.Router();

function getPexelsHealth() {
  try {
    const pexels = getPexelsService();
    return {
      status: {
        configured: pexels.isConfigured(),
      },
      metrics: pexels.getMetrics(),
    };
  } catch (error) {
    logger.warn('Failed to inspect Pexels health:', error.message);
    return {
      status: { configured: false },
      metrics: {},
    };
  }
}

router.get('/overview', authRequired, roleRequired('admin'), async (_req, res) => {
  try {
    const [settings, content, photos, packages, collageMedia, dbStatus] = await Promise.all([
      dbUnified.read('settings', { requireCurrent: true }),
      dbUnified.read('content'),
      dbUnified.read('photos', { requireCurrent: true }),
      dbUnified.read('packages'),
      listAvailableUploads().catch(error => {
        logger.warn('Failed to read the homepage upload catalogue:', error.message);
        return null;
      }),
      dbUnified.getDatabaseStatus(),
    ]);
    const pexelsHealth = getPexelsHealth();

    res.json({
      success: true,
      overview: buildAdminManagementOverview({
        settings,
        content,
        photos,
        packages,
        collageMedia,
        pexelsStatus: pexelsHealth.status,
        pexelsMetrics: pexelsHealth.metrics,
        dbStatus,
      }),
    });
  } catch (error) {
    logger.error('Failed to build admin management overview:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to build admin management overview',
    });
  }
});

module.exports = router;
