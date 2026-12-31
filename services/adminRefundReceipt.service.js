'use strict';

const crypto = require('node:crypto');
const { confirmedRefundFields, refundDate } = require('./paymentRefundState');
const { AUDIT_ACTIONS } = require('../middleware/audit-actions');

const strict = { throwOnError: true };
const terminal = new Set(['succeeded', 'failed', 'canceled']);
const statuses = new Set([...terminal, 'pending', 'requires_action']);
const REASONS = new Set(['requested_by_customer', 'duplicate', 'fraudulent']);
const RETRY_WINDOW_MS = 12 * 60 * 60 * 1000;

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}
function reference(value) {
  return typeof value === 'string' ? value : value?.id;
}
// A successful provider observation is durable before final accounting.
function earliestSucceededObservation(operation, status, checkedAt) {
  const candidates = [
    operation.providerSucceededObservedAt,
    operation.providerStatus === 'succeeded' ? operation.checkedAt : null,
    status === 'succeeded' ? checkedAt : null,
  ]
    .filter(value => typeof value === 'string' && Number.isFinite(Date.parse(value)))
    .map(value => new Date(value).toISOString())
    .sort();
  return candidates[0] || null;
}

function requestedMinor(amount) {
  if (amount === undefined || amount === null) {
    return null;
  }
  if (
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    Math.round(amount * 100) < 1 ||
    !Number.isSafeInteger(Math.round(amount * 100)) ||
    Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7
  ) {
    throw fail(400, 'Refund amount must be positive pounds with at most two decimal places.');
  }
  return Math.round(amount * 100);
}

async function runAdminRefund({
  db,
  provider,
  paymentId,
  actorId,
  actorEmail,
  requestId,
  amount,
  reason = 'requested_by_customer',
  now = Date.now,
}) {
  if (
    typeof requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
  ) {
    throw fail(400, 'A stable refund request ID is required.');
  }
  if (!REASONS.has(reason)) {
    throw fail(400, 'Invalid refund reason.');
  }
  const minor = requestedMinor(amount);
  const key = crypto
    .createHash('sha256')
    .update(JSON.stringify([paymentId, requestId.toLowerCase()]))
    .digest('hex');
  const transaction = (fn, settlement = false) =>
    db.withTransaction(fn, {
      requireRollback: true,
      lockCollections: settlement ? ['audit_logs', 'payments'] : ['payments'],
    });
  const read = () => db.findOne('payments', { id: paymentId }, strict);
  const allOperations = payment => payment.adminRefundOperations || [];
  const timestamp = () => new Date(now()).toISOString();

  async function save(payment, operations, fields = {}) {
    const saved = await db.updateOne(
      'payments',
      {
        id: payment.id,
        stripePaymentId: payment.stripePaymentId,
        stripeCustomerId: payment.stripeCustomerId,
      },
      { $set: { ...fields, adminRefundOperations: operations, updatedAt: timestamp() } },
      strict
    );
    if (saved !== true) {
      throw fail(
        503,
        'Refund receipt is not confirmed. Reconcile the same request ID before another refund.'
      );
    }
  }

  // Short durable reservation before any provider call; no network inside a DB lock.
  const claimed = await transaction(async () => {
    const payment = await read();
    if (!payment) {
      throw fail(404, 'Payment not found.');
    }
    if (
      !payment.stripePaymentId ||
      !payment.stripeCustomerId ||
      String(payment.currency || 'gbp').toLowerCase() !== 'gbp'
    ) {
      throw fail(400, 'Payment has no verified GBP provider identity.');
    }
    const operations = allOperations(payment);
    let operation = operations.find(item => item.key === key);
    if (operation) {
      if (
        operation.actorId !== actorId ||
        operation.amountMinor !== minor ||
        operation.reason !== reason
      ) {
        throw fail(409, 'Refund request ID belongs to a different request.');
      }
      return { payment, operation };
    }
    if (operations.some(item => !terminal.has(item.status))) {
      throw fail(409, 'An existing refund requires reconciliation before another can be started.');
    }
    if (
      !['succeeded', 'paid', 'completed', 'success', 'partially_refunded'].includes(payment.status)
    ) {
      throw fail(400, 'Payment is not available for a new refund.');
    }
    if (operations.length >= 100) {
      throw fail(409, 'Refund history requires manual reconciliation.');
    }
    const baseline = payment.metadata?.refundAmount;
    const baselineMinor =
      baseline === undefined && payment.status !== 'partially_refunded'
        ? 0
        : typeof baseline === 'number' && Number.isFinite(baseline)
          ? Math.round(baseline * 100)
          : null;
    operation = {
      key,
      requestId,
      actorId,
      actorEmail: actorEmail || null,
      amountMinor: minor,
      baselineMinor,
      reason,
      status: 'requested',
      createdAt: timestamp(),
    };
    await save(payment, [...operations, operation]);
    return { payment, operation };
  });
  const { payment, operation } = claimed;
  if (terminal.has(operation.status)) {
    return operation;
  }

  // Reuse exactly the same provider idempotency key. Never issue another create
  // once the provider's deduplication window can no longer be trusted.
  if (
    !operation.providerRefundId &&
    (!Number.isFinite(Date.parse(operation.createdAt)) ||
      now() < Date.parse(operation.createdAt) ||
      now() - Date.parse(operation.createdAt) >= RETRY_WINDOW_MS)
  ) {
    throw fail(
      409,
      'Refund request needs manual provider reconciliation; do not create a replacement.'
    );
  }
  let refund;
  try {
    const intent = await provider.paymentIntents.retrieve(payment.stripePaymentId);
    if (
      intent.id !== payment.stripePaymentId ||
      reference(intent.customer) !== payment.stripeCustomerId ||
      intent.currency !== 'gbp' ||
      intent.status !== 'succeeded'
    ) {
      throw fail(409, 'Provider payment identity or status did not match.');
    }
    refund = operation.providerRefundId
      ? await provider.refunds.retrieve(operation.providerRefundId)
      : await provider.refunds.create(
          {
            payment_intent: payment.stripePaymentId,
            ...(minor !== null ? { amount: minor } : {}),
            reason,
            metadata: { nowtradesRefundOperation: key },
          },
          { idempotencyKey: `nowtrades-admin-refund-${key}` }
        );
    if (
      !refund?.id ||
      (operation.providerRefundId && refund.id !== operation.providerRefundId) ||
      reference(refund.payment_intent) !== payment.stripePaymentId ||
      refund.metadata?.nowtradesRefundOperation !== key ||
      refund.currency !== 'gbp' ||
      !Number.isSafeInteger(refund.amount) ||
      refund.amount <= 0 ||
      (minor !== null && refund.amount !== minor) ||
      !statuses.has(refund.status)
    ) {
      throw fail(409, 'Refund provider response requires reconciliation.');
    }
  } catch {
    throw fail(503, 'Refund outcome needs reconciliation. Retry only the same request ID.');
  }

  // Persist the provider reference/status first, so later retries use retrieval;
  // succeeded-but-not-accounted remains unresolved if the second write fails.
  const receipt = await transaction(async () => {
    const latest = await read();
    if (
      !latest ||
      latest.stripePaymentId !== payment.stripePaymentId ||
      latest.stripeCustomerId !== payment.stripeCustomerId
    ) {
      throw fail(503, 'Refund payment identity changed. Reconcile before retrying.');
    }
    const operations = allOperations(latest);
    const current = operations.find(item => item.key === key);
    if (!current) {
      throw fail(503, 'Refund request journal is unavailable.');
    }
    if (terminal.has(current.status)) {
      return current;
    }
    if (current.providerRefundId && current.providerRefundId !== refund.id) {
      throw fail(503, 'Refund reference conflict. Reconcile before retrying.');
    }
    const checkedAt = timestamp();
    const next = {
      ...current,
      providerRefundId: refund.id,
      providerStatus: refund.status,
      confirmedAmountMinor: refund.amount,
      currency: refund.currency,
      checkedAt,
      providerSucceededObservedAt: earliestSucceededObservation(current, refund.status, checkedAt),
      status: refund.status === 'succeeded' ? 'reconciling' : refund.status,
    };
    await save(
      latest,
      operations.map(item => (item.key === key ? next : item))
    );
    return next;
  });
  if (receipt.status !== 'reconciling') {
    return receipt;
  }

  // Count only succeeded refund objects; pending/failed refunds do not remove
  // money from the confirmed ledger. The provider supplies captured amount.
  let charge;
  let confirmedMinor = 0;
  let confirmedDate = null;
  try {
    charge = await provider.charges.retrieve(reference(refund.charge));
    if (
      !charge?.id ||
      charge.id !== reference(refund.charge) ||
      reference(charge.payment_intent) !== payment.stripePaymentId ||
      reference(charge.customer) !== payment.stripeCustomerId ||
      charge.currency !== 'gbp' ||
      !Number.isSafeInteger(charge.amount_captured) ||
      charge.amount_captured <= 0
    ) {
      throw new Error('Charge identity or captured amount not confirmed.');
    }
    let cursor;
    let present = false;
    const seen = new Set();
    for (let page = 0; page < 100; page += 1) {
      const list = await provider.refunds.list({
        charge: charge.id,
        limit: 100,
        ...(cursor ? { starting_after: cursor } : {}),
      });
      if (!Array.isArray(list.data) || typeof list.has_more !== 'boolean') {
        throw new Error('Refund list unavailable.');
      }
      for (const item of list.data) {
        if (
          !item.id ||
          seen.has(item.id) ||
          reference(item.charge) !== charge.id ||
          reference(item.payment_intent) !== payment.stripePaymentId ||
          item.currency !== 'gbp' ||
          !statuses.has(item.status) ||
          !Number.isSafeInteger(item.amount) ||
          item.amount <= 0
        ) {
          throw new Error('Refund record not confirmed.');
        }
        seen.add(item.id);
        if (item.status === 'succeeded') {
          confirmedMinor += item.amount;
          if (item.id === refund.id && item.amount === refund.amount) {
            present = true;
            confirmedDate = refundDate(item.created);
          }
        }
      }
      if (!list.has_more) {
        break;
      }
      cursor = list.data.at(-1)?.id;
      if (!cursor || page === 99) {
        throw new Error('Refund list incomplete.');
      }
    }
    if (!present || confirmedMinor > charge.amount_captured) {
      throw new Error('Confirmed refund total unavailable.');
    }
  } catch {
    throw fail(503, 'Refund provider receipt saved; payment reconciliation is still needed.');
  }

  return transaction(async () => {
    const latest = await read();
    if (
      !latest ||
      latest.stripePaymentId !== payment.stripePaymentId ||
      latest.stripeCustomerId !== payment.stripeCustomerId
    ) {
      throw fail(503, 'Refund payment identity changed. Reconcile before retrying.');
    }
    const operations = allOperations(latest);
    const current = operations.find(item => item.key === key);
    if (!current || current.providerRefundId !== refund.id) {
      throw fail(503, 'Refund request journal is unavailable.');
    }
    if (terminal.has(current.status)) {
      return current;
    }
    const next = { ...current, status: 'succeeded', settledAt: timestamp() };
    // A different stored total may be a later webhook observation, or a
    // legacy incorrect full/partial refund. We cannot safely tell which from
    // cumulative numbers alone. Do not regress it or declare a settled
    // receipt while the provider and local ledger disagree.
    const recordedAmount = latest.metadata?.refundAmount;
    const priorMinor =
      recordedAmount === null || recordedAmount === undefined
        ? 0
        : Math.round(Number(recordedAmount) * 100);
    if (
      !Number.isSafeInteger(priorMinor) ||
      priorMinor < 0 ||
      priorMinor > confirmedMinor ||
      (latest.metadata?.providerChargeId && latest.metadata.providerChargeId !== charge.id) ||
      (latest.status === 'refunded' && confirmedMinor < charge.amount_captured)
    ) {
      throw fail(
        503,
        'Stored and provider refund totals conflict. Reconcile the original request before settlement.'
      );
    }
    const fields = confirmedRefundFields(
      {
        id: charge.id,
        amount: charge.amount_captured,
        amount_refunded: confirmedMinor,
        refunded: confirmedMinor === charge.amount_captured,
      },
      latest,
      [],
      timestamp(),
      // The identified refund has a provider date and the initial baseline
      // plus this amount exactly equals the confirmed cumulative total.
      Number.isSafeInteger(current.baselineMinor) &&
        current.baselineMinor >= 0 &&
        current.baselineMinor + refund.amount === confirmedMinor &&
        // A provider creation date is not proof of when a pending refund settled.
        // Attribute it only when both observations fall in the same UTC month.
        confirmedDate &&
        confirmedDate.slice(0, 7) === current.providerSucceededObservedAt?.slice(0, 7)
        ? { fromMinor: current.baselineMinor, toMinor: confirmedMinor, date: confirmedDate }
        : null
    );
    await save(
      latest,
      operations.map(item => (item.key === key ? next : item)),
      fields
    );
    // Settlement and its attributable audit receipt commit together. A failed audit
    // write leaves the provider reference reconcilable, rather than losing the history
    // while the admin screen falsely confirms settlement.
    const audit = await db.insertOne(
      'audit_logs',
      {
        id: `audit_refund_${key}`,
        adminId: current.actorId,
        adminEmail: current.actorEmail || actorEmail || null,
        action: AUDIT_ACTIONS.PAYMENT_REFUNDED,
        targetType: 'payment',
        targetId: latest.id,
        details: {
          status: next.status,
          amount: next.confirmedAmountMinor / 100,
          currency: next.currency,
          reason: next.reason,
          refundId: next.providerRefundId,
          requestId: next.requestId,
        },
        timestamp: next.settledAt,
        createdAt: next.settledAt,
      },
      strict
    );
    if (!audit) {
      throw fail(503, 'Refund audit receipt was not confirmed. Reconcile the original request.');
    }
    return next;
  }, true);
}

module.exports = { runAdminRefund };
