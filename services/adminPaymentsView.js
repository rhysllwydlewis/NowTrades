/**
 * The admin Payments page's view of payment records.
 *
 * The records Stripe checkout and its webhooks create look like this: a payment has `userId`,
 * `stripePaymentId`, a status of pending / succeeded / failed / refunded, `metadata.planId`
 * ("pro" or "pro_plus", with `metadata.billingInterval`) and usually an `amount` of 0, because
 * the money is recorded on the paid *invoice*. The page used to read `supplierId`, `planId`,
 * `total` and a status of "success", none of which exist, so real payments showed as Unknown,
 * N/A and £0.00, pending payments counted as revenue, refunds were never taken off, and "active
 * subscriptions" counted payments.
 *
 * Revenue here is what the paid invoices brought in, less what was refunded. This is the one
 * place that turns real records into what the page shows, so it can be tested.
 */

'use strict';

const { datedRefundMovements } = require('./paymentRefundState');

const GROUPS = Object.freeze({
  PAID: 'paid',
  PENDING: 'pending',
  FAILED: 'failed',
  REFUNDED: 'refunded',
  DISPUTED: 'disputed',
});

const PAID_STATUSES = new Set(['succeeded', 'success', 'completed', 'paid']);
const FAILED_STATUSES = new Set(['failed', 'canceled', 'cancelled', 'expired']);
const REFUNDED_STATUSES = new Set(['refunded', 'partially_refunded']);
const DISPUTED_STATUSES = new Set(['disputed', 'chargeback']);
const ACTIVE_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing']);

const PLAN_NAMES = Object.freeze({
  pro_monthly: 'Pro Monthly',
  pro_yearly: 'Pro Yearly',
  pro_plus_monthly: 'Pro+ Monthly',
  pro_plus_yearly: 'Pro+ Yearly',
});

/**
 * Which of the page's groups a payment status belongs to.
 * @param {string} status - Stored status
 * @returns {string} One of GROUPS (an unrecognised status counts as pending: not money yet)
 */
function statusGroup(status) {
  const normalised = String(status || '').toLowerCase();
  if (PAID_STATUSES.has(normalised)) {
    return GROUPS.PAID;
  }
  if (REFUNDED_STATUSES.has(normalised)) {
    return GROUPS.REFUNDED;
  }
  if (DISPUTED_STATUSES.has(normalised)) {
    return GROUPS.DISPUTED;
  }
  if (FAILED_STATUSES.has(normalised)) {
    return GROUPS.FAILED;
  }
  return GROUPS.PENDING;
}

/**
 * The plan a record is for, as one of the page's plan keys (pro_monthly, pro_plus_yearly, ...).
 * @param {string} [plan] - "pro", "pro_plus", or an older combined id such as "pro_yearly"
 * @param {string} [interval] - "month" / "year" (or monthly / yearly)
 * @returns {string|null} Plan key, or null when there is no plan
 */
function planKey(plan, interval) {
  const raw = String(plan || '').toLowerCase();
  if (!raw || raw === 'free') {
    return null;
  }
  let tier = null;
  if (raw.includes('plus')) {
    tier = 'pro_plus';
  } else if (raw.startsWith('pro')) {
    tier = 'pro';
  }
  if (!tier) {
    return null;
  }
  const yearly = /year/.test(String(interval || '')) || /year/.test(raw);
  return `${tier}_${yearly ? 'yearly' : 'monthly'}`;
}

function toPounds(value) {
  return knownAmount(value) ? Number(value) : 0;
}

function knownAmount(value) {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim()))
  ) {
    return false;
  }
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0;
}

function invoiceAmountValue(invoice) {
  return invoice.paidAmount ?? invoice.amount;
}

function paidInvoiceAmount(invoice) {
  return toPounds(invoiceAmountValue(invoice));
}

function normalizedCurrency(value) {
  return typeof value === 'string' && /^[a-z]{3}$/i.test(value.trim())
    ? value.trim().toLowerCase()
    : null;
}

function distinctPaidInvoices(invoices) {
  const rows = [];
  const byProviderId = new Map();
  for (const invoice of invoices) {
    if (!invoice || invoice.status !== 'paid') {
      continue;
    }
    if (!invoice.stripeInvoiceId) {
      rows.push(invoice);
      continue;
    }
    const previous = byProviderId.get(invoice.stripeInvoiceId);
    const currentTime = Date.parse(invoice.updatedAt || invoice.paidAt || '') || 0;
    const previousTime = Date.parse(previous?.updatedAt || previous?.paidAt || '') || 0;
    if (!previous || currentTime > previousTime) {
      byProviderId.set(invoice.stripeInvoiceId, invoice);
    }
  }
  return [...rows, ...byProviderId.values()];
}

const ownerKey = (id, owner) => (owner ? `billing-owner:${owner}:${id}` : id);
const invoiceKey = id => `stripe-invoice:${id}`;
function addTotal(totals, key, amount) {
  if (key) {
    totals.set(key, (totals.get(key) || 0) + amount);
  }
}

/** Actual provider-paid totals by exact invoice and payment-intent allocations. */
function paidInvoiceTotals(invoices, currencies = new Map()) {
  const totals = new Map();
  const noteCurrency = (key, currency) => {
    if (key) {
      const values = currencies.get(key) || new Set();
      values.add(normalizedCurrency(currency));
      currencies.set(key, values);
    }
  };
  for (const invoice of distinctPaidInvoices(invoices)) {
    const paid = paidInvoiceAmount(invoice);
    const invoiceCurrency = knownAmount(invoiceAmountValue(invoice)) ? invoice.currency : null;
    if (invoice.stripeInvoiceId) {
      const key = ownerKey(invoiceKey(invoice.stripeInvoiceId), invoice.userId);
      totals.set(key, paid);
      noteCurrency(key, invoiceCurrency);
    }
    const allocations = Array.isArray(invoice.invoicePaymentAllocations)
      ? invoice.invoicePaymentAllocations
      : [];
    if (allocations.length) {
      for (const allocation of allocations) {
        if (allocation.paymentIntentId) {
          const key = ownerKey(allocation.paymentIntentId, invoice.userId);
          addTotal(totals, key, toPounds(allocation.amountPaid));
          noteCurrency(key, knownAmount(allocation.amountPaid) ? invoiceCurrency : null);
        }
      }
    } else {
      if (invoice.stripePaymentIntentId) {
        const key = ownerKey(invoice.stripePaymentIntentId, invoice.userId);
        addTotal(totals, key, paid);
        noteCurrency(key, invoiceCurrency);
      }
    }
  }
  return totals;
}

function invoiceCoverage(payment, totals) {
  const metadata = payment.metadata || {};
  const ids = Array.isArray(metadata.providerInvoiceIds) ? metadata.providerInvoiceIds : [];
  const direct = payment.stripePaymentId;
  const lookup = id => {
    const scoped = ownerKey(id, payment.userId);
    return totals.has(scoped) ? scoped : totals.has(id) ? id : null;
  };
  const directKey = direct ? lookup(direct) : null;
  if (directKey) {
    return { covered: true, amount: totals.get(directKey), keys: [directKey] };
  }
  const keys = [...new Set([metadata.providerInvoiceId, ...ids].filter(Boolean))]
    .map(id => lookup(invoiceKey(id)))
    .filter(Boolean);
  const known = keys.filter(key => totals.has(key));
  return {
    covered: known.length > 0,
    amount: known.reduce((sum, key) => sum + totals.get(key), 0),
    keys: known,
  };
}

/** Own actual amount first, then the exact paid invoice; known no-payment trial is £0, unknown is null. */
function paymentAmount(payment, invoiceTotals) {
  if (payment.amount !== null && payment.amount !== undefined && !knownAmount(payment.amount)) {
    return null;
  }
  const own = toPounds(payment.amount);
  if (own) {
    return own;
  }
  if (payment.metadata?.providerPaymentStatus === 'no_payment_required') {
    return 0;
  }
  const coverage = invoiceCoverage(payment, invoiceTotals);
  return coverage.covered ? coverage.amount : null;
}

/**
 * Pounds given back on a refunded payment. A refund with no recorded amount is the whole
 * payment; when even that is unknown it cannot be counted.
 * @param {Object} payment - Payment record
 * @param {number|null} amount - From paymentAmount()
 * @returns {number} Pounds refunded
 */
function refundedPounds(payment, amount) {
  const recorded = toPounds(payment.metadata && payment.metadata.refundAmount);
  if (recorded) {
    return amount ? Math.min(recorded, amount) : recorded;
  }
  if (payment.status === 'partially_refunded') {
    return 0;
  } // Unknown partial amount must not become a full refund.
  return amount || 0;
}

function roundPounds(value) {
  return Math.round(value * 100) / 100;
}

function monthKey(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function validDate(value) {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)
  ) {
    return null;
  }
  const day = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    return null;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * Money that came in (positive) or went back out (negative), with the date it happened.
 * Paid invoices are the money in. Payments with an amount of their own that no invoice covers
 * count too, and every refund is money out.
 * @param {Array<Object>} payments - Payment records
 * @param {Array<Object>} invoices - Invoice records
 * @param {Map<string, number>} invoiceTotals - From paidInvoiceTotals()
 * @returns {Array<{pounds: number, date: Date|null}>} Money movements
 */
function moneyMovements(payments, invoices, invoiceTotals) {
  const movements = [];
  for (const invoice of distinctPaidInvoices(invoices)) {
    const paid = paidInvoiceAmount(invoice);
    if (paid) {
      movements.push({ pounds: paid, date: validDate(invoice.paidAt) });
    }
  }
  for (const payment of payments) {
    const group = statusGroup(payment.status);
    const own = toPounds(payment.amount);
    const coverage = invoiceCoverage(payment, invoiceTotals);
    const metadata = payment.metadata || {};
    // A reconciled subscription Checkout is a session, not a second cash receipt. If its invoice
    // has not reached the ledger yet, wait for the authoritative paid invoice rather than inventing
    // duplicate revenue. An actual charge can have multiple allocations; count only the uncovered
    // amount until the remaining invoice records arrive.
    const checkout = Boolean(
      metadata.sessionId &&
      (coverage.covered ||
        (payment.type === 'subscription' &&
          metadata.providerPaymentStatus &&
          metadata.subscriptionId))
    );
    const income = checkout ? 0 : coverage.covered ? Math.max(0, own - coverage.amount) : own;
    if (income && (group === GROUPS.PAID || group === GROUPS.REFUNDED)) {
      movements.push({ pounds: income, date: validDate(payment.createdAt) });
    }
    if (group === GROUPS.REFUNDED) {
      const refunded = refundedPounds(payment, paymentAmount(payment, invoiceTotals));
      if (refunded) {
        const totalMinor = Math.round(refunded * 100);
        let datedMinor = 0;
        for (const interval of datedRefundMovements(metadata, totalMinor)) {
          const minor = interval.toMinor - interval.fromMinor;
          datedMinor += minor;
          movements.push({ pounds: -minor / 100, date: validDate(interval.date) });
        }
        if (datedMinor < totalMinor) {
          movements.push({ pounds: -(totalMinor - datedMinor) / 100, date: null });
        }
      }
    }
  }
  return movements;
}

function isConfirmedGBP(value) {
  return normalizedCurrency(value) === 'gbp';
}

// The local amounts are stored in major units. Do not add amounts across
// currencies or assume absent/legacy currency fields are sterling. Include
// covered payments with a real amount: a contradictory currency may affect
// invoice allocation, even when its own amount would not be added again.
function hasConfirmedGBPLedger(payments, invoices, invoiceTotals) {
  const paidInvoices = distinctPaidInvoices(invoices);
  if (
    paidInvoices.some(
      invoice => paidInvoiceAmount(invoice) > 0 && !isConfirmedGBP(invoice.currency)
    )
  ) {
    return false;
  }
  return payments.every(payment => {
    const group = statusGroup(payment.status);
    if (group !== GROUPS.PAID && group !== GROUPS.REFUNDED) {
      return true;
    }
    const own = toPounds(payment.amount);
    const refunded =
      group === GROUPS.REFUNDED
        ? refundedPounds(payment, paymentAmount(payment, invoiceTotals))
        : 0;
    const suppliedCurrency =
      payment.currency !== undefined && payment.currency !== null && payment.currency !== '';
    const covered = invoiceCoverage(payment, invoiceTotals).covered;
    if (covered && suppliedCurrency && !isConfirmedGBP(payment.currency)) {
      return false;
    }
    return (!own && !refunded) || isConfirmedGBP(payment.currency);
  });
}

// Only an amount that is actually present can be treated as a recorded receipt.
function hasKnownLedgerAmounts(payments, invoices, totals) {
  if (
    distinctPaidInvoices(invoices).some(
      invoice =>
        !knownAmount(invoiceAmountValue(invoice)) ||
        (Array.isArray(invoice.invoicePaymentAllocations) &&
          invoice.invoicePaymentAllocations.some(row => !knownAmount(row?.amountPaid)))
    )
  ) {
    return false;
  }
  return payments.every(payment => {
    const group = statusGroup(payment.status);
    if (group !== GROUPS.PAID && group !== GROUPS.REFUNDED) {
      return true;
    }
    const hasAmount = knownAmount(payment.amount);
    const covered = invoiceCoverage(payment, totals).covered;
    const noPayment = payment.metadata?.providerPaymentStatus === 'no_payment_required';
    if (
      !hasAmount &&
      ((!covered && !noPayment) || (payment.amount !== null && payment.amount !== undefined))
    ) {
      return false;
    }
    const refund = payment.metadata?.refundAmount;
    if (payment.status === 'partially_refunded' && (refund === null || refund === undefined)) {
      return false;
    }
    return (
      group !== GROUPS.REFUNDED || refund === null || refund === undefined || knownAmount(refund)
    );
  });
}

// Resolve invoice-derived rows using exactly the same invoice identities as
// the amount lookup. Unrelated mixed-currency records cannot hide this row.
function recordAmountCurrency(payment, amount, totals, currencies) {
  const own = normalizedCurrency(payment.currency);
  if (amount === null) {
    return null;
  }
  if (
    toPounds(payment.amount) ||
    payment.metadata?.providerPaymentStatus === 'no_payment_required'
  ) {
    return own;
  }
  const evidence = invoiceCoverage(payment, totals);
  const codes = new Set(evidence.keys.flatMap(key => [...(currencies.get(key) || [null])]));
  if (codes.size !== 1) {
    return null;
  }
  const [currency] = codes;
  const supplied =
    payment.currency !== undefined && payment.currency !== null && payment.currency !== '';
  return !supplied || own === currency ? currency : null;
}

// Initialise only the summary for this view; no values are inferred from unavailable evidence.
function createPaymentSummary(items, thisMonth, confirmedGBP, knownAmounts) {
  return {
    revenueBasis: {
      source: 'local_ledger',
      calendarMonthUtc: thisMonth,
      currency: confirmedGBP ? 'gbp' : null,
      status: confirmedGBP
        ? 'confirmed'
        : knownAmounts
          ? 'currency_unconfirmed'
          : 'amount_unconfirmed',
    },
    totalRevenue: confirmedGBP ? 0 : null,
    monthRevenue: confirmedGBP ? 0 : null,
    refundedTotal: confirmedGBP ? 0 : null,
    undatedRefundTotal: confirmedGBP ? 0 : null,
    undatedIncomeTotal: confirmedGBP ? 0 : null,
    totalTransactions: items.length,
    paidCount: items.filter(item => item.statusGroup === GROUPS.PAID).length,
    pendingCount: items.filter(item => item.statusGroup === GROUPS.PENDING).length,
    revenueByMonth: {},
    activeSubscriptions: 0,
    planDistribution: {},
  };
}

// Accumulate the existing cash movements into this view's own local summary.
function accumulateRecordedMovements(summary, movements, now, thisMonth) {
  for (const movement of movements) {
    const { pounds } = movement;
    const date = movement.date && movement.date <= now ? movement.date : null;
    summary.totalRevenue += pounds;
    if (pounds < 0) {
      summary.refundedTotal -= pounds;
      if (!date) {
        summary.undatedRefundTotal -= pounds;
      }
    } else if (!date) {
      summary.undatedIncomeTotal += pounds;
    }
    if (date) {
      const key = monthKey(date);
      summary.revenueByMonth[key] = (summary.revenueByMonth[key] || 0) + pounds;
      if (key === thisMonth) {
        summary.monthRevenue += pounds;
      }
    }
  }
}

/**
 * Turns payment, user, invoice and subscription records into what the Payments page shows.
 * @param {Object} records
 * @param {Array<Object>} records.payments - payments collection
 * @param {Array<Object>} records.users - users collection
 * @param {Array<Object>} records.invoices - invoices collection
 * @param {Array<Object>} records.subscriptions - subscriptions collection
 * @param {Date} [records.now] - Current time
 * @returns {{items: Object[], summary: Object}} Rows (newest first) and headline numbers
 */
function buildPaymentsView({ payments, users, invoices, subscriptions, now = new Date() }) {
  const usersById = new Map(users.map(user => [user.id, user]));
  const invoiceCurrencies = new Map();
  const invoiceTotals = paidInvoiceTotals(invoices, invoiceCurrencies);
  const knownAmounts = hasKnownLedgerAmounts(payments, invoices, invoiceTotals);
  const confirmedGBP = knownAmounts && hasConfirmedGBPLedger(payments, invoices, invoiceTotals);

  const items = payments.map(payment => {
    const user = usersById.get(payment.userId) || null;
    const metadata = payment.metadata || {};
    const group = statusGroup(payment.status);
    const amount = paymentAmount(payment, invoiceTotals);
    const currency = normalizedCurrency(payment.currency);
    const amountCurrency = recordAmountCurrency(payment, amount, invoiceTotals, invoiceCurrencies);
    const key = planKey(payment.planId || metadata.planId, metadata.billingInterval);
    return {
      id: payment.id,
      stripePaymentId: payment.stripePaymentId || null,
      userId: payment.userId || null,
      customerName: (user && (user.name || user.displayName)) || null,
      customerEmail: (user && user.email) || null,
      planId: key,
      planName: key ? PLAN_NAMES[key] : metadata.planName || null,
      amount,
      refundedAmount: group === GROUPS.REFUNDED ? refundedPounds(payment, amount) : 0,
      refundOperationStatus: Array.isArray(payment.adminRefundOperations)
        ? payment.adminRefundOperations.at(-1)?.status || null
        : null,
      currency,
      amountCurrency,
      status: payment.status || 'unknown',
      statusGroup: group,
      createdAt: payment.createdAt || null,
    };
  });

  items.sort((first, second) => new Date(second.createdAt || 0) - new Date(first.createdAt || 0));

  const thisMonth = monthKey(now);
  const summary = createPaymentSummary(items, thisMonth, confirmedGBP, knownAmounts);

  const movements = confirmedGBP ? moneyMovements(payments, invoices, invoiceTotals) : [];
  accumulateRecordedMovements(summary, movements, now, thisMonth);

  // Active subscriptions come from the subscriptions themselves (the same definition the
  // Analytics page uses), not from counting payments.
  for (const subscription of subscriptions) {
    if (ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) {
      summary.activeSubscriptions += 1;
      const key = planKey(subscription.plan, subscription.billingInterval) || 'other';
      summary.planDistribution[key] = (summary.planDistribution[key] || 0) + 1;
    }
  }

  // Money is shown to the penny; this keeps float addition from leaving 0.30000000000000004
  if (confirmedGBP) {
    summary.totalRevenue = roundPounds(summary.totalRevenue);
    summary.monthRevenue = roundPounds(summary.monthRevenue);
    summary.refundedTotal = roundPounds(summary.refundedTotal);
    summary.undatedRefundTotal = roundPounds(summary.undatedRefundTotal);
    summary.undatedIncomeTotal = roundPounds(summary.undatedIncomeTotal);
  }
  for (const key of Object.keys(summary.revenueByMonth)) {
    summary.revenueByMonth[key] = roundPounds(summary.revenueByMonth[key]);
  }

  return { items, summary };
}

module.exports = {
  GROUPS,
  PLAN_NAMES,
  buildPaymentsView,
  paymentAmount,
  refundedPounds,
  planKey,
  statusGroup,
};
