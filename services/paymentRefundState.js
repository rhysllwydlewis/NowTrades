'use strict';

// Shared charge-level accounting used by webhook reconciliation and the
// admin receipt path. Only pass provider-confirmed cumulative amounts here.
function confirmedRefundFields(current, existing, invoiceIds, now) {
  const refundAmount =
    Number.isFinite(current.amount_refunded) && current.amount_refunded >= 0
      ? current.amount_refunded / 100
      : null;
  if (refundAmount === null) {
    throw new Error('Provider refund amount is unavailable.');
  }
  const original =
    Number.isFinite(current.amount) && current.amount >= 0 ? current.amount / 100 : null;
  const complete = current.refunded === true || (original > 0 && refundAmount >= original);
  const status = complete
    ? 'refunded'
    : refundAmount > 0
      ? 'partially_refunded'
      : existing?.status || 'succeeded';
  const prior = existing?.metadata || {};
  return {
    status,
    metadata: {
      ...prior,
      refundAmount,
      providerChargeId: current.id,
      providerInvoiceIds: [
        ...new Set([
          ...(Array.isArray(prior.providerInvoiceIds) ? prior.providerInvoiceIds : []),
          ...invoiceIds,
        ]),
      ],
      refundedAt: prior.refundAmount === refundAmount ? prior.refundedAt || now : now,
    },
    updatedAt: now,
  };
}

module.exports = { confirmedRefundFields };
