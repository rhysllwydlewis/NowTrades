'use strict';

const crypto = require('node:crypto');
const { AUDIT_ACTIONS } = require('../middleware/audit-actions');
const { projectPartnerLedger } = require('./partnerLedgerBalance');

const MAX_ADJUSTMENT_POINTS = 10000;
const STRICT = { throwOnError: true, requireCurrent: true };
const LEDGER = 'partner_credit_transactions';
const AUDIT = 'audit_logs';

function refuse(status, message) {
  return Object.assign(new Error(message), { status, notApplied: true, safeAdjustmentError: true });
}

function unresolved(message) {
  return Object.assign(new Error(message), { status: 503, safeAdjustmentError: true });
}

function validateAdjustment({ amount, notes, requestId }) {
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount === 0) {
    throw refuse(400, 'Amount must be a non-zero whole number of points.');
  }
  if (Math.abs(amount) > MAX_ADJUSTMENT_POINTS) {
    throw refuse(400, 'A single adjustment cannot be more than 10,000 points.');
  }
  if (typeof notes !== 'string' || notes.trim().length < 3 || notes.trim().length > 500) {
    throw refuse(400, 'An audit note of 3 to 500 characters is required.');
  }
  if (
    typeof requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
  ) {
    throw refuse(400, 'A valid adjustment request ID is required.');
  }
  return { amount, notes: notes.trim(), requestId: requestId.toLowerCase() };
}

function currentBalance(rows) {
  try {
    return projectPartnerLedger(rows).balance;
  } catch {
    throw unresolved('Partner ledger contains an unconfirmed balance. Reconciliation is required.');
  }
}

function receipt(txn, replayed) {
  return {
    ok: true,
    requestId: txn.requestId,
    partnerId: txn.partnerId,
    balanceBefore: txn.balanceBefore,
    balanceAfter: txn.balanceAfter,
    replayed,
    transaction: {
      id: txn.id,
      partnerId: txn.partnerId,
      type: txn.type,
      amount: txn.amount,
      createdAt: txn.createdAt,
    },
  };
}

async function runAdminCreditAdjustment({
  db,
  partnerId,
  actorId,
  actorEmail,
  amount,
  notes,
  requestId,
}) {
  if (typeof partnerId !== 'string' || !partnerId || typeof actorId !== 'string' || !actorId) {
    throw refuse(400, 'A valid partner and administrator are required.');
  }
  const validated = validateAdjustment({ amount, notes, requestId });
  const key = crypto.createHash('sha256').update(validated.requestId).digest('hex');
  const transactionId = `ptx_admin_${key}`;
  const auditId = `audit_partner_credit_${key}`;

  return db.withTransaction(
    async () => {
      const existing = await db.findOne(LEDGER, { id: transactionId }, STRICT);
      if (existing) {
        if (
          existing.requestId !== validated.requestId ||
          existing.partnerId !== partnerId ||
          existing.adminUserId !== actorId ||
          existing.type !== 'ADJUSTMENT' ||
          existing.amount !== validated.amount ||
          existing.notes !== validated.notes
        ) {
          throw Object.assign(
            new Error('That adjustment request ID belongs to different details.'),
            { status: 409, safeAdjustmentError: true }
          );
        }
        const audit = await db.findOne(AUDIT, { id: auditId }, STRICT);
        if (
          !Number.isSafeInteger(existing.balanceBefore) ||
          !Number.isSafeInteger(existing.balanceAfter) ||
          existing.balanceBefore + existing.amount !== existing.balanceAfter ||
          audit?.action !== AUDIT_ACTIONS.PARTNER_CREDITS_ADJUSTED ||
          audit.adminId !== actorId ||
          audit.targetType !== 'partner' ||
          audit.targetId !== partnerId ||
          audit.details?.transactionId !== transactionId ||
          audit.details?.amount !== existing.amount ||
          audit.details?.balanceBefore !== existing.balanceBefore ||
          audit.details?.balanceAfter !== existing.balanceAfter ||
          audit.details?.notes !== existing.notes ||
          audit.details?.status !== 'succeeded'
        ) {
          throw unresolved(
            'The previous adjustment receipt requires reconciliation; do not submit a replacement.'
          );
        }
        return receipt(existing, true);
      }

      const partners = await db.find('partners', { id: partnerId }, STRICT);
      if (partners.length !== 1) {
        if (!partners.length) {
          throw refuse(404, 'Partner not found.');
        }
        throw unresolved('Partner identity is not confirmed.');
      }
      if (partners[0].status === 'deleted') {
        throw refuse(400, 'A deleted partner account cannot be adjusted.');
      }
      const balanceBefore = currentBalance(await db.find(LEDGER, { partnerId }, STRICT));
      const balanceAfter = balanceBefore + validated.amount;
      if (!Number.isSafeInteger(balanceAfter)) {
        throw refuse(400, 'Adjustment would leave a balance outside the supported range.');
      }
      // A positive correction can repair an existing negative balance in steps.
      if (validated.amount < 0 && balanceAfter < 0) {
        throw refuse(
          400,
          `This would take the balance below zero (current balance ${balanceBefore.toLocaleString('en-GB')} points).`
        );
      }

      const createdAt = new Date().toISOString();
      const txn = {
        id: transactionId,
        partnerId,
        supplierUserId: null,
        type: 'ADJUSTMENT',
        amount: validated.amount,
        notes: validated.notes,
        adminUserId: actorId,
        requestId: validated.requestId,
        balanceBefore,
        balanceAfter,
        createdAt,
      };
      const inserted = await db.insertOne(LEDGER, txn, STRICT);
      if (inserted?.id !== transactionId) {
        throw unresolved('The credit adjustment could not be confirmed. Retry the same request.');
      }
      const audit = await db.insertOne(
        AUDIT,
        {
          id: auditId,
          adminId: actorId,
          adminEmail: actorEmail || null,
          action: AUDIT_ACTIONS.PARTNER_CREDITS_ADJUSTED,
          targetType: 'partner',
          targetId: partnerId,
          details: {
            status: 'succeeded',
            amount: txn.amount,
            balanceBefore,
            balanceAfter,
            notes: txn.notes,
            transactionId,
          },
          timestamp: createdAt,
          createdAt,
        },
        STRICT
      );
      if (audit?.id !== auditId) {
        throw unresolved('The audit receipt could not be confirmed. Retry the same request.');
      }
      return receipt(txn, false);
    },
    {
      requireRollback: true,
      lockCollections: ['audit_logs', 'partner_credit_transactions', 'partners'],
    }
  );
}

module.exports = {
  runAdminCreditAdjustment,
  validateAdjustment,
  currentBalance,
  MAX_ADJUSTMENT_POINTS,
};
