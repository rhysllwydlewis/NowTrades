/**
 * Stripe Webhook Handler
 * Processes webhook events from Stripe for subscriptions, invoices, and payments
 */

'use strict';
const logger = require('../utils/logger.js');
const { logSafe } = require('../utils/logSafe');

const subscriptionService = require('../services/subscriptionService');
const dbUnified = require('../db-unified');
const postmark = require('../utils/postmark');
const { normalisePlanRequest } = require('../config/billingPlans');
const { renderDetailRow } = require('../utils/emailComponents');
const { stripeWebhookClaims, reference } = require('../services/stripeWebhookClaims');
const {
  prepareStripeEvent,
  reconciledEvent,
  stripeSubscriptionReconciler,
  invoiceSubscriptionId,
} = require('../services/stripeSubscriptionReconciliation');

/**
 * Format an internal plan tier key into a human-readable display name.
 * @param {string} tier - Internal tier key ('free' | 'pro' | 'pro_plus')
 * @returns {string} Display name, e.g. 'Pro Plus'
 */
function formatPlanName(tier) {
  const names = {
    free: 'Free',
    pro: 'Pro',
    pro_plus: 'Pro Plus',
  };
  return names[tier] || tier || 'Unknown';
}

/**
 * "1 day" / "3 days". Email subjects and bodies both use this so a reminder
 * never says "1 days".
 * @param {number} count
 * @returns {string}
 */
function formatDayCount(count) {
  return `${count} day${count === 1 ? '' : 's'}`;
}

/**
 * HTML feature list items per plan tier, used in the subscription-activated email.
 * Each value is a set of <li> fragments for the {{features}} template slot.
 */
const PLAN_EMAIL_FEATURES = {
  free: '<li>Basic messaging</li><li>Standard listing</li>',
  pro: '<li>Unlimited messaging</li><li>Advanced analytics</li><li>Priority listing</li><li>Priority support</li>',
  pro_plus:
    '<li>Unlimited messaging</li><li>Advanced analytics</li><li>Priority listing</li>' +
    '<li>Priority support</li><li>Custom branding</li><li>Homepage carousel</li>',
};

/**
 * Resolve a Stripe plan identifier to an internal tier key.
 *
 * Resolution order (most to least authoritative):
 *   1. Exact match on a canonical planId value (set in Stripe metadata by the checkout session).
 *      Accepted values: 'pro', 'pro_plus', 'pro_monthly', 'pro_yearly',
 *                       'pro_plus_monthly', 'pro_plus_yearly'
 *   2. Canonical billing-plan aliases such as "Pro Plus" / "professional_plus".
 *   3. Substring heuristic on the lower-cased name as a last-resort fallback.
 *      Pro Plus variants are checked before Pro to prevent false matches.
 *
 * @param {string} planName - Raw plan identifier from Stripe metadata or price nickname
 * @returns {string} Canonical tier: 'pro_plus' | 'pro' | 'free'
 */
function resolvePlanTier(planName) {
  const raw = (planName || '').trim();
  const lc = raw.toLowerCase();

  // 1. Exact match on known canonical planId values (set by checkout session metadata)
  const exactMap = {
    pro: 'pro',
    pro_monthly: 'pro',
    pro_yearly: 'pro',
    pro_plus: 'pro_plus',
    pro_plus_monthly: 'pro_plus',
    pro_plus_yearly: 'pro_plus',
  };
  if (Object.prototype.hasOwnProperty.call(exactMap, lc)) {
    return exactMap[lc];
  }

  const normalized = normalisePlanRequest(raw);
  if (normalized) {
    return normalized.planId;
  }

  // 3. Substring heuristic fallback — check Pro Plus variants before Pro to avoid false matches
  if (
    lc.includes('pro_plus') ||
    lc.includes('pro plus') ||
    lc.includes('professional plus') ||
    lc.includes('proplus') ||
    lc.includes('pro+')
  ) {
    return 'pro_plus';
  }
  if (lc.includes('pro')) {
    logger.info(
      `resolvePlanTier: falling back to substring match for "${logSafe(raw)}". ` +
        'Set metadata.planId on the Stripe subscription for deterministic tier mapping.'
    );
    return 'pro';
  }
  return 'free';
}

/**
 * Handle customer.subscription.trial_will_end event
 * Sent 3 days before trial ends
 * @param {Object} stripeSubscription - Stripe subscription object
 */
async function handleSubscriptionTrialWillEnd(stripeSubscription) {
  logger.info('Processing customer.subscription.trial_will_end:', logSafe(stripeSubscription.id));

  const subscription = await subscriptionService.getSubscriptionByStripeId(
    reference(stripeSubscription.id)
  );

  if (!subscription) {
    logger.warn('Subscription not found:', logSafe(stripeSubscription.id));
    return;
  }

  // Get user details for sending email
  const users = await dbUnified.read('users');
  const user = users.find(u => u.id === subscription.userId);

  if (!user) {
    logger.warn('User not found for subscription:', subscription.userId);
    return;
  }

  if (subscription.status && subscription.status !== 'trialing') {
    return;
  }
  if (
    stripeSubscription.metadata?.userId &&
    stripeSubscription.metadata.userId !== subscription.userId
  ) {
    return;
  }
  if (
    subscription.stripeCustomerId &&
    reference(stripeSubscription.customer) !== subscription.stripeCustomerId
  ) {
    return;
  }
  // Calculate days remaining
  const trialEndDate = new Date(stripeSubscription.trial_end * 1000);
  const now = new Date();
  if (!Number.isFinite(trialEndDate.getTime()) || trialEndDate <= now) {
    return;
  }
  const daysRemaining = Math.ceil((trialEndDate - now) / (1000 * 60 * 60 * 24));

  logger.info(
    `Trial ending soon for user ${logSafe(user.id)}: ${daysRemaining} days remaining (ends ${trialEndDate.toISOString()})`
  );

  // Send trial ending reminder email using the subscription-trial-ending template
  try {
    // Calculate total trial days from subscription record if available
    const trialStart = stripeSubscription.trial_start
      ? new Date(stripeSubscription.trial_start * 1000)
      : subscription.trialStart
        ? new Date(subscription.trialStart)
        : null;
    // Provider trial duration is required; never invent a 14-day promise.
    if (!trialStart || !Number.isFinite(trialStart.getTime()) || trialEndDate <= trialStart) {
      return;
    }
    const trialDays = Math.round((trialEndDate - trialStart) / 86400000);

    // Determine billing amount and cycle from Stripe subscription items
    const item = stripeSubscription.items?.data?.[0];
    const unitAmount = item?.price?.unit_amount ?? 0;
    const billingInterval = item?.price?.recurring?.interval ?? 'month';
    const amount = (unitAmount / 100).toFixed(2);

    const formattedTrialEnd = trialEndDate.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    await postmark.sendMail({
      to: user.email,
      subject: `Your NowTrades trial ends in ${formatDayCount(daysRemaining)}`,
      template: 'subscription-trial-ending',
      templateData: {
        name: user.name || 'there',
        planName: formatPlanName(subscription.plan),
        trialDays: String(trialDays),
        daysLeft: String(daysRemaining),
        daysLeftLabel: formatDayCount(daysRemaining),
        trialEndDate: formattedTrialEnd,
        amount,
        billingCycle: billingInterval,
      },
      from: postmark.FROM_BILLING,
      tags: ['trial-ending', 'transactional'],
      messageStream: 'outbound',
    });
    logger.info(`Trial ending email sent to ${logSafe(user.id)}`);
  } catch (emailErr) {
    logger.error('Failed to send trial ending email:', emailErr.message);
  }

  // Reminders must not update a subscription or re-sync entitlement from stale data.
}

function renewalPresentation(subscription, formattedRenewalDate) {
  // A downgrade to a lower PAID plan (pendingPlan set, not 'free') still bills
  // going forward at the new price — cancelAtPeriodEnd there does not mean the
  // subscription is ending, so it must not trigger the "reactivate" wording.
  const isEndingCompletely =
    subscription.cancelAtPeriodEnd &&
    (!subscription.pendingPlan || subscription.pendingPlan === 'free');
  const isDowngradingToPaidPlan =
    subscription.cancelAtPeriodEnd &&
    subscription.pendingPlan &&
    subscription.pendingPlan !== 'free';

  const autoRenew = isEndingCompletely ? 'Disabled' : 'Enabled';
  let renewalMessage = '';
  let ctaText = '';
  if (isEndingCompletely) {
    renewalMessage =
      'Your subscription is set to cancel at the end of the current period. Reactivate to keep your premium access.';
    ctaText = 'Reactivate Subscription';
  } else if (isDowngradingToPaidPlan) {
    renewalMessage = `Your plan will change to ${formatPlanName(subscription.pendingPlan)} on ${formattedRenewalDate} and continue billing at the new plan's price.`;
    ctaText = 'Manage Subscription';
  } else {
    renewalMessage = `Your ${formatPlanName(subscription.plan)} subscription will automatically renew on ${formattedRenewalDate}.`;
    ctaText = 'Manage Subscription';
  }

  return { autoRenew, renewalMessage, ctaText };
}

/**
 * Handle invoice.upcoming event
 * Sent by Stripe 7 days before the next invoice is finalized
 * @param {Object} invoice - Stripe upcoming invoice object
 */
async function handleInvoiceUpcoming(invoice, currentProvider = null) {
  logger.info('Processing invoice.upcoming:', logSafe(invoice.id || '(draft)'));

  const subscription = await subscriptionService.getSubscriptionByStripeId(
    invoiceSubscriptionId(invoice)
  );

  if (!subscription) {
    logger.warn(
      'Subscription not found for upcoming invoice:',
      logSafe(invoiceSubscriptionId(invoice))
    );
    return;
  }

  const users = await dbUnified.read('users');
  const user = users.find(u => u.id === subscription.userId);

  if (!user) {
    logger.warn('User not found for subscription:', subscription.userId);
    return;
  }

  if (subscription.status && !['active', 'trialing'].includes(subscription.status)) {
    return;
  }
  if (
    currentProvider?.metadata?.userId &&
    currentProvider.metadata.userId !== subscription.userId
  ) {
    return;
  }
  if (
    currentProvider &&
    subscription.stripeCustomerId &&
    reference(currentProvider.customer) !== subscription.stripeCustomerId
  ) {
    return;
  }
  // Calculate days until renewal
  const renewalTimestamp = invoice.next_payment_attempt || invoice.period_end;
  if (!renewalTimestamp) {
    logger.warn('No renewal date on upcoming invoice, skipping reminder');
    return;
  }

  const renewalDate = new Date(renewalTimestamp * 1000);
  const now = new Date();
  if (!Number.isFinite(renewalDate.getTime()) || renewalDate <= now) {
    return;
  }
  const daysUntilRenewal = Math.ceil((renewalDate - now) / (1000 * 60 * 60 * 24));

  const formattedRenewalDate = renewalDate.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const { autoRenew, renewalMessage, ctaText } = renewalPresentation(
    subscription,
    formattedRenewalDate
  );

  try {
    await postmark.sendMail({
      to: user.email,
      subject: `Your NowTrades subscription renews in ${formatDayCount(daysUntilRenewal)}`,
      template: 'subscription-renewal-reminder',
      templateData: {
        name: user.name || 'there',
        planName: formatPlanName(subscription.plan),
        daysUntilRenewal: String(daysUntilRenewal),
        daysUntilRenewalLabel: formatDayCount(daysUntilRenewal),
        renewalDate: formattedRenewalDate,
        amount: (invoice.amount_due / 100).toFixed(2),
        autoRenew,
        renewalMessage,
        ctaText,
      },
      from: postmark.FROM_BILLING,
      tags: ['renewal-reminder', 'transactional'],
      messageStream: 'outbound',
    });
    logger.info(`Renewal reminder email sent to ${logSafe(user.id)}`);
  } catch (emailErr) {
    logger.error('Failed to send renewal reminder email:', emailErr.message);
  }
}

/** Convert a confirmed provider date into UK customer-facing text. */
function britishDate(value, fallback = 'Not available') {
  if (!value) {
    return fallback;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })
    : fallback;
}

async function sendBillingEffect(effect) {
  const { user, record } = effect;
  if (!user?.email) {
    return;
  }
  let template = '';
  let subject = '';
  let data = {};
  if (effect.kind === 'activated') {
    const price = effect.remote.items?.data?.[0]?.price;
    const trial = record.status === 'trialing';
    const trialDays =
      trial && record.trialStart && record.trialEnd
        ? Math.round((Date.parse(record.trialEnd) - Date.parse(record.trialStart)) / 86400000)
        : 0;
    template = 'subscription-activated';
    subject = `Your NowTrades ${formatPlanName(record.plan)} subscription is active`;
    data = {
      planName: formatPlanName(record.plan),
      status: trial ? 'Trial' : 'Active',
      trialRow: trialDays > 0 ? renderDetailRow('Trial period', formatDayCount(trialDays)) : '',
      renewalDate: britishDate(trial ? record.trialEnd : record.nextBillingDate),
      amount: Number.isFinite(price?.unit_amount)
        ? (price.unit_amount / 100).toFixed(2)
        : 'Not available',
      billingCycle: record.billingInterval,
      features: PLAN_EMAIL_FEATURES[record.plan] || PLAN_EMAIL_FEATURES.free,
    };
  } else if (effect.kind === 'cancelled') {
    template = 'subscription-cancelled';
    subject = `Your NowTrades ${formatPlanName(record.plan)} subscription has been cancelled`;
    data = { planName: formatPlanName(record.plan), endDate: britishDate(effect.endedAt) };
  } else if (effect.kind === 'paymentFailed') {
    const invoice = effect.invoice;
    template = 'subscription-payment-failed';
    subject = 'Action required: your NowTrades payment failed';
    data = {
      planName: formatPlanName(record.plan),
      amount: Number.isFinite(invoice.amount_due)
        ? (invoice.amount_due / 100).toFixed(2)
        : 'Not available',
      attemptDate: britishDate(effect.attemptedAt),
      nextRetryDate: britishDate(
        invoice.next_payment_attempt ? invoice.next_payment_attempt * 1000 : null,
        'Not scheduled'
      ),
    };
  } else {
    return;
  }
  await postmark.sendMail({
    to: user.email,
    subject,
    template,
    templateData: { name: user.name || 'there', ...data },
    from: postmark.FROM_BILLING,
    tags: [template, 'transactional'],
    messageStream: 'outbound',
  });
}

/** Idempotent durable billing effects must complete even on a Stripe retry. Emails are best effort. */
async function deliverWebhookEffects(eventId, effects, claims) {
  // Deliver best-effort communication before durable effects, whose failure causes an event retry.
  const ordered = [
    ...effects.filter(effect => !effect.key),
    ...effects.filter(effect => effect.key),
  ];
  for (const effect of ordered) {
    if (effect.kind === 'partnerBonus') {
      const partnerService = require('../services/partnerService');
      await partnerService.awardSubscriptionBonus(effect.userId);
      await claims.completeEffect(eventId, effect.key);
    } else if (effect.kind === 'enforceLimits') {
      await Promise.all([
        subscriptionService.enforceActivePackageLimit(effect.userId, { throwOnError: true }),
        subscriptionService.enforcePhotoGalleryLimit(effect.userId, { throwOnError: true }),
      ]);
      await claims.completeEffect(eventId, effect.key);
    } else {
      try {
        await sendBillingEffect(effect);
      } catch (error) {
        logger.error('Could not send Stripe billing notification:', logSafe(error.message));
      }
    }
  }
}

async function isEventAlreadyProcessed(eventId) {
  if (!eventId) {
    return false;
  }
  const row = await dbUnified.findOne('webhook_events', { eventId }, { throwOnError: true });
  return Boolean(row?.processedAt && (!row.state || row.state === 'processed'));
}

/** Reminder events do not mutate entitlements; stale provider reminders are ignored. */
async function handleVerifiedReminder(event, stripe) {
  const object = event.data.object;
  const trial = event.type === 'customer.subscription.trial_will_end';
  const subscriptionId = trial ? object.id : invoiceSubscriptionId(object);
  const customerId = reference(object.customer);
  if (!subscriptionId || !customerId) {
    return;
  }
  const current = await stripe.subscriptions.retrieve(subscriptionId);
  if (current.id !== subscriptionId || reference(current.customer) !== customerId) {
    throw Error('Provider reminder association could not be verified.');
  }
  if (trial) {
    if (current.status === 'trialing') {
      await handleSubscriptionTrialWillEnd(current);
    }
  } else if (['active', 'trialing'].includes(current.status)) {
    await handleInvoiceUpcoming(object, current);
  }
}

/** Process a verified Stripe event. Entitlement-changing events require a current provider client
 * and an authoritative database transaction. Never grant benefits from event snapshot metadata.
 */
async function processWebhookEvent(
  event,
  {
    stripe,
    claims = stripeWebhookClaims,
    reconciler = stripeSubscriptionReconciler,
    deliverEffects = deliverWebhookEffects,
  } = {}
) {
  if (!event?.id || typeof event.type !== 'string' || !event.data?.object) {
    throw new Error('Complete Stripe event identity required.');
  }
  if (reconciledEvent(event.type)) {
    if (!stripe) {
      throw new Error('Current Stripe provider verification required.');
    }
    const result = await claims.run(
      event,
      () => prepareStripeEvent(event, stripe),
      prepared => reconciler.apply(prepared)
    );
    if (result.duplicate) {
      logger.info(`Skipping reconciled webhook event: ${logSafe(event.id)}`);
    }
    await deliverEffects(event.id, result.effects, claims);
    return;
  }
  if (event.type === 'invoice.upcoming' || event.type === 'customer.subscription.trial_will_end') {
    if (!stripe) {
      throw new Error('Current Stripe provider verification required.');
    }
    await claims.runLegacy(event, () => handleVerifiedReminder(event, stripe));
  } else {
    logger.info('Unhandled webhook event type:', logSafe(event.type));
  }
}

/** Backwards-compatible named entry points still require the verified event identity and provider.
 * They cannot bypass claims or directly provision a subscription.
 */
function requireProviderEvent(type) {
  return async (object, { eventId, stripe, ...options } = {}) => {
    if (!eventId || !stripe) {
      logger.warn('Stripe provider context required:', logSafe(object?.id));
      throw new Error('Current Stripe provider verification and event identity required.');
    }
    return await processWebhookEvent(
      { id: eventId, type, data: { object } },
      { stripe, ...options }
    );
  };
}

module.exports = {
  processWebhookEvent,
  isEventAlreadyProcessed,
  formatPlanName,
  resolvePlanTier,
  handleCheckoutSessionCompleted: requireProviderEvent('checkout.session.completed'),
  handleInvoiceCreated: requireProviderEvent('invoice.created'),
  handleInvoicePaymentSucceeded: requireProviderEvent('invoice.payment_succeeded'),
  handleInvoicePaymentFailed: requireProviderEvent('invoice.payment_failed'),
  handleInvoiceUpcoming,
  handleSubscriptionCreated: requireProviderEvent('customer.subscription.created'),
  handleSubscriptionUpdated: requireProviderEvent('customer.subscription.updated'),
  handleSubscriptionDeleted: requireProviderEvent('customer.subscription.deleted'),
  handleSubscriptionTrialWillEnd,
  handlePaymentIntentSucceeded: requireProviderEvent('payment_intent.succeeded'),
  handlePaymentIntentFailed: requireProviderEvent('payment_intent.payment_failed'),
  handleChargeRefunded: requireProviderEvent('charge.refunded'),
};
