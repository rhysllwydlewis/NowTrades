'use strict';

const { createHash } = require('crypto');
const db = require('../db-unified');
const {
  normalizeTicketRecord,
  ticketMutationFilter,
  nextTicketTimestamp,
} = require('../utils/ticketNormalization');

const strict = { throwOnError: true, requireCurrent: true };
const transactional = work =>
  db.withTransaction(work, { requireRollback: true, lockCollections: ['tickets', 'audit_logs'] });
const missingAudit = () =>
  Object.assign(new Error('Reply audit could not be saved.'), { status: 503 });
const read = id => db.findOne('tickets', { id }, strict);
const replyIdFor = ({ ticketId, actorId, requestId }) =>
  `reply-${createHash('sha256')
    .update(JSON.stringify([ticketId, actorId, requestId]))
    .digest('hex')}`;
const publicTicket = raw => ({
  ...normalizeTicketRecord(raw),
  decisionRevision: raw.updatedAt ?? null,
});

function reuse(raw, id, message) {
  if (!raw) {
    return null;
  }
  const ticket = publicTicket(raw);
  const reply = ticket.responses.find(row => row.id === id);
  if (!reply) {
    return null;
  }
  if (reply.message !== message) {
    return { status: 409, error: 'Reply request ID was used for a different message.' };
  }
  return { ticket, reply, duplicate: true };
}

/**
 * The durable reply and one-attempt delivery claim are the same CAS write.
 * A retry can read that record but cannot call the provider again, even if the
 * process stopped after claiming delivery and before receiving acknowledgement.
 */
async function reserveAdminTicketReply({ ticketId, actor, requestId, message, onReserved }) {
  return transactional(async () => {
    const id = replyIdFor({ ticketId, actorId: actor.id, requestId });
    const raw = await read(ticketId);
    if (!raw) {
      return { status: 404, error: 'Ticket not found' };
    }
    const reused = reuse(raw, id, message);
    if (reused) {
      return reused;
    }

    const ticket = publicTicket(raw);
    const now = nextTicketTimestamp(raw);
    const hasRecipient =
      typeof ticket.senderEmail === 'string' && ticket.senderEmail.trim().length > 0;
    const reply = {
      id,
      userId: actor.id,
      userName: actor.name || actor.email,
      userRole: 'admin',
      message,
      createdAt: now,
      emailDelivery: hasRecipient
        ? { status: 'dispatching', claimedAt: now }
        : { status: 'not_sent', recordedAt: now },
    };
    const changes = {
      responses: [...ticket.responses, reply],
      updatedAt: now,
      status: ticket.status === 'open' ? 'in_progress' : ticket.status,
      lastReplyAt: now,
      lastReplyBy: 'admin',
    };
    const saved = await db.updateOne(
      'tickets',
      ticketMutationFilter(raw, ticket.id),
      { $set: changes, $unset: { replies: '' } },
      strict
    );
    if (saved !== true) {
      const latest = await read(ticketId);
      const duplicate = reuse(latest, id, message);
      return (
        duplicate || { status: 409, error: 'This ticket has changed. Reload it and try again.' }
      );
    }
    const result = { ticket: publicTicket({ ...raw, ...changes }), reply, duplicate: false };
    if (!(await onReserved(result))) {
      throw missingAudit();
    }
    return result;
  });
}

async function recordAdminTicketReplyDelivery(ticketId, replyId, receipt, onRecorded) {
  return transactional(async () => {
    // Preserve concurrent status/assignment changes and distinct replies. A
    // bounded retry can only write this reply's receipt, never re-send email.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const raw = await read(ticketId);
      if (!raw) {
        return null;
      }
      const ticket = publicTicket(raw);
      const reply = ticket.responses.find(item => item.id === replyId);
      if (!reply) {
        return null;
      }
      if (reply.emailDelivery?.status !== 'dispatching') {
        return { ticket, reply };
      }
      const confirmed = {
        ...reply,
        emailDelivery: { ...reply.emailDelivery, ...receipt, recordedAt: new Date().toISOString() },
      };
      const changes = {
        responses: ticket.responses.map(item => (item.id === replyId ? confirmed : item)),
        updatedAt: nextTicketTimestamp(raw),
      };
      const saved = await db.updateOne(
        'tickets',
        ticketMutationFilter(raw, ticket.id),
        { $set: changes, $unset: { replies: '' } },
        strict
      );
      if (saved === true) {
        const result = { ticket: publicTicket({ ...raw, ...changes }), reply: confirmed };
        if (!(await onRecorded(result))) {
          throw missingAudit();
        }
        return result;
      }
    }
    return null;
  });
}

function adminReplyReceipt(reservation) {
  const delivery = reservation.reply.emailDelivery;
  const receiptRecorded = Boolean(delivery?.recordedAt && delivery.status !== 'dispatching');
  return {
    ticket: reservation.ticket,
    reply: reservation.reply,
    replySaved: true,
    duplicate: Boolean(reservation.duplicate),
    emailStatus: receiptRecorded ? delivery.status : 'unknown',
    receiptRecorded,
    replyAuditRecorded: true,
    receiptAuditRecorded: receiptRecorded,
  };
}

module.exports = { reserveAdminTicketReply, recordAdminTicketReplyDelivery, adminReplyReceipt };
