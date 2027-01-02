'use strict';

// Read-only Stripe reporting; all monetary arithmetic is in original minor units.
// https://docs.stripe.com/currencies
// https://docs.stripe.com/api/pagination
const MAX_PAGES = 10;
const PAGE_SIZE = 100;
const ZERO_DECIMAL = new Set(
  'bif clp djf gnf jpy kmf krw mga pyg rwf vnd vuv xaf xof xpf'.split(' ')
);
const TWO_DECIMAL = new Set(['isk', 'ugx', 'huf', 'twd']);
const SUBSCRIPTION_STATUSES = [
  'active',
  'trialing',
  'past_due',
  'canceled',
  'incomplete',
  'incomplete_expired',
  'paused',
  'unpaid',
];
const error = reason => new Error(`Stripe reporting evidence unavailable: ${reason}`);

function confirmedCurrency(value) {
  if (typeof value !== 'string' || !/^[a-z]{3}$/i.test(value)) {
    throw error('invalid currency');
  }
  return value.toLowerCase();
}
function minorUnitExponent(value) {
  const currency = confirmedCurrency(value);
  if (TWO_DECIMAL.has(currency)) {
    return 2;
  }
  if (ZERO_DECIMAL.has(currency)) {
    return 0;
  }
  const isoDigits = new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: currency.toUpperCase(),
  }).resolvedOptions().maximumFractionDigits;
  return isoDigits === 3 ? 3 : 2;
}
function minor(value, signed = false) {
  if (!Number.isSafeInteger(value) || (!signed && value < 0)) {
    throw error('invalid amount');
  }
  return value;
}
function add(left, right) {
  return minor(left + right, true);
}
async function readStripePages(list, filters) {
  const rows = [];
  const ids = new Set();
  let cursor = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const response = await list({
      ...filters,
      limit: PAGE_SIZE,
      ...(cursor ? { starting_after: cursor } : {}),
    });
    if (
      !Array.isArray(response?.data) ||
      typeof response.has_more !== 'boolean' ||
      response.data.length > PAGE_SIZE
    ) {
      throw error('unconfirmed page');
    }
    for (const row of response.data) {
      if (typeof row?.id !== 'string' || !row.id || ids.has(row.id)) {
        throw error('missing or repeated row');
      }
      ids.add(row.id);
      rows.push(row);
    }
    if (!response.has_more) {
      return { rows, complete: true, pages: page };
    }
    if (!response.data.length) {
      throw error('cursor cannot advance');
    }
    cursor = response.data.at(-1).id;
  }
  return { rows, complete: false, pages: MAX_PAGES };
}
function coverageOf(results) {
  const lists = Object.fromEntries(
    Object.entries(results).map(([name, result]) => [
      name,
      { complete: result.complete, pages: result.pages, rows: result.rows.length },
    ])
  );
  return {
    complete: Object.values(lists).every(list => list.complete),
    maxPagesPerList: MAX_PAGES,
    lists,
  };
}
function confirmCreationWindow(rows, from, to, label) {
  if (
    rows.some(row => !Number.isSafeInteger(row.created) || row.created < from || row.created > to)
  ) {
    throw error(`${label} outside window or missing creation time`);
  }
}
function sortedRows(grouped) {
  return [...grouped.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}
function chargeTotals(rows, from, to) {
  const grouped = new Map();
  let successfulCharges = 0;
  for (const charge of rows) {
    const currency = confirmedCurrency(charge.currency);
    if (!Number.isSafeInteger(charge.created) || charge.created < from || charge.created > to) {
      throw error('charge outside window');
    }
    if (
      !['succeeded', 'pending', 'failed'].includes(charge.status) ||
      typeof charge.paid !== 'boolean'
    ) {
      throw error('unconfirmed charge state');
    }
    if (charge.status !== 'succeeded') {
      continue;
    }
    if (!charge.paid) {
      throw error('contradictory successful charge');
    }
    const gross = minor(charge.amount_captured);
    const refund = minor(charge.amount_refunded);
    if (refund > gross) {
      throw error('refund exceeds capture');
    }
    const total = grouped.get(currency) || {
      currency,
      minorUnitExponent: minorUnitExponent(currency),
      grossMinor: 0,
      refundedMinor: 0,
      netMinor: 0,
    };
    total.grossMinor = add(total.grossMinor, gross);
    total.refundedMinor = add(total.refundedMinor, refund);
    total.netMinor = total.grossMinor - total.refundedMinor;
    grouped.set(currency, total);
    successfulCharges++;
  }
  return { totals: sortedRows(grouped), successfulCharges };
}
function balanceTotals(balance) {
  const grouped = new Map();
  for (const [name, field] of [
    ['available', 'availableMinor'],
    ['pending', 'pendingMinor'],
  ]) {
    if (!Array.isArray(balance?.[name])) {
      throw error('unconfirmed balance');
    }
    const seen = new Set();
    for (const item of balance[name]) {
      const currency = confirmedCurrency(item.currency);
      if (seen.has(currency)) {
        throw error('duplicate balance currency');
      }
      seen.add(currency);
      const total = grouped.get(currency) || {
        currency,
        minorUnitExponent: minorUnitExponent(currency),
        availableMinor: 0,
        pendingMinor: 0,
      };
      total[field] = minor(item.amount, true);
      grouped.set(currency, total);
    }
  }
  return sortedRows(grouped);
}
function countStatuses(rows) {
  const counts = Object.fromEntries(SUBSCRIPTION_STATUSES.map(status => [status, 0]));
  counts.other = 0;
  for (const row of rows) {
    if (typeof row.status !== 'string' || !row.status) {
      throw error('unconfirmed subscription status');
    }
    const status = SUBSCRIPTION_STATUSES.includes(row.status) ? row.status : 'other';
    counts[status]++;
  }
  return counts;
}
function recentCharges(rows) {
  return rows.slice(0, 10).map(row => {
    const currency = confirmedCurrency(row.currency);
    const exponent = minorUnitExponent(currency);
    const amountMinor = minor(row.amount);
    return {
      id: row.id,
      amount: amountMinor / 10 ** exponent,
      amountMinor,
      currency,
      minorUnitExponent: exponent,
      status: row.status,
      created: row.created,
      description: row.description,
      customer: row.customer,
    };
  });
}
function legacyGBPFields(money, balance) {
  const available = [...money, ...balance].every(row => row.currency === 'gbp');
  if (!available) {
    return {
      available: false,
      totalRevenue: null,
      monthRevenue: null,
      netRevenueLast30Days: null,
      availableBalance: null,
      pendingBalance: null,
      currency: null,
    };
  }
  const charge = money[0];
  const settlement = balance[0];
  return {
    available: true,
    totalRevenue: (charge?.grossMinor ?? 0) / 100,
    monthRevenue: (charge?.grossMinor ?? 0) / 100,
    netRevenueLast30Days: (charge?.netMinor ?? 0) / 100,
    availableBalance: (settlement?.availableMinor ?? 0) / 100,
    pendingBalance: (settlement?.pendingMinor ?? 0) / 100,
    currency: 'gbp',
  };
}
async function readAdminStripeReport(stripe, now = Math.floor(Date.now() / 1000)) {
  const from = now - 30 * 86400;
  const window = { from, to: now, basis: 'charge_created_at' };
  const created = { gte: from, lte: now };
  const [charges, subscriptions, customers, balance] = await Promise.all([
    readStripePages(params => stripe.charges.list(params), { created }),
    readStripePages(params => stripe.subscriptions.list(params), {
      status: 'all',
      created: { lte: now },
    }),
    readStripePages(params => stripe.customers.list(params), { created }),
    stripe.balance.retrieve(),
  ]);
  const coverage = coverageOf({ charges, subscriptions, customers });
  if (!coverage.complete) {
    return {
      available: false,
      reportAvailable: false,
      status: 'incomplete',
      coverage,
      window,
      message:
        'Stripe report reached its bounded page limit. Totals are withheld because the lists are incomplete.',
    };
  }
  confirmCreationWindow(customers.rows, from, now, 'customer');
  confirmCreationWindow(subscriptions.rows, 0, now, 'subscription');
  const { totals, successfulCharges } = chargeTotals(charges.rows, from, now);
  const balances = balanceTotals(balance);
  const subscriptionBreakdown = countStatuses(subscriptions.rows);
  return {
    ...legacyGBPFields(totals, balances),
    reportAvailable: true,
    status: 'complete',
    coverage,
    window,
    chargeTotals: totals,
    balanceTotals: balances,
    activeSubscriptions: subscriptionBreakdown.active,
    subscriptionBreakdown,
    totalCharges: charges.rows.length,
    successfulCharges,
    newCustomers: customers.rows.length,
    recentCharges: recentCharges(charges.rows),
  };
}
module.exports = { readAdminStripeReport, readStripePages, minorUnitExponent };
