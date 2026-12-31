/**
 * Subscription management for NowTrades trade businesses
 *
 * Renders the same plan cards, pricing and billing toggle as /pricing (the
 * canonical presentation data comes from the same /api/v2/subscriptions/plans
 * endpoint pricing.js reads), then layers account-management state on top:
 * current-plan detection, upgrade/downgrade through the v2 subscription
 * endpoints instead of checkout, a manage-billing portal button, and the
 * downgrade-pending banner. Keeping this page on the same markup/CSS as
 * pricing.html (rather than a hand-styled lookalike) is what stops the two
 * from drifting apart the way the previous design did.
 */

// Debug logging is only enabled in local development environments
const isDevelopment =
  window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

// Error display timeout constant (10 seconds)
const ERROR_DISPLAY_TIMEOUT = 10000;

const BILLING_MONTH = 'month';
const BILLING_YEAR = 'year';

// Fallback plan data, matching the server-rendered first paint. The plans
// endpoint (loadCanonicalPlans) overwrites the price fields; this is what the
// page falls back to if that request fails.
const PLANS = {
  starter: {
    id: 'starter',
    apiPlanId: 'free',
    name: 'Starter',
    tier: 'free',
    checkout: false,
    monthlyPrice: 0,
    annualMonthlyPrice: 0,
    annualTotal: 0,
    annualSaving: 0,
  },
  pro: {
    id: 'pro',
    apiPlanId: 'pro',
    name: 'Pro',
    tier: 'pro',
    checkout: true,
    monthlyPrice: 19,
    annualMonthlyPrice: 16,
    annualTotal: 192,
    annualSaving: 36,
  },
  pro_plus: {
    id: 'pro_plus',
    apiPlanId: 'pro_plus',
    name: 'Pro Plus',
    tier: 'pro_plus',
    checkout: true,
    monthlyPrice: 159,
    annualMonthlyPrice: 129,
    annualTotal: 1548,
    annualSaving: 360,
  },
};

// Plan hierarchy for determining upgrade vs downgrade direction
const PLAN_HIERARCHY = ['free', 'pro', 'pro_plus'];

// Max active packages per tier (mirrors server models/Subscription.js PLAN_FEATURES)
const PLAN_MAX_PACKAGES = { free: 3, pro: 50, pro_plus: -1 };

// Helper: look up a PLANS entry by tier code
const planByTier = tier => Object.values(PLANS).find(p => p.tier === tier);

let currentUser = null;
let currentSubscription = null; // from /api/v2/subscriptions/me
let activeBillingPeriod = BILLING_MONTH;
let billingStatusLoaded = false;
let canonicalPlansLoaded = false;
let billingBusy = false;
let billingRecoveryRequired = false;
let billingRecoveryPlan = null;
let billingSubscriptionId = null;
let checkoutTrialDays = 0;
let checkoutIntentLoaded = false;
let pendingCheckout = null;
let authStatus = 0;
let bannerVersion = 0;
let feedbackTimer = null;

/**
 * Format an amount as pounds sterling, no decimals.
 * @param {number} value Amount in pounds.
 * @returns {string} e.g. `£159`.
 */
function money(value) {
  return `£${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }).format(Number.isFinite(value) ? value : 0)}`;
}

async function loadSupplierAccount() {
  // Check authentication with retry logic
  let user = await checkAuth();

  // Retry once if auth check fails (handles race conditions)
  if (!user) {
    if (isDevelopment) {
      console.log('[Subscription] First auth check failed, retrying...');
    }
    await new Promise(resolve => setTimeout(resolve, 500));
    user = await checkAuth();
  }

  if (!user) {
    if (authStatus === 401) {
      const returnUrl = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.href = `/auth?redirect=${returnUrl}`;
    } else {
      showError('Could not verify your account. Reload this page or sign in again.');
    }
    return false;
  }

  currentUser = user;

  if (user.role !== 'supplier') {
    showError(
      'This page is only available to trade businesses. Please register as a tradesperson to access subscription plans.'
    );
    return false;
  }

  return true;
}

function readBillingReturn() {
  // Detect post-checkout return
  const urlParams = new URLSearchParams(window.location.search);
  const isBillingSuccess =
    urlParams.get('billing') === 'success' || urlParams.get('subscribed') === 'true';

  if (isBillingSuccess || urlParams.get('billing') === 'cancelled') {
    const cleanUrl = new URL(window.location.href);
    ['billing', 'subscribed', 'session_id'].forEach(key => cleanUrl.searchParams.delete(key));
    window.history.replaceState({}, '', cleanUrl.toString());
  }
  if (isBillingSuccess) {
    showNotice('Checking your subscription status…');
  } else if (urlParams.get('billing') === 'cancelled') {
    showNotice('Checkout was cancelled. No plan change has been confirmed.');
  }

  return isBillingSuccess;
}

/**
 * Initialize subscription page
 */
async function initSubscriptionPage() {
  billingBusy = true;
  renderSubscriptionPlans();
  try {
    if (isDevelopment) {
      console.log('[Subscription] Initializing subscription page...');
    }

    if (!(await loadSupplierAccount())) {
      return;
    }
    const isBillingSuccess = readBillingReturn();
    attachBillingToggle();

    // Neither the URL nor a stale user-profile field proves that a plan changed.
    await Promise.all([loadSubscriptionStatus(), loadCanonicalPlans(), loadCheckoutIntent()]);
    if (
      isBillingSuccess &&
      billingStatusLoaded &&
      currentUser.subscriptionTier === 'free' &&
      !billingRecoveryRequired
    ) {
      await pollForTierUpdate();
    }
    if (isBillingSuccess) {
      const tier = billingStatusLoaded && currentUser.subscriptionTier;
      showNotice(
        tier && tier !== 'free'
          ? `Your ${planByTier(tier)?.name || 'paid'} plan is available.`
          : 'A plan change has not been confirmed. Check billing before trying checkout again.'
      );
    }
    if (
      !billingStatusLoaded ||
      !canonicalPlansLoaded ||
      (currentUser.subscriptionTier === 'free' && !checkoutIntentLoaded)
    ) {
      showError(
        'Could not confirm your subscription or current plan prices. Reload this page before changing your plan.'
      );
    }

    // Default the toggle to whatever the supplier is actually billed on,
    // rather than always opening on monthly.
    const displayedInterval =
      currentUser.subscriptionTier === 'free' && pendingCheckout
        ? pendingCheckout.billingInterval
        : currentSubscription?.billingInterval;
    activeBillingPeriod = displayedInterval === BILLING_YEAR ? BILLING_YEAR : BILLING_MONTH;
    setBillingPeriod(activeBillingPeriod);

    // Render pending downgrade banner (if applicable)
    renderDowngradeBanner();
    renderPendingCheckout();

    if (isDevelopment) {
      console.log('[Subscription] Initialization complete');
    }
  } catch (error) {
    console.error('[Subscription] Error initializing subscription page:', error);
    showError(
      'Failed to load subscription information. Please refresh the page or contact support.'
    );
  } finally {
    billingBusy = false;
    renderSubscriptionPlans();
  }
}

/** Wait briefly for the server to reflect checkout, without claiming payment success. */
async function pollForTierUpdate(maxAttempts = 3, delayMs = 1500) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await new Promise(resolve => setTimeout(resolve, delayMs));
    const loaded = await loadSubscriptionStatus();
    if (!loaded || billingRecoveryRequired || currentUser.subscriptionTier !== 'free') {
      return;
    }
  }
}

/**
 * Check user authentication
 */
async function checkAuth() {
  try {
    const response = await fetch('/api/v1/auth/me', {
      credentials: 'include',
      cache: 'no-store',
    });
    authStatus = response.status;

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    if (!data.user) {
      return null;
    }

    return data.user;
  } catch (error) {
    authStatus = 0;
    console.error('[Subscription] Auth check failed:', error);
    return null;
  }
}

/**
 * Load user's current subscription from the canonical v2 endpoint.
 */
async function loadSubscriptionStatus() {
  billingStatusLoaded = false;
  try {
    const response = await fetch('/api/v2/subscriptions/me', {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!response.ok) {
      return false;
    }
    const data = await response.json();
    if (!currentUser || !PLAN_HIERARCHY.includes(data.plan)) {
      return false;
    }
    currentSubscription = data.subscription || null;
    currentUser.subscriptionTier = data.plan;
    billingRecoveryRequired =
      data.billingRecoveryRequired === true ||
      Boolean(
        currentSubscription?.stripeSubscriptionId &&
        data.plan === 'free' &&
        !['canceled', 'incomplete_expired'].includes(currentSubscription.status)
      );
    billingRecoveryPlan = data.billingRecoveryPlan || currentSubscription?.plan || null;
    billingSubscriptionId =
      data.billingSubscriptionId ||
      (currentSubscription?.stripeSubscriptionId && currentSubscription.id) ||
      null;
    checkoutTrialDays =
      Number.isInteger(data.checkoutTrialDays) && data.checkoutTrialDays > 0
        ? data.checkoutTrialDays
        : 0;
    billingStatusLoaded = true;
    return true;
  } catch (error) {
    if (isDevelopment) {
      console.warn('[Subscription] Error loading subscription:', error.message);
    }
    return false;
  }
}

/**
 * Refresh PLANS' price/audience/features from the canonical plans API — the
 * same /api/v2/subscriptions/plans "billing" data /pricing hydrates from.
 * A failed request keeps the static display but disables plan changes.
 */
async function loadCanonicalPlans() {
  canonicalPlansLoaded = false;
  try {
    const response = await fetch('/api/v2/subscriptions/plans', {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!response.ok) {
      return;
    }
    const data = await response.json();
    const byTier = new Map(
      (Array.isArray(data.billing) ? data.billing : []).map(entry => [entry.tier, entry])
    );
    if (
      Object.values(PLANS).some(plan => {
        const entry = byTier.get(plan.tier);
        const pricing = entry?.presentation?.pricing;
        return (
          !entry ||
          !pricing ||
          !Number.isFinite(pricing.month?.monthlyEquivalent) ||
          !Number.isFinite(pricing.year?.monthlyEquivalent) ||
          !Number.isFinite(pricing.year?.total) ||
          (plan.tier !== 'free' && (!entry.intervals || typeof entry.checkout !== 'boolean'))
        );
      })
    ) {
      return;
    }
    Object.values(PLANS).forEach(plan => {
      const entry = byTier.get(plan.tier);
      const presentation = entry?.presentation;
      if (!presentation) {
        return;
      }
      plan.checkout = entry.checkout === true;
      plan.intervals = entry.intervals || {};
      plan.name = presentation.marketingName || plan.name;
      const monthly = presentation.pricing?.month;
      const yearly = presentation.pricing?.year;
      if (monthly && Number.isFinite(monthly.monthlyEquivalent)) {
        plan.monthlyPrice = monthly.monthlyEquivalent;
      }
      if (yearly) {
        if (Number.isFinite(yearly.monthlyEquivalent)) {
          plan.annualMonthlyPrice = yearly.monthlyEquivalent;
        }
        if (Number.isFinite(yearly.total)) {
          plan.annualTotal = yearly.total;
        }
        if (Number.isFinite(yearly.saving)) {
          plan.annualSaving = yearly.saving;
        }
      }
      if (Array.isArray(presentation.highlights) && presentation.highlights.length) {
        const list = document.querySelector(
          `.pricing-card[data-plan="${plan.id}"] .pricing-features`
        );
        if (list) {
          list.innerHTML = presentation.highlights
            .map(highlight => {
              const match = String(highlight).match(/^(.*?)\s+[—–]\s+(.*)$/u);
              const name = match ? match[1].trim() : highlight;
              const why = match ? match[2].trim() : '';
              const footnote = name.endsWith('*')
                ? ' aria-describedby="pricing-unlimited-footnote"'
                : '';
              return `<li${footnote}><span class="pricing-feature-name">${escapeHtml(name)}</span>${why ? `<span class="pricing-feature-why">${escapeHtml(why.charAt(0).toUpperCase() + why.slice(1).replace(/\.?$/u, '.'))}</span>` : ''}</li>`;
            })
            .join('');
        }
      }
    });
    canonicalPlansLoaded = true;
    setBillingPeriod(activeBillingPeriod);
  } catch (error) {
    if (isDevelopment) {
      console.warn('[Subscription] Could not load canonical plan pricing:', error.message);
    }
  }
}

/** Read the account-scoped pending checkout without exposing any provider identifiers. */
async function loadCheckoutIntent() {
  checkoutIntentLoaded = false;
  try {
    const response = await fetch('/api/v2/subscriptions/checkout-intent', {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !Object.hasOwn(data, 'intent')) {
      return false;
    }
    const intent = data.intent;
    if (
      intent !== null &&
      (!['reserved', 'creating', 'open', 'completed', 'cancelling'].includes(intent.state) ||
        !['pro', 'pro_plus'].includes(intent.planId) ||
        !['month', 'year'].includes(intent.billingInterval) ||
        typeof intent.attemptId !== 'string' ||
        !intent.attemptId)
    ) {
      return false;
    }
    pendingCheckout = intent;
    checkoutIntentLoaded = true;
    return true;
  } catch {
    return false;
  }
}

/** Show explicit resume/cancel controls; a new plan cannot supersede an unresolved checkout. */
function renderPendingCheckout() {
  const container = document.getElementById('pending-checkout');
  if (!container) {
    return;
  }
  container.replaceChildren();
  if (
    !billingStatusLoaded ||
    !checkoutIntentLoaded ||
    !pendingCheckout ||
    (currentUser?.subscriptionTier !== 'free' && pendingCheckout.state === 'completed')
  ) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  const wrapper = document.createElement('div');
  wrapper.className = 'pricing-account-banner__body';
  const heading = document.createElement('h2');
  heading.className = 'pricing-account-banner__title';
  const plan = planByTier(pendingCheckout.planId);
  heading.textContent = `${plan?.name || 'Paid plan'} checkout · ${pendingCheckout.billingInterval === 'year' ? 'Annual' : 'Monthly'}`;
  const message = document.createElement('p');
  message.className = 'pricing-account-banner__message';
  const completed = pendingCheckout.state === 'completed';
  const cancelling = pendingCheckout.state === 'cancelling';
  const canResume =
    currentUser?.subscriptionTier === 'free' &&
    !billingRecoveryRequired &&
    !completed &&
    !cancelling;
  message.textContent = completed
    ? 'Checkout completed. Wait for confirmation or check your subscription before trying again.'
    : cancelling
      ? 'Cancellation has not yet been confirmed. Check the pending checkout before starting another.'
      : canResume
        ? 'Continue this checkout or cancel it before choosing another plan.'
        : 'Cancel this unused checkout before making another payment.';
  wrapper.append(heading, message);
  if (completed) {
    const check = document.createElement('button');
    check.type = 'button';
    check.className = 'pricing-cta secondary';
    check.textContent = 'Check subscription';
    check.dataset.action = 'recheck-checkout';
    check.disabled = billingBusy;
    wrapper.appendChild(check);
  } else {
    const actions = document.createElement('div');
    actions.className = 'pricing-account-banner__actions';
    if (canResume) {
      const resume = document.createElement('button');
      resume.type = 'button';
      resume.className = 'pricing-cta';
      resume.textContent = 'Continue checkout';
      resume.dataset.action = 'resume-checkout';
      resume.disabled =
        billingBusy ||
        !canonicalPlansLoaded ||
        plan?.intervals?.[pendingCheckout.billingInterval] !== true;
      actions.appendChild(resume);
    }
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'pricing-cta secondary';
    cancel.textContent = cancelling ? 'Check cancellation' : 'Cancel checkout';
    cancel.dataset.action = 'cancel-checkout';
    cancel.disabled = billingBusy;
    actions.appendChild(cancel);
    wrapper.appendChild(actions);
  }
  container.appendChild(wrapper);
}

/** Read provider status for a completed attempt; never cancel or create a subscription. */
async function recheckPendingCheckout() {
  if (
    billingBusy ||
    !checkoutIntentLoaded ||
    pendingCheckout?.state !== 'completed' ||
    currentUser?.role !== 'supplier'
  ) {
    return;
  }
  const { attemptId } = pendingCheckout;
  billingBusy = true;
  renderSubscriptionPlans();
  let notice = 'billing-notice';
  try {
    const result = await billingRequest('/api/v2/subscriptions/checkout-intent/recheck', {
      attemptId,
    });
    if (typeof result.closed !== 'boolean') {
      throw new Error('Subscription status is unavailable.');
    }
    showNotice(
      result.closed
        ? 'The earlier subscription has ended.'
        : 'This checkout is complete. A new subscription cannot be started until its status is confirmed.'
    );
  } catch (error) {
    notice = 'error-message';
    showError(error.message || 'Could not verify your subscription.');
  } finally {
    await refreshSubscriptionView();
    billingBusy = false;
    renderSubscriptionPlans();
    document.getElementById(notice)?.focus({ preventScroll: true });
  }
}

/** User-initiated cancellation is bound to the exact visible account intent. */
async function cancelPendingCheckout() {
  if (
    billingBusy ||
    !checkoutIntentLoaded ||
    !pendingCheckout ||
    pendingCheckout.state === 'completed' ||
    currentUser?.role !== 'supplier'
  ) {
    return;
  }
  const attemptId = pendingCheckout.attemptId;
  let confirmed = false;
  billingBusy = true;
  renderSubscriptionPlans();
  try {
    const result = await billingRequest('/api/v2/subscriptions/checkout-intent/cancel', {
      attemptId,
    });
    if (result.cancelled !== true) {
      throw new Error('Cancellation has not been confirmed.');
    }
    confirmed = true;
    showNotice('The pending checkout was cancelled.');
  } catch (error) {
    showError(error.message || 'Could not confirm cancellation.');
  } finally {
    await refreshSubscriptionView();
    billingBusy = false;
    renderSubscriptionPlans();
    // The pressed button was replaced during refresh. Preserve a meaningful keyboard position.
    document
      .getElementById(confirmed ? 'billing-notice' : 'error-message')
      ?.focus({ preventScroll: true });
  }
}

/** Resume the same canonical plan and billing interval, never a newly selected price. */
function resumePendingCheckout() {
  if (
    billingBusy ||
    !checkoutIntentLoaded ||
    !pendingCheckout ||
    !['reserved', 'creating', 'open'].includes(pendingCheckout.state)
  ) {
    return;
  }
  const plan = planByTier(pendingCheckout.planId);
  if (
    !plan ||
    !canonicalPlansLoaded ||
    plan.intervals?.[pendingCheckout.billingInterval] !== true
  ) {
    showError('The earlier plan is unavailable. Cancel that checkout before choosing another.');
    return;
  }
  setBillingPeriod(pendingCheckout.billingInterval);
  handleSubscribe(plan.id);
}

/**
 * Wire the monthly/annual switch, guarding against double binding.
 */
function attachBillingToggle() {
  const toggle = document.getElementById('pricing-billing-switch');
  if (!toggle || toggle.dataset.pricingToggleAttached) {
    return;
  }
  toggle.dataset.pricingToggleAttached = 'true';
  toggle.addEventListener('click', () => {
    setBillingPeriod(activeBillingPeriod === BILLING_YEAR ? BILLING_MONTH : BILLING_YEAR);
  });
}

/**
 * Switch the whole page to a billing period and re-render every card.
 * @param {string} period BILLING_MONTH or BILLING_YEAR
 */
function setBillingPeriod(period) {
  activeBillingPeriod = period === BILLING_YEAR ? BILLING_YEAR : BILLING_MONTH;
  const annual = activeBillingPeriod === BILLING_YEAR;
  const toggle = document.getElementById('pricing-billing-switch');
  if (toggle) {
    toggle.setAttribute('aria-checked', String(annual));
    toggle.classList.toggle('is-annual', annual);
  }
  document.getElementById('pricing-monthly-label')?.classList.toggle('is-active', !annual);
  document.getElementById('pricing-annual-label')?.classList.toggle('is-active', annual);
  renderSubscriptionPlans();
}

/**
 * Render a persistent banner when a downgrade is scheduled for the next
 * billing period, or — higher priority — when the last payment failed.
 *
 * A failed payment drops entitlement to free immediately (see
 * webhooks/stripeWebhookHandler.js handleInvoicePaymentFailed), so without
 * this the page just showed the plan cards with nothing selected, giving no
 * indication the supplier lost access because a card was declined.
 */
async function renderDowngradeBanner() {
  const bannerContainer = document.getElementById('current-subscription-status');
  const version = ++bannerVersion;
  if (!bannerContainer) {
    return;
  }

  if (!billingStatusLoaded) {
    bannerContainer.textContent = '';
    return;
  }
  if (currentSubscription?.status === 'past_due') {
    const planName = planByTier(currentSubscription.plan)?.name || currentSubscription.plan;
    bannerContainer.innerHTML = `
      <div class="pricing-account-banner pricing-account-banner--danger" role="status" aria-live="polite">
        <span class="pricing-account-banner__icon" aria-hidden="true">⚠️</span>
        <div class="pricing-account-banner__body">
          <p class="pricing-account-banner__title">Payment failed</p>
          <p class="pricing-account-banner__message">Your last payment for ${escapeHtml(planName)} didn't go through, so premium features are paused. Manage your existing billing to resolve the payment before changing plan.</p>
          <button type="button" class="pricing-cta" data-action="manage-billing">Manage billing</button>
        </div>
      </div>
    `;
    return;
  }

  if (billingRecoveryRequired) {
    if (
      billingSubscriptionId &&
      currentUser?.subscriptionTier !== 'free' &&
      !currentSubscription?.stripeSubscriptionId &&
      currentSubscription?.id !== billingSubscriptionId
    ) {
      const access = planByTier(currentUser.subscriptionTier)?.name || currentUser.subscriptionTier;
      const billed = planByTier(billingRecoveryPlan)?.name || 'your separate plan';
      bannerContainer.innerHTML = `<div class="pricing-account-banner" role="status"><div class="pricing-account-banner__body"><p class="pricing-account-banner__title">Current access: ${escapeHtml(access)}</p><p class="pricing-account-banner__message">Your billing contract is for ${escapeHtml(billed)}.</p><button type="button" class="pricing-cta" data-action="manage-billing">Manage billing</button></div></div>`;
      return;
    }
    bannerContainer.innerHTML =
      '<div class="pricing-account-banner pricing-account-banner--danger" role="status"><div class="pricing-account-banner__body"><p class="pricing-account-banner__title">Existing billing needs attention</p><p class="pricing-account-banner__message">Resolve your existing subscription before starting a new one.</p><button type="button" class="pricing-cta" data-action="manage-billing">Manage billing</button></div></div>';
    return;
  }

  const pendingPlan = currentSubscription?.pendingPlan;
  if (!pendingPlan) {
    bannerContainer.innerHTML = '';
    return;
  }

  const currentTier = currentUser?.subscriptionTier || 'free';
  const currentPlanName = planByTier(currentTier)?.name || currentTier;
  const pendingPlanName = planByTier(pendingPlan)?.name || pendingPlan;

  const periodEnd =
    currentSubscription?.status === 'trialing'
      ? currentSubscription.trialEnd ||
        (!currentSubscription.stripeSubscriptionId && currentSubscription.currentPeriodEnd)
      : currentSubscription?.currentPeriodEnd;
  const dateStr = periodEnd
    ? new Date(periodEnd).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })
    : 'the end of your billing period';

  // Compute auto-pause warning: if the target plan has a lower maxPackages, warn
  // how many active packages will be paused when the downgrade takes effect.
  let pauseWarningHtml = '';
  const targetMax = PLAN_MAX_PACKAGES[pendingPlan];
  if (targetMax !== undefined && targetMax >= 0) {
    try {
      const pkgResp = await fetch('/api/me/packages', { credentials: 'include' });
      if (pkgResp.ok) {
        const pkgData = await pkgResp.json();
        const activeCount = (pkgData.items || []).filter(p => !p.paused).length;
        const willPause = Math.max(0, activeCount - targetMax);
        if (willPause > 0) {
          pauseWarningHtml = `<p class="pricing-account-banner__warning">⚠️ When the downgrade takes effect, ${willPause} active service${willPause === 1 ? '' : 's'} will be automatically paused to stay within the ${escapeHtml(pendingPlanName)} plan limit of ${targetMax} active services.</p>`;
        }
      }
    } catch {
      // Non-fatal — omit the warning if packages can't be fetched
    }
  }

  if (version !== bannerVersion) {
    return;
  }
  bannerContainer.innerHTML = `
    <div class="pricing-account-banner" role="status" aria-live="polite">
      <span class="pricing-account-banner__icon" aria-hidden="true">📋</span>
      <div class="pricing-account-banner__body">
        <p class="pricing-account-banner__title">Downgrade to ${escapeHtml(pendingPlanName)} scheduled</p>
        <p class="pricing-account-banner__message">Your ${escapeHtml(currentPlanName)} plan remains active until ${dateStr}. You can upgrade at any time.</p>
        ${pauseWarningHtml}
      </div>
    </div>
  `;
}

/**
 * Render subscription plan cards: canonical pricing + management state
 * (current plan / upgrade / downgrade / manage billing) for the current period.
 */
function hasManagedAccess() {
  return (
    billingStatusLoaded &&
    !billingRecoveryRequired &&
    currentUser?.subscriptionTier !== 'free' &&
    Boolean(currentSubscription && !currentSubscription.stripeSubscriptionId)
  );
}

function renderAccountPlan(currentTier) {
  const summary = document.getElementById('account-current-plan');
  if (!summary) {
    return;
  }
  summary.hidden =
    !billingStatusLoaded ||
    currentUser?.role !== 'supplier' ||
    billingRecoveryRequired ||
    currentSubscription?.status === 'past_due';
  if (summary.hidden) {
    return;
  }
  const managed = hasManagedAccess();
  const label = summary.querySelector('[data-current-plan-label]');
  label.textContent =
    (managed ? 'Current access: ' : 'Current plan: ') + planByTier(currentTier).name;
  const button = summary.querySelector('button');
  button.hidden = !currentSubscription?.stripeSubscriptionId || currentTier === 'free';
  button.disabled = billingBusy;
  summary.querySelector('a').hidden = !managed;
}

function renderSubscriptionPlans() {
  const currentTier = currentUser?.subscriptionTier || 'free';
  const currentIndex = PLAN_HIERARCHY.indexOf(currentTier);
  renderAccountPlan(currentTier);
  const toggle = document.getElementById('pricing-billing-switch');
  if (toggle) {
    toggle.disabled = billingBusy;
  }
  document
    .querySelectorAll('#current-subscription-status button[data-action="manage-billing"]')
    .forEach(button => {
      button.disabled = billingBusy;
    });
  const annual = activeBillingPeriod === BILLING_YEAR;

  Object.values(PLANS).forEach(plan => {
    const card = document.querySelector(`.pricing-card[data-plan="${plan.id}"]`);
    if (!card) {
      return;
    }

    const paid = plan.monthlyPrice > 0;
    const price = annual ? plan.annualMonthlyPrice : plan.monthlyPrice;
    const priceEl = card.querySelector('[data-pricing-price]');
    const billedLine = card.querySelector('[data-pricing-billed-line]');
    const normallyLine = card.querySelector('[data-pricing-normally]');
    const savingsLine = card.querySelector('[data-pricing-savings]');
    const cta = card.querySelector('.pricing-cta');
    const notice = card.querySelector('[data-pricing-account-notice]');

    if (priceEl) {
      priceEl.textContent = paid ? money(price) : 'Free';
    }
    if (billedLine) {
      billedLine.textContent = !paid
        ? 'No card required'
        : annual
          ? `${money(plan.annualTotal)} billed annually`
          : `${money(plan.monthlyPrice)} billed monthly`;
    }
    if (normallyLine) {
      const show = annual && paid && plan.annualMonthlyPrice < plan.monthlyPrice;
      normallyLine.hidden = !show;
      normallyLine.textContent = show ? `Normally ${money(plan.monthlyPrice)} per month` : '';
    }
    if (savingsLine) {
      const show = annual && plan.annualSaving > 0;
      savingsLine.hidden = !show;
      savingsLine.textContent = show ? `Save ${money(plan.annualSaving)} a year` : '';
    }

    applyCardState(cta, notice, plan, currentTier, currentIndex);
  });
  renderPendingCheckout();
}

/**
 * Set a card's call-to-action label, click behaviour and account notice,
 * based on how this plan relates to the supplier's current tier.
 * @param {HTMLElement|null} cta
 * @param {HTMLElement|null} notice
 * @param {Object} plan
 * @param {string} currentTier
 * @param {number} currentIndex
 */
function applyCardState(cta, notice, plan, currentTier, currentIndex) {
  if (!cta) {
    return;
  }
  // Reset to a fresh, clickable link each render — re-renders happen on
  // every billing-period toggle, so stale disabled/handler state must not
  // carry over from a previous pass.
  cta.classList.remove('is-inert', 'is-current', 'secondary');
  cta.removeAttribute('aria-disabled');
  cta.removeAttribute('role');
  cta.removeAttribute('tabindex');
  delete cta.dataset.action;
  delete cta.dataset.planId;
  cta.setAttribute('href', '#');
  if (notice) {
    notice.hidden = true;
    notice.textContent = '';
    notice.classList.remove('pricing-account-notice--warning');
  }

  const planIndex = PLAN_HIERARCHY.indexOf(plan.tier);
  const isCurrent = plan.tier === currentTier;
  if (!showAvailableBillingAction(cta, plan, currentTier)) {
    return;
  }

  if (isCurrent) {
    renderCurrentPlanAction(cta, notice, plan);
    return;
  }

  if (hasManagedAccess()) {
    disablePlanLink(cta, 'Not available on managed access');
    return;
  }
  if (!canSelectPlan(cta, plan, currentTier)) {
    return;
  }
  if (planIndex > currentIndex) {
    cta.textContent =
      currentTier === 'free' && pendingCheckout
        ? 'Continue checkout'
        : currentTier === 'free' && checkoutTrialDays > 0
          ? `Start ${checkoutTrialDays}-day trial`
          : `Upgrade to ${plan.name}`;
    cta.dataset.action = 'upgrade';
    cta.dataset.planId = plan.id;
  } else {
    // Downgrade target
    cta.textContent = plan.tier === 'free' ? 'Downgrade to Starter' : `Downgrade to ${plan.name}`;
    cta.classList.add('secondary');
    cta.dataset.action = 'downgrade';
    cta.dataset.planId = plan.id;
  }
}

// A disabled or recovery-only account must not reach any plan change action.
function showAvailableBillingAction(cta, plan, currentTier) {
  if (billingBusy || !billingStatusLoaded || !currentUser || currentUser.role !== 'supplier') {
    disablePlanLink(cta, billingBusy ? 'Please wait…' : 'Plan status unavailable');
    return false;
  }
  if (
    billingRecoveryRequired ||
    (currentSubscription?.status === 'past_due' && currentSubscription.stripeSubscriptionId)
  ) {
    if (plan.tier === billingRecoveryPlan && plan.tier !== 'free') {
      cta.textContent = 'Manage billing';
      cta.dataset.action = 'manage-billing';
    } else {
      disablePlanLink(
        cta,
        plan.tier === currentTier ? 'Current access' : 'Resolve existing billing first'
      );
    }
    return false;
  }

  return true;
}

function renderCurrentPlanAction(cta, notice, plan) {
  const managed = hasManagedAccess();
  disablePlanLink(cta, managed ? 'Current access' : 'Current plan');
  cta.classList.add('is-current');
  if (plan.tier !== 'free') {
    const boundary =
      currentSubscription?.status === 'trialing'
        ? currentSubscription.trialEnd ||
          (!currentSubscription.stripeSubscriptionId && currentSubscription.currentPeriodEnd)
        : currentSubscription?.currentPeriodEnd;
    if (notice && boundary) {
      const dateStr = new Date(boundary).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
      const pendingPlan = currentSubscription.pendingPlan;
      if (managed) {
        notice.textContent = `Access ends ${dateStr}`;
      } else if (currentSubscription.cancelAtPeriodEnd && pendingPlan) {
        notice.textContent = `Downgrades to ${planByTier(pendingPlan)?.name || pendingPlan} on ${dateStr}`;
        notice.classList.add('pricing-account-notice--warning');
      } else if (currentSubscription.cancelAtPeriodEnd) {
        notice.textContent = `Cancels on ${dateStr}`;
        notice.classList.add('pricing-account-notice--warning');
      } else {
        notice.textContent =
          currentSubscription.status === 'trialing' ? `Trial ends ${dateStr}` : `Renews ${dateStr}`;
      }
      notice.hidden = false;
    }
  }
}

function canSelectPlan(cta, plan, currentTier) {
  if (currentTier === 'free' && plan.tier !== 'free') {
    if (!checkoutIntentLoaded) {
      disablePlanLink(cta, 'Checkout status unavailable');
      return false;
    }
    if (
      pendingCheckout &&
      (pendingCheckout.planId !== plan.tier ||
        pendingCheckout.billingInterval !== activeBillingPeriod ||
        !['reserved', 'creating', 'open'].includes(pendingCheckout.state))
    ) {
      disablePlanLink(cta, 'Resolve pending checkout first');
      return false;
    }
  }
  if (
    !canonicalPlansLoaded ||
    (plan.tier !== 'free' && (!plan.checkout || plan.intervals?.[activeBillingPeriod] !== true))
  ) {
    disablePlanLink(cta, 'Plan unavailable');
    return false;
  }
  return true;
}

/** Disable a plan action without leaving an actionable link or stale handler. */
function disablePlanLink(cta, text) {
  cta.textContent = text;
  cta.setAttribute('role', 'link');
  cta.classList.add('is-inert');
  cta.setAttribute('aria-disabled', 'true');
  cta.setAttribute('tabindex', '-1');
  cta.removeAttribute('href');
}

// Attach a single delegated click handler once — cards are re-rendered in
// place (never replaced), so this only needs to run once at load.
document.addEventListener('click', event => {
  const cta = event.target.closest('.pricing-cta[data-action], .account-plan-action[data-action]');
  if (!cta) {
    return;
  }
  event.preventDefault();
  if (billingBusy || cta.getAttribute('aria-disabled') === 'true') {
    return;
  }
  const action = cta.dataset.action;
  if (action === 'manage-billing') {
    openBillingPortal();
  } else if (action === 'resume-checkout') {
    resumePendingCheckout();
  } else if (action === 'recheck-checkout') {
    recheckPendingCheckout();
  } else if (action === 'cancel-checkout') {
    cancelPendingCheckout();
  } else if (action === 'upgrade' || action === 'downgrade') {
    handleSubscribe(cta.dataset.planId);
  }
});

/**
 * Headers for a state-changing request, fetching a CSRF token first if the page has none yet.
 */
async function buildJsonHeaders(force = false) {
  let token = force ? '' : window.__CSRF_TOKEN__ || '';
  if (!token) {
    const response = await fetch('/api/v1/csrf-token', {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = await response.json().catch(() => ({}));
    token = data.csrfToken || data.token || '';
    if (!response.ok || !token) {
      throw new Error('Could not secure the billing request. Please try again.');
    }
    window.__CSRF_TOKEN__ = token;
  }
  return { 'Content-Type': 'application/json', 'X-CSRF-Token': token };
}

/** One retry is allowed only for a refusal that confirmed CSRF validation prevented the action. */
async function billingRequest(path, body, headers) {
  const send = async requestHeaders => {
    const response = await fetch(path, {
      method: 'POST',
      headers: requestHeaders,
      credentials: 'include',
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  };
  let result = await send(headers || (await buildJsonHeaders()));
  if (
    result.response.status === 403 &&
    /^(?:Invalid CSRF token|CSRF token missing)$/i.test(result.data.error || '')
  ) {
    result = await send(await buildJsonHeaders(true));
  }
  if (!result.response.ok) {
    const error = new Error(
      result.data.error || result.data.message || 'Billing request failed. Please try again.'
    );
    error.code = result.data.code || '';
    throw error;
  }
  return result.data;
}

/**
 * POST an upgrade or downgrade for the current subscription and return nothing on success.
 */
async function changeCurrentSubscription(action, newPlan, headers, billingInterval) {
  await billingRequest(
    `/api/v2/subscriptions/${encodeURIComponent(currentSubscription.id)}/${action}`,
    { newPlan, billingInterval },
    headers
  );
}

/** Refresh canonical account state after a confirmed change. */
async function refreshSubscriptionView() {
  const [loaded] = await Promise.all([loadSubscriptionStatus(), loadCheckoutIntent()]);
  if (!loaded) {
    showError('Your account could not be refreshed. Reload before changing your plan again.');
  }
  await renderDowngradeBanner();
  renderSubscriptionPlans();
}

/**
 * Downgrade, or upgrade between two paid plans, while already subscribed.
 */
async function changePaidPlan(plan, currentTier, headers, billingInterval) {
  const isUpgrade = PLAN_HIERARCHY.indexOf(plan.tier) > PLAN_HIERARCHY.indexOf(currentTier);
  if (isUpgrade) {
    await changeCurrentSubscription('upgrade', plan.tier, headers, billingInterval);
    showSuccess(`Successfully upgraded to ${plan.name}!`);
  } else {
    await changeCurrentSubscription('downgrade', plan.tier, headers, billingInterval);
    showSuccess(
      `Downgrade to ${plan.name} scheduled. Your current plan remains active until the end of your billing period.`
    );
  }
  await refreshSubscriptionView();
}

/**
 * New subscription (from Starter/free, or no subscription record yet): go to Stripe's page.
 */
async function startNewSubscription(plan, headers, billingInterval) {
  const data = await billingRequest(
    '/api/v2/subscriptions/create-checkout-session',
    {
      planId: plan.id,
      billingInterval,
      successUrl: `${window.location.origin}/supplier/subscription?billing=success`,
      cancelUrl: `${window.location.origin}/supplier/subscription?billing=cancelled`,
    },
    headers
  );
  if (!data.url) {
    throw new Error('No checkout URL returned');
  }
  const safeUrl = window.EFCheckoutUrl?.resolve(data.url);
  if (!safeUrl) {
    throw new Error('The payment page address was not recognised. Please try again.');
  }
  window.location.href = safeUrl;
}

function subscriptionChangeRequest(planId) {
  if (
    billingBusy ||
    !billingStatusLoaded ||
    !canonicalPlansLoaded ||
    currentUser?.role !== 'supplier'
  ) {
    return null;
  }
  if (hasManagedAccess()) {
    showError('Contact support to change your managed access.');
    return null;
  }
  const plan = PLANS[planId];
  if (
    !plan ||
    (plan.tier !== 'free' && (!plan.checkout || plan.intervals?.[activeBillingPeriod] !== true))
  ) {
    showError('This plan or billing interval is unavailable.');
    return null;
  }
  if (
    billingRecoveryRequired ||
    (currentSubscription?.status === 'past_due' && currentSubscription.stripeSubscriptionId)
  ) {
    showError('Resolve your existing subscription through billing before changing plans.');
    return null;
  }

  const currentTier = currentUser.subscriptionTier;
  const billingInterval = activeBillingPeriod;
  if (
    currentTier === 'free' &&
    (!checkoutIntentLoaded ||
      (pendingCheckout &&
        (pendingCheckout.planId !== plan.tier ||
          pendingCheckout.billingInterval !== billingInterval ||
          !['reserved', 'creating', 'open'].includes(pendingCheckout.state))))
  ) {
    showError('Resolve the earlier checkout before changing your plan.');
    return null;
  }
  if (plan.tier === currentTier) {
    showError(`You are already on the ${plan.name} plan.`);
    return null;
  }
  return { plan, currentTier, billingInterval };
}

/**
 * Handle subscription button click (new subscription, upgrade, or downgrade)
 * @param {string} planId
 */
async function handleSubscribe(planId) {
  const result = subscriptionChangeRequest(planId);
  if (!result) {
    return;
  }
  const { plan, currentTier, billingInterval } = result;
  let navigating = false;
  billingBusy = true;
  renderSubscriptionPlans();
  try {
    const headers = await buildJsonHeaders();
    if (plan.tier === 'free') {
      if (!currentSubscription?.id) {
        navigating = true;
        window.location.href = '/dashboard/supplier';
        return;
      }
      await changeCurrentSubscription('downgrade', 'free', headers, billingInterval);
      showSuccess(
        'Downgrade to Starter scheduled. Your current plan remains active until the end of your billing period.'
      );
      await refreshSubscriptionView();
    } else if (currentTier !== 'free' && currentSubscription?.id) {
      await changePaidPlan(plan, currentTier, headers, billingInterval);
    } else {
      await startNewSubscription(plan, headers, billingInterval);
      navigating = true;
    }
  } catch (error) {
    showError(error.message || 'Failed to process subscription request. Please try again.');
    if (
      [
        'SUBSCRIPTION_ALREADY_EXISTS',
        'BILLING_RECOVERY_REQUIRED',
        'BILLING_CHANGE_UNCONFIRMED',
        'CHECKOUT_IN_PROGRESS',
        'CHECKOUT_CHANGED',
        'CHECKOUT_CONFIRMATION_PENDING',
        'CHECKOUT_CANCELLATION_PENDING',
        'CHECKOUT_STATUS_UNAVAILABLE',
      ].includes(error.code)
    ) {
      await refreshSubscriptionView();
      if (error.code === 'BILLING_RECOVERY_REQUIRED' && currentUser.subscriptionTier === 'free') {
        billingRecoveryRequired = true;
        await renderDowngradeBanner();
      }
    }
  } finally {
    if (!navigating) {
      billingBusy = false;
      renderSubscriptionPlans();
    }
  }
}

/**
 * Open Stripe billing portal
 */
async function openBillingPortal() {
  if (billingBusy || !billingStatusLoaded || currentUser?.role !== 'supplier') {
    return;
  }
  billingBusy = true;
  renderSubscriptionPlans();
  let navigating = false;
  try {
    if (!billingSubscriptionId) {
      throw new Error(
        'Could not identify your billing contract. Reload this page or contact support.'
      );
    }
    const data = await billingRequest('/api/payments/create-portal-session', {
      subscriptionId: billingSubscriptionId,
      returnUrl: window.location.href,
    });
    const safeUrl = data.url && window.EFCheckoutUrl?.resolve(data.url);
    if (!safeUrl) {
      throw new Error('The payment page address was not recognised. Please try again.');
    }
    window.location.href = safeUrl;
    navigating = true;
  } catch (error) {
    showError(error.message || 'Failed to open billing portal. Please try again.');
  } finally {
    if (!navigating) {
      billingBusy = false;
      renderSubscriptionPlans();
    }
  }
}

/**
 * Show error message
 */
function showError(message) {
  showFeedback('error-message', message);
}

/** Show confirmation only after an authoritative billing operation. */
function showSuccess(message) {
  showFeedback('success-message', message);
}

/** Neutral, persistent checkout status; a return URL is not evidence of payment. */
function showNotice(message) {
  const container = document.getElementById('billing-notice');
  if (container) {
    container.textContent = message;
    container.hidden = !message;
  }
}

/** Replace old feedback without letting an older timer hide a newer message. */
function showFeedback(id, message) {
  clearTimeout(feedbackTimer);
  ['error-message', 'success-message'].forEach(key => {
    const container = document.getElementById(key);
    if (container) {
      container.hidden = key !== id;
      if (key === id) {
        container.textContent = message;
        container.scrollIntoView?.({ behavior: 'instant', block: 'center' });
      }
    }
  });
  feedbackTimer = setTimeout(() => {
    const container = document.getElementById(id);
    if (container) {
      container.hidden = true;
    }
  }, ERROR_DISPLAY_TIMEOUT);
}

/**
 * Minimal HTML escaping for text interpolated into innerHTML.
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  const div = document.createElement('div');
  div.textContent = String(value === null || value === undefined ? '' : value);
  return div.innerHTML;
}

// Make functions available globally (used by inline handlers elsewhere, if any)
window.handleSubscribe = handleSubscribe;
window.openBillingPortal = openBillingPortal;

// Initialize on page load
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSubscriptionPage);
} else {
  initSubscriptionPage();
}
