'use strict';

const { PRIORITY_RANK } = require('./tierPriority');

const ACTIVE_STATUSES = new Set(['open', 'in_progress', 'in-progress']);
const ACTIVE_OR_LEGACY = status =>
  ACTIVE_STATUSES.has(status) || status === undefined || status === null || status === '';

function timestamp(value, now = Date.now()) {
  if (typeof value !== 'string' && !(value instanceof Date) && typeof value !== 'number') {
    return null;
  }
  const ms = typeof value === 'number' ? value : new Date(value).getTime();
  return Number.isFinite(ms) && ms > 0 && ms <= now ? ms : null;
}

function triageTimestamp(value, now) {
  const ms = timestamp(value, now);
  return ms === null ? null : new Date(ms).toISOString();
}

function roleKind(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const role = value.trim().toLowerCase();
  if (['admin', 'staff'].includes(role)) {
    return 'staff';
  }
  if (['customer', 'supplier', 'partner', 'user'].includes(role)) {
    return 'customer';
  }
  return null;
}

function responseKind(response) {
  if (!response || typeof response !== 'object') {
    return null;
  }
  const roles = [
    response.userRole,
    response.authorRole,
    response.senderRole,
    response.responderType,
    response.role,
  ]
    .filter(value => value !== undefined && value !== null && value !== '')
    .map(roleKind);
  for (const flag of [response.isStaff, response.isAdmin]) {
    if (typeof flag === 'boolean') {
      roles.push(flag ? 'staff' : 'customer');
    }
  }
  return roles.length && roles.every(role => role && role === roles[0]) ? roles[0] : null;
}

// A waiting turn begins at the initial submission or at the first customer
// follow-up after the most recent staff reply. Additional customer messages
// and metadata edits never reset that clock.
function ticketWaiting(raw, now = Date.now()) {
  const unknown = { waitingState: 'unknown', waitingSince: null };
  const cleared = { waitingState: 'cleared', waitingSince: null };
  if (['closed', 'resolved'].includes(raw.status)) {
    return cleared;
  }
  if (!ACTIVE_OR_LEGACY(raw.status)) {
    return unknown;
  }

  const created = timestamp(raw.createdAt, now);
  const responses = Array.isArray(raw.responses)
    ? raw.responses
    : Array.isArray(raw.replies)
      ? raw.replies
      : [];
  const events = [];
  for (const response of responses) {
    const kind = responseKind(response);
    const at = timestamp(response?.createdAt ?? response?.timestamp ?? response?.sentAt, now);
    if (!kind || at === null || (created !== null && at < created)) {
      return unknown;
    }
    events.push({ kind, at });
  }
  // Stable sorting preserves stored reply order for identical timestamps.
  events.sort((a, b) => a.at - b.at);

  // Legacy records sometimes retain only the last-reply summary. It must
  // contain a valid role and date and cannot contradict the known history.
  if (raw.lastReplyAt !== undefined && raw.lastReplyAt !== null && raw.lastReplyAt !== '') {
    const at = timestamp(raw.lastReplyAt, now);
    const kind = roleKind(raw.lastReplyBy);
    const last = events[events.length - 1];
    if (at === null || !kind || (created !== null && at < created)) {
      return unknown;
    }
    // A later customer-only summary with no message history proves the
    // latest sender, not when the current outstanding customer turn started.
    if (!last && kind === 'customer' && at !== created) {
      return unknown;
    }
    if (!last || at > last.at) {
      events.push({ kind, at });
    } else if (at === last.at && kind !== last.kind) {
      return unknown;
    }
  }

  let since = created;
  let waitingUnknown = created === null;
  for (const event of events) {
    if (event.kind === 'staff') {
      since = null;
      waitingUnknown = false;
    } else if (since === null && !waitingUnknown) {
      since = event.at;
    }
  }
  if (waitingUnknown) {
    return unknown;
  }
  return since === null
    ? cleared
    : { waitingState: 'waiting', waitingSince: new Date(since).toISOString() };
}

function compareTicketTriage(a, b) {
  const active = Number(ACTIVE_STATUSES.has(b.status)) - Number(ACTIVE_STATUSES.has(a.status));
  const priority = (PRIORITY_RANK[b.priority] || 2) - (PRIORITY_RANK[a.priority] || 2);
  const assignment = Number(Boolean(a.assignedTo)) - Number(Boolean(b.assignedTo));
  const aTime = timestamp(a.createdAt);
  const bTime = timestamp(b.createdAt);
  const date = (aTime ?? Number.MAX_SAFE_INTEGER) - (bTime ?? Number.MAX_SAFE_INTEGER);
  return (
    active || priority || assignment || date || String(a.id || '').localeCompare(String(b.id || ''))
  );
}

module.exports = { ticketWaiting, compareTicketTriage, triageTimestamp };
