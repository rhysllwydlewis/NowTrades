# Subscription System Implementation Guide

## Overview

NowTrades provides trade-business subscription management using Stripe's hosted checkout and billing portal. Payment methods depend on the configured Stripe account and customer eligibility.

## Architecture

### Components

1. **Frontend (Public Pages)**
   - `/public/supplier/subscription.html` - Subscription management page
   - `/public/supplier/js/subscription.js` - Subscription logic (Stripe integration)
   - `/public/supplier/js/feature-access.js` - Feature access control
   - `/public/dashboard-supplier.html` - Supplier dashboard with subscription status

2. **Backend (Express Routes)**
   - `/routes/subscriptions-v2.js` - RESTful API for subscriptions
   - `/services/subscriptionService.js` - Business logic
   - `/services/paymentService.js` - Stripe payment processing
   - `/middleware/subscriptionGate.js` - Feature gating middleware

3. **Webhooks**
   - `/webhooks/stripeWebhookHandler.js` - Stripe event processing

4. **Models**
   - `/models/Subscription.js` - Subscription schema and feature definitions

## Subscription Plans

Plan names, limits and displayed amounts are sourced from `config/billingPlans.js` and `models/Subscription.js` (not separate hard-coded figures in this guide). At this revision:

| Plan | Monthly | Annual | Active service listings | Portfolio photos | Service areas |
| --- | ---: | ---: | ---: | ---: | ---: |
| Starter | £0 | £0 | 3 | 10 | 3 |
| Professional | £19 | £192 (£16/month equivalent) | 50 | 500 | 5 |
| Professional Plus | £159 | £1,548 (£129/month equivalent) | Unlimited | Unlimited | 10 |

A trial is offered only when the server has configured a positive `STRIPE_SUBSCRIPTION_TRIAL_DAYS` and the account has no prior subscription record. The default is no trial. Current availability, tax and any eligible promotion are confirmed by the configured hosted payment page. The trade marketplace's private enquiry/calendar functions must not be described as an enabled booking/payment service while commercial booking flags are disabled.

## Payment Flow

### Stripe Integration

1. The authenticated trade business selects the canonical plan and billing interval.
2. It calls `POST /api/v2/subscriptions/create-checkout-session` (legacy `POST /api/payments/create-checkout-session` uses the same coordinator).
3. The application reserves one durable account checkout intent. It resumes the same confirmed open session or creates a single Stripe-hosted checkout under a stored UUID and exact request parameters.
4. The user reviews and confirms any charge on Stripe's hosted payment page. A returned URL alone does not prove payment.
5. Stripe's signed webhook and authoritative subscription state govern access. A checkout outstanding, incomplete, or unpaid is not a premium entitlement.
6. A competing plan is blocked until the existing checkout is explicitly cancelled or its terminal provider state is verified. The subscription page can resume/cancel the exact pending attempt; payment failures use the existing billing portal.
7. The old direct `POST /api/v2/subscriptions` returns `CHECKOUT_REQUIRED` with the hosted checkout endpoint rather than independently charging an account.

See [Durable subscription checkout intents](../SUBSCRIPTION_CHECKOUT_INTENTS.md) for concurrency, recovery and release checks.

## Changes, records and notifications

Stripe confirms a subscription's current status, price, account and term; a scheduled upgrade, invoice, email, local user flag or checkout return URL is not sufficient by itself. The configured database is PostgreSQL. The document compatibility layer uses the historical collection names `subscriptions`, `invoices`, `payments`, `webhook_events` and `subscription_checkout_intents`; Cloud Functions and Firestore do not control this trade billing flow.

See [webhook reconciliation](../STRIPE_WEBHOOK_RECONCILIATION.md) for event handling, retries, account synchronization, refund attribution and release checks. Emails are notifications, not entitlement grants. Upcoming invoice and trial reminders follow actual provider events rather than hard-coded date promises.

## Feature Gating

### Server-Side Checks

```javascript
const subscriptionService = require('../services/subscriptionService');

// Check feature access
const hasAnalytics = await subscriptionService.checkFeatureAccess(userId, 'analytics');

// Get user features
const features = await subscriptionService.getUserFeatures(userId);
```

### Middleware Protection

```javascript
const { requireSubscription } = require('../middleware/subscriptionGate');

router.post('/advanced-feature', requireSubscription('pro'), async (req, res) => {
  // Protected route
});
```

## Testing

Use the [synthetic scenario and isolated PostgreSQL acceptance](../STRIPE_WEBHOOK_RECONCILIATION.md#tests). Do not transact against a live Stripe account to verify staging.
