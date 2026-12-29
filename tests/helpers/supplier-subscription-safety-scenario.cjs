'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');
const { PLAN_PRESENTATION } = require('../../config/billingPlans');
const source = fs.readFileSync('public/supplier/js/subscription.js', 'utf8');
const html = fs.readFileSync('public/supplier/subscription.html', 'utf8');
const sleep = () => new Promise(r => setTimeout(r, 10));
async function settle() {
  for (let i = 0; i < 6; i++) {
    await sleep();
  }
}
function plans(year = true) {
  return Object.entries(PLAN_PRESENTATION).map(([tier, presentation]) => ({
    tier,
    checkout: tier !== 'free',
    intervals: { month: tier !== 'free', year: year && tier !== 'free' },
    presentation,
  }));
}
async function fixture({
  status = 200,
  tier = 'free',
  record = null,
  recovery = false,
  query = '',
  trial = 0,
  year = true,
  hold = false,
  role = 'supplier',
  plansStatus = 200,
  intent = null,
  intentStatus = 200,
  cancelFails = false,
} = {}) {
  const dom = new JSDOM(html, {
    url: `https://nowtrades.test/supplier/subscription${query}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window,
    d = w.document;
  const requests = [];
  let release = null;
  let pending = intent;
  w.Element.prototype.scrollIntoView = () => {};
  w.alert = () => {};
  w.console.error = () => {};
  w.EFCheckoutUrl = { resolve: () => null };
  const timer = w.setTimeout.bind(w);
  w.setTimeout = (fn, delay, ...args) =>
    timer(fn, delay === 1500 || delay === 500 ? 0 : delay, ...args);
  let csrf = 0;
  w.fetch = async (path, opt = {}) => {
    requests.push({
      path,
      method: opt.method || 'GET',
      body: opt.body ? JSON.parse(opt.body) : undefined,
      header: opt.headers?.['X-CSRF-Token'],
    });
    if (path === '/api/v1/auth/me') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ user: { id: 'fixture-user', role, subscriptionTier: tier } }),
      };
    }
    if (path === '/api/v2/subscriptions/me') {
      return {
        ok: status === 200,
        status,
        json: async () => ({
          success: true,
          plan: tier,
          subscription: record,
          billingRecoveryRequired: recovery,
          billingRecoveryPlan: record?.plan,
          checkoutTrialDays: trial,
        }),
      };
    }
    if (path === '/api/v2/subscriptions/checkout-intent') {
      return {
        ok: intentStatus === 200,
        status: intentStatus,
        json: async () => ({ intent: pending }),
      };
    }
    if (path === '/api/v2/subscriptions/checkout-intent/cancel') {
      if (cancelFails) {
        pending = { ...pending, state: 'cancelling' };
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: 'Cancellation could not be verified' }),
        };
      }
      pending = null;
      return { ok: true, status: 200, json: async () => ({ cancelled: true }) };
    }
    if (path === '/api/v2/subscriptions/plans') {
      return {
        ok: plansStatus === 200,
        status: plansStatus,
        json: async () => ({ billing: plans(year) }),
      };
    }
    if (path === '/api/v1/csrf-token') {
      return { ok: true, status: 200, json: async () => ({ csrfToken: `csrf-${++csrf}` }) };
    }
    if (path === '/api/v2/subscriptions/create-checkout-session') {
      if (hold) {
        await new Promise(r => (release = r));
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ url: 'https://checkout.stripe.com/synthetic' }),
      };
    }
    if (path === '/api/payments/create-portal-session') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ url: 'https://billing.stripe.com/synthetic' }),
      };
    }
    throw Error(path);
  };
  w.eval(source);
  await settle();
  const card = id => d.querySelector(`[data-pricing-plan="${id}"]`);
  const text = id => d.querySelector(`#${id}`)?.textContent || '';
  const click = id =>
    card(id).dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  return { w, d, dom, requests, card, text, click, release: () => release?.() };
}
(async () => {
  const out = {};
  const due = await fixture({
    record: {
      id: 'existing',
      plan: 'pro',
      status: 'past_due',
      stripeSubscriptionId: 'sub_synthetic',
    },
    recovery: true,
  });
  out.recoveryCard = due.card('pro').textContent;
  out.recoveryOtherDisabled = due.card('pro_plus').getAttribute('aria-disabled') === 'true';
  out.recoveryBanner = due.text('current-subscription-status').includes('Payment failed');
  due.click('pro');
  await settle();
  out.recoveryPortal = due.requests.filter(
    r => r.path === '/api/payments/create-portal-session'
  ).length;
  out.recoveryCheckout = due.requests.filter(r =>
    r.path.endsWith('create-checkout-session')
  ).length;
  due.dom.window.close();
  const forged = await fixture({ query: '?billing=success&session_id=unverified' });
  out.forgedSuccessAbsent = !/Payment successful/i.test(forged.text('success-message'));
  out.forgedPending = forged.text('billing-notice').includes('has not been confirmed');
  out.noQuery = forged.w.location.search === '';
  out.noDefaultTrial = !/trial/i.test(forged.card('pro').textContent);
  forged.dom.window.close();
  const trial = await fixture({ trial: 14, year: false });
  out.trialLabel = trial.card('pro').textContent;
  trial.d.querySelector('#pricing-billing-switch').click();
  await settle();
  out.unconfiguredYearDisabled = trial.card('pro').getAttribute('aria-disabled') === 'true';
  trial.dom.window.close();
  const unavailable = await fixture({ status: 503 });
  out.failedStatusDisabled = unavailable.card('pro').getAttribute('aria-disabled') === 'true';
  await unavailable.w.handleSubscribe('pro');
  out.failedStatusNoCheckout = !unavailable.requests.some(r =>
    r.path.endsWith('create-checkout-session')
  );
  unavailable.dom.window.close();
  const unknownPlans = await fixture({ plansStatus: 503 });
  out.failedPlanDisabled = unknownPlans.card('pro').getAttribute('aria-disabled') === 'true';
  unknownPlans.dom.window.close();
  const concurrent = await fixture({ hold: true });
  concurrent.click('pro');
  await settle();
  concurrent.click('pro_plus');
  await settle();
  out.concurrentCheckout = concurrent.requests.filter(r =>
    r.path.endsWith('create-checkout-session')
  ).length;
  // Release only the page's synthetic held checkout; no payment provider is contacted.
  concurrent.release();
  await settle();
  concurrent.dom.window.close();
  const customer = await fixture({ role: 'customer' });
  await customer.w.handleSubscribe('pro');
  out.customerNoCheckout = !customer.requests.some(r => r.path.endsWith('create-checkout-session'));
  customer.dom.window.close();
  const prior = {
    attemptId: 'attempt-synthetic',
    state: 'open',
    planId: 'pro',
    billingInterval: 'month',
  };
  const pending = await fixture({ intent: prior });
  out.pendingContinue = pending.card('pro').textContent === 'Continue checkout';
  out.otherPlanBlocked = pending.card('pro_plus').getAttribute('aria-disabled') === 'true';
  pending.d.querySelector('[data-action="cancel-checkout"]').click();
  await settle();
  out.cancelExact =
    pending.requests.find(r => r.path.endsWith('checkout-intent/cancel'))?.body.attemptId ===
    prior.attemptId;
  out.cancelledUnlocks =
    pending.d.querySelector('#pending-checkout').hidden &&
    pending.card('pro_plus').getAttribute('aria-disabled') !== 'true';
  pending.dom.window.close();
  const uncertain = await fixture({ intent: prior, cancelFails: true });
  uncertain.d.querySelector('[data-action="cancel-checkout"]').click();
  await settle();
  out.uncertainStillBlocked =
    uncertain.card('pro').getAttribute('aria-disabled') === 'true' &&
    uncertain.d.querySelector('[data-action="cancel-checkout"]').textContent ===
      'Check cancellation';
  uncertain.dom.window.close();
  const resume = await fixture({ intent: prior });
  resume.d.querySelector('[data-action="resume-checkout"]').click();
  await settle();
  const resumed = resume.requests.find(r => r.path.endsWith('create-checkout-session'));
  out.resumeExact = resumed?.body.planId === 'pro' && resumed.body.billingInterval === 'month';
  resume.dom.window.close();
  const unknownIntent = await fixture({ intentStatus: 503 });
  out.unknownIntentBlocked = unknownIntent.card('pro').getAttribute('aria-disabled') === 'true';
  unknownIntent.dom.window.close();
  const complete = await fixture({ intent: { ...prior, state: 'completed' } });
  out.completeBlocked =
    complete.card('pro').getAttribute('aria-disabled') === 'true' &&
    !complete.d.querySelector('[data-action="cancel-checkout"],[data-action="resume-checkout"]') &&
    !!complete.d.querySelector('[data-action="recheck-checkout"]');
  complete.dom.window.close();
  console.log(JSON.stringify(out));
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
