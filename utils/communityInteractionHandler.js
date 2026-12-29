'use strict';
const logger = require('./logger');

// Do not send success until COMMIT has resolved, including the audit write.
module.exports = function interactionHandler(action, work) {
  return async (req, res) => {
    try {
      return res.json(await work(req));
    } catch (error) {
      if (error.code === 'TRANSACTION_REQUIRED') {
        return res.status(503).json({ error: 'Community updates are temporarily unavailable.' });
      }
      if (error.communityStatus) {
        return res.status(error.communityStatus).json({ error: error.message });
      }
      logger.error(`Could not ${action}:`, error);
      return res.status(500).json({ error: `Could not ${action}` });
    }
  };
};
