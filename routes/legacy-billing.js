'use strict';

const { getSafeStripeSecretKey } = require('../utils/previewSafety');

// Historical dashboards POST without naming a plan or interval. Only the account page
// has the user's current subscription, pending intent and explicit choice. Never create
// a separate provider session or infer that the user agreed to monthly Pro.
function mountLegacyBilling(app, { authRequired, csrfProtection }) {
  app.get('/api/v1/billing/config', (_req, res) => {
    const priceAvailable = [
      'STRIPE_PRO_PRICE_ID',
      'STRIPE_PRO_YEARLY_PRICE_ID',
      'STRIPE_PRO_PLUS_PRICE_ID',
      'STRIPE_PRO_PLUS_YEARLY_PRICE_ID',
    ].some(key => Boolean(process.env[key]));
    return res.json({ enabled: Boolean(getSafeStripeSecretKey() && priceAvailable) });
  });
  app.post('/api/v1/billing/checkout', authRequired, csrfProtection, (_req, res) => {
    return res.json({ url: '/supplier/subscription', code: 'PLAN_SELECTION_REQUIRED' });
  });
}

module.exports = { mountLegacyBilling };
