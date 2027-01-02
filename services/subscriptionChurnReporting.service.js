'use strict';

const DAY_MS = 86400000;
const OPEN_STATUSES = new Set(['active', 'trialing', 'past_due']);
const SOURCE = 'stored_subscription_snapshot';

// The subscription store writes ISO timestamps. Reject calendar rollover and non-timestamps
// rather than silently assigning malformed history to an opening cohort.
function parseTimestamp(value) {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const match =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(
      value
    );
  if (!match) {
    return null;
  }
  const day = Date.parse(`${match[1]}T00:00:00Z`);
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== match[1]) {
    return null;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function hasProviderProvenance(record) {
  // Reconciliation stores the provider's canceled_at (request/intent time),
  // or observation time if absent, and clears the scheduled flag on terminal
  // records. Neither timestamp proves when the contract actually ended.
  return Boolean(
    record.stripeSubscriptionId ||
    record.providerStatus ||
    record.metadata?.providerStatus ||
    record.metadata?.lastProviderReconciliation
  );
}

function classify(record, start, end) {
  const created = parseTimestamp(record?.createdAt);
  if (created === null || created > end) {
    return 'unknown';
  }

  // A currently open contract remains in the observable opening cohort when it
  // predates the boundary. canceledAt on this state records intent, not loss.
  if (OPEN_STATUSES.has(record.status)) {
    if (record.endedAt !== undefined && record.endedAt !== null) {
      return 'unknown';
    }
    return created < start ? 'retained' : 'outside';
  }

  // incomplete_expired describes a contract whose initial activation never completed.
  // Other non-terminal statuses cannot establish a historical opening state.
  if (record.status === 'incomplete_expired') {
    return 'outside';
  }
  if (record.status !== 'canceled') {
    return 'unknown';
  }

  // Prefer explicit actual end evidence when available. A scheduled cancellation
  // flag alone is not such evidence, nor is an ordinary billing-period end.
  const hasEnd = record.endedAt !== undefined && record.endedAt !== null;
  const observedEnd = parseTimestamp(hasEnd ? record.endedAt : record.canceledAt);
  if (observedEnd === null || observedEnd < created || observedEnd > end) {
    return 'unknown';
  }
  if (!hasEnd && (record.cancelAtPeriodEnd === true || hasProviderProvenance(record))) {
    return 'unknown';
  }
  return created < start && observedEnd >= start ? 'lost' : 'outside';
}

function summarizeSubscriptionChurn(records, days, now = Date.now()) {
  const start = now - days * DAY_MS;
  const counts = { retained: 0, lost: 0, outside: 0, unknown: 0 };
  for (const record of records) {
    counts[classify(record, start, now)] += 1;
  }
  const opening = counts.retained + counts.lost;
  return {
    source: SOURCE,
    period: `${days} days`,
    periodStart: new Date(start).toISOString(),
    periodEnd: new Date(now).toISOString(),
    activeAtStart: opening,
    canceled: counts.lost,
    retained: counts.retained,
    unknownRecords: counts.unknown,
    excludedRecords: counts.outside,
    coverage: counts.unknown > 0 ? 'partial' : 'complete',
    churnRate: opening > 0 ? ((counts.lost / opening) * 100).toFixed(2) : null,
  };
}

module.exports = { summarizeSubscriptionChurn };
