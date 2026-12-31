'use strict';

const isMinor = value => Number.isSafeInteger(value) && value >= 0;

/** A provider timestamp is evidence; a local update timestamp is not a refund date. */
function refundDate(seconds) {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    return null;
  }
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function validMovement(row, totalMinor) {
  return (
    row &&
    isMinor(row.fromMinor) &&
    isMinor(row.toMinor) &&
    row.fromMinor < row.toMinor &&
    row.toMinor <= totalMinor &&
    typeof row.date === 'string' &&
    Number.isFinite(Date.parse(row.date))
  );
}

/**
 * Refunds are cumulative at charge level. Only a verified dated interval of that cumulative
 * amount can be assigned to a month. Preserve established intervals and ignore duplicate or
 * overlapping observations; a cumulative snapshot alone cannot establish historical dates.
 */
function datedRefundMovements(metadata, totalMinor, evidence) {
  const intervals = [];
  const append = row => {
    if (
      validMovement(row, totalMinor) &&
      !intervals.some(item => row.fromMinor < item.toMinor && row.toMinor > item.fromMinor)
    ) {
      intervals.push({ fromMinor: row.fromMinor, toMinor: row.toMinor, date: row.date });
    }
  };
  for (const row of Array.isArray(metadata?.refundHistory) ? metadata.refundHistory : []) {
    append(row);
  }
  append(evidence);
  return intervals.sort((a, b) => a.fromMinor - b.fromMinor);
}

function confirmedRefundFields(current, existing, invoiceIds, now, evidence) {
  const totalMinor = current.amount_refunded;
  if (!isMinor(totalMinor)) {
    throw new Error('Provider refund amount is unavailable.');
  }
  const original = isMinor(current.amount) ? current.amount : null;
  const prior = existing?.metadata || {};
  const priorMinor =
    prior.refundAmount === undefined ? 0 : Math.round(Number(prior.refundAmount) * 100);
  if (
    !isMinor(priorMinor) ||
    priorMinor > totalMinor ||
    (original !== null && totalMinor > original)
  ) {
    throw new Error('Confirmed refund total conflicts with the stored payment.');
  }
  const complete = current.refunded === true || (original > 0 && totalMinor >= original);
  const status = complete
    ? 'refunded'
    : totalMinor > 0
      ? 'partially_refunded'
      : existing?.status || 'succeeded';
  return {
    status,
    metadata: {
      ...prior,
      refundAmount: totalMinor / 100,
      providerChargeId: current.id,
      providerInvoiceIds: [
        ...new Set([
          ...(Array.isArray(prior.providerInvoiceIds) ? prior.providerInvoiceIds : []),
          ...invoiceIds,
        ]),
      ],
      // Older refundedAt is a cumulative observation, never a dated ledger entry.
      refundHistory: datedRefundMovements(prior, totalMinor, evidence),
    },
    updatedAt: now,
  };
}

module.exports = { confirmedRefundFields, datedRefundMovements, refundDate };
