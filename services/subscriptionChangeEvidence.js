'use strict';

const { resolvePriceId } = require('../config/billingPlans');
const ENDED = new Set(['canceled', 'incomplete_expired']);
const OPEN = new Set(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused']);
const ref = value => (typeof value === 'string' ? value : value?.id);

function unconfirmed(
  message = 'Billing could not confirm the change. Check your subscription before retrying.'
) {
  return Object.assign(new Error(message), { statusCode: 503, code: 'BILLING_CHANGE_UNCONFIRMED' });
}

async function currentContract(stripe, local) {
  if (!stripe || !local.stripeSubscriptionId || !local.stripeCustomerId) {
    throw unconfirmed();
  }
  let remote;
  try {
    remote = await stripe.subscriptions.retrieve(local.stripeSubscriptionId);
  } catch {
    throw unconfirmed();
  }
  if (
    remote?.id !== local.stripeSubscriptionId ||
    ref(remote.customer) !== local.stripeCustomerId ||
    (remote.metadata?.userId && remote.metadata.userId !== local.userId) ||
    (!OPEN.has(remote.status) && !ENDED.has(remote.status))
  ) {
    throw unconfirmed();
  }
  return remote;
}

// A write acknowledgement (or a lost one) is not evidence of the resulting state.
async function attemptAndObserve(write, read) {
  try {
    await write();
  } catch {
    // It may already have committed. Read current state before deciding what to tell the account.
  }
  return read();
}

async function releaseForDirectChange(stripe, local, remote, save) {
  const metadata = { ...local.metadata };
  let expected = metadata.stripeScheduleId || null;
  if (metadata.scheduleCreateKey && remote.schedule) {
    const recovered = await stripe.subscriptionSchedules.create(
      { from_subscription: local.stripeSubscriptionId },
      { idempotencyKey: metadata.scheduleCreateKey }
    );
    if (!activeSchedule(recovered, local) || recovered.id !== ref(remote.schedule)) {
      throw unconfirmed();
    }
    expected = recovered.id;
    metadata.stripeScheduleId = expected;
    delete metadata.scheduleCreateKey;
    await save({ metadata });
  }
  if (remote.schedule !== null && (!expected || ref(remote.schedule) !== expected)) {
    throw unconfirmed(
      'An existing billing schedule could not be verified. Check your subscription before changing it.'
    );
  }
  if (!expected && !metadata.scheduleCreateKey) {
    return remote;
  }
  delete metadata.scheduleCreateKey;
  const current =
    remote.schedule === null
      ? remote
      : await attemptAndObserve(
          () => stripe.subscriptionSchedules.release(expected),
          () => currentContract(stripe, local)
        );
  if (current.schedule !== null) {
    throw unconfirmed();
  }
  // Preserve the handle on uncertainty. Clear a previous pending tier only after a
  // fresh exact read confirms it no longer owns this subscription.
  await save({
    metadata: { ...metadata, stripeScheduleId: null },
    pendingPlan: null,
    pendingBillingInterval: null,
    cancelAtPeriodEnd: current.cancel_at_period_end === true,
  });
  return current;
}

/** Repeated requests first read the exact current contract before dispatching any write. */
function operationKey(local, operation) {
  // A later change back to the same tier must not replay an older cycle's receipt.
  // Keys are stable for retries of the same persisted version only.
  return {
    idempotencyKey: [
      'plan',
      local.id,
      local.updatedAt || local.currentPeriodStart || 'initial',
      operation,
    ].join(':'),
  };
}

function matchesLocalPrice(local, item) {
  const currentCycle = local.billingInterval || 'month';
  const configured = resolvePriceId(local.plan, currentCycle);
  const known = local.metadata?.providerPriceId;
  return Boolean(
    item?.price?.id &&
    item.price.recurring?.interval === currentCycle &&
    (item.price.id === configured || (known && item.price.id === known))
  );
}

function matchesPrice(item, target) {
  return (
    item?.price?.id === target.priceId && item.price.recurring?.interval === target.billingInterval
  );
}

async function confirmUpgrade(stripe, local, remote, resolved) {
  const items = remote.items?.data;
  const item = items?.[0];
  if (remote.items?.has_more || items?.length !== 1 || !item?.id || item.quantity !== 1) {
    throw unconfirmed('The existing subscription price could not be verified.');
  }
  const matches = observed => {
    const observedItems = observed?.items?.data;
    return (
      ['active', 'trialing'].includes(observed?.status) &&
      observed.schedule === null &&
      observed.cancel_at_period_end === false &&
      !observed.pending_update &&
      !observed.items?.has_more &&
      observedItems?.length === 1 &&
      observedItems[0].id === item.id &&
      observedItems[0].quantity === 1 &&
      matchesPrice(observedItems[0], resolved)
    );
  };
  if (matches(remote)) {
    return remote;
  }
  if (!matchesLocalPrice(local, item)) {
    throw unconfirmed('The current billing plan has changed. Refresh before upgrading.');
  }
  const after = await attemptAndObserve(
    () =>
      stripe.subscriptions.update(
        local.stripeSubscriptionId,
        {
          items: [{ id: item.id, price: resolved.priceId }],
          cancel_at_period_end: false,
          proration_behavior: 'create_prorations',
          metadata: {
            ...remote.metadata,
            planId: resolved.planId,
            billingInterval: resolved.billingInterval,
            downgrade_to: '',
          },
        },
        operationKey(local, `up:${resolved.priceId}`)
      ),
    () => currentContract(stripe, local)
  );
  return matches(after) ? after : null;
}

async function confirmEnd(stripe, local, immediately, saveRelease, { downgrade = false } = {}) {
  let current = await currentContract(stripe, local);
  if (ENDED.has(current.status)) {
    return { ended: true, status: current.status };
  }
  current = await releaseForDirectChange(stripe, local, current, saveRelease);
  if (ENDED.has(current.status)) {
    return { ended: true, status: current.status };
  }
  if (!immediately && current.cancel_at_period_end === true) {
    return { ended: false };
  }
  const write = immediately
    ? () => stripe.subscriptions.cancel(local.stripeSubscriptionId)
    : () =>
        stripe.subscriptions.update(
          local.stripeSubscriptionId,
          {
            cancel_at_period_end: true,
            ...(downgrade
              ? {
                  metadata: {
                    ...current.metadata,
                    planId: local.plan,
                    billingInterval: local.billingInterval || 'month',
                    downgrade_to: 'free',
                  },
                }
              : {}),
          },
          operationKey(local, 'end-at-renewal')
        );
  const after = await attemptAndObserve(write, () => currentContract(stripe, local));
  if (ENDED.has(after.status)) {
    return { ended: true, status: after.status };
  }
  if (!immediately && after.cancel_at_period_end === true && after.schedule === null) {
    return { ended: false };
  }
  throw unconfirmed();
}

function rejectUnmanagedSchedule(local, remote) {
  if (
    remote.schedule !== null &&
    (!ref(remote.schedule) || ref(remote.schedule) !== local.metadata?.stripeScheduleId)
  ) {
    throw unconfirmed('A different billing schedule is already managing this subscription.');
  }
}

function activeSchedule(schedule, local) {
  return Boolean(
    schedule?.id &&
    schedule.status === 'active' &&
    ref(schedule.subscription) === local.stripeSubscriptionId &&
    ref(schedule.customer) === local.stripeCustomerId
  );
}

function scheduledPricesMatch(schedule, local, phases) {
  if (!activeSchedule(schedule, local) || schedule.end_behavior !== 'release') {
    return false;
  }
  // Stripe may retain earlier completed phases. Match by the current phase
  // boundary, not array index 0. Ignore only phases which already ended.
  const currentStart = phases[0].start_date;
  const relevant = (schedule.phases || []).filter(phase => phase.start_date >= currentStart);
  return (
    relevant.length === 2 &&
    relevant[0].start_date === currentStart &&
    relevant[0].end_date === phases[0].end_date &&
    relevant[1].start_date === phases[0].end_date &&
    (!phases[0].trial_end || relevant[0].trial_end === phases[0].trial_end) &&
    relevant.every(
      (phase, i) =>
        phase.items?.length === 1 &&
        ref(phase.items[0].price) === phases[i].items[0].price &&
        phase.items[0].quantity === phases[i].items[0].quantity
    )
  );
}

async function scheduleLowerPaidTier(stripe, local, resolved, save) {
  const remote = await currentContract(stripe, local);
  if (!['active', 'trialing'].includes(remote.status)) {
    throw unconfirmed();
  }
  const items = remote.items?.data;
  if (
    remote.items?.has_more ||
    items?.length !== 1 ||
    items[0].quantity !== 1 ||
    !ref(items[0].price)
  ) {
    throw unconfirmed('The existing subscription price could not be verified.');
  }
  if (!matchesLocalPrice(local, items[0])) {
    throw unconfirmed('The current billing plan has changed. Refresh before scheduling.');
  }
  let metadata = { ...local.metadata };
  const key = metadata.scheduleCreateKey;
  // An unacknowledged create can attach a schedule at the provider. Replay only the
  // durable key for that exact from_subscription operation; never take over another schedule.
  let schedule;
  if (key || remote.schedule === null) {
    const createKey = key || operationKey(local, 'create-schedule').idempotencyKey;
    if (!key) {
      metadata = { ...metadata, stripeScheduleId: null, scheduleCreateKey: createKey };
      await save({ metadata });
    }
    schedule = await stripe.subscriptionSchedules.create(
      { from_subscription: local.stripeSubscriptionId },
      { idempotencyKey: createKey }
    );
    const observed = await currentContract(stripe, local);
    if (!activeSchedule(schedule, local) || ref(observed.schedule) !== schedule.id) {
      throw unconfirmed();
    }
  } else {
    rejectUnmanagedSchedule(local, remote);
    schedule = await stripe.subscriptionSchedules.retrieve(ref(remote.schedule));
    if (!activeSchedule(schedule, local) || schedule.id !== ref(remote.schedule)) {
      throw unconfirmed();
    }
  }
  const current = schedule.current_phase;
  if (
    !Number.isSafeInteger(current?.start_date) ||
    !Number.isSafeInteger(current?.end_date) ||
    current.end_date <= current.start_date
  ) {
    throw unconfirmed();
  }
  const nextRenewal = items[0].current_period_end ?? remote.current_period_end ?? current.end_date;
  if (
    !Number.isSafeInteger(nextRenewal) ||
    nextRenewal <= current.start_date ||
    nextRenewal > current.end_date
  ) {
    throw unconfirmed(
      'The renewal boundary could not be verified. Review the existing billing schedule.'
    );
  }
  // Do not silently drop negotiated discounts, invoice extras, or item-level tax overrides
  // from a non-standard schedule when building the simple public-plan phases.
  const sourcePhase = schedule.phases?.find(p => p.start_date === current.start_date);
  if (
    sourcePhase?.discounts?.length ||
    sourcePhase?.add_invoice_items?.length ||
    sourcePhase?.default_tax_rates?.length ||
    sourcePhase?.items?.some(i => i.discounts?.length || i.tax_rates?.length) ||
    remote.discounts?.length ||
    items[0].discounts?.length ||
    items[0].tax_rates?.length
  ) {
    throw unconfirmed(
      'This subscription has custom billing terms. Use Manage billing to change it.'
    );
  }
  if (
    remote.status === 'trialing' &&
    (!Number.isSafeInteger(remote.trial_end) ||
      remote.trial_end < current.start_date ||
      remote.trial_end > nextRenewal)
  ) {
    throw unconfirmed();
  }
  const phases = [
    {
      items: [{ price: ref(items[0].price), quantity: 1 }],
      start_date: current.start_date,
      end_date: nextRenewal,
      ...(remote.status === 'trialing' && Number.isSafeInteger(remote.trial_end)
        ? { trial_end: remote.trial_end }
        : {}),
      proration_behavior: 'none',
      metadata: {
        ...remote.metadata,
        planId: local.plan,
        billingInterval: local.billingInterval || 'month',
      },
    },
    {
      items: [{ price: resolved.priceId, quantity: 1 }],
      proration_behavior: 'none',
      metadata: {
        ...remote.metadata,
        planId: resolved.planId,
        billingInterval: resolved.billingInterval,
      },
    },
  ];
  // Persist the verified handle BEFORE the next provider operation: a failed phase write must remain recoverable.
  if (metadata.stripeScheduleId !== schedule.id || metadata.scheduleCreateKey) {
    delete metadata.scheduleCreateKey;
    await save({ metadata: { ...metadata, stripeScheduleId: schedule.id } });
  }
  if (!scheduledPricesMatch(schedule, local, phases)) {
    const observed = await attemptAndObserve(
      () =>
        stripe.subscriptionSchedules.update(
          schedule.id,
          { end_behavior: 'release', proration_behavior: 'none', phases },
          operationKey(local, `schedule:${schedule.id}:${resolved.priceId}`)
        ),
      () => stripe.subscriptionSchedules.retrieve(schedule.id)
    );
    if (observed?.id !== schedule.id || !scheduledPricesMatch(observed, local, phases)) {
      throw unconfirmed();
    }
  }
  return schedule.id;
}

module.exports = {
  currentContract,
  releaseForDirectChange,
  confirmEnd,
  confirmUpgrade,
  scheduleLowerPaidTier,
  unconfirmed,
};
