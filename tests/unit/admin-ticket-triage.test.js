'use strict';

const { ticketWaiting, compareTicketTriage } = require('../../utils/ticketTriage');

const now = Date.parse('2026-12-31T12:00:00Z');
const ago = hours => new Date(now - hours * 3600000).toISOString();
const open = { status: 'open', createdAt: ago(144), updatedAt: ago(1) };
const waiting = since => ({ waitingState: 'waiting', waitingSince: since });
const cleared = { waitingState: 'cleared', waitingSince: null };
const unknown = { waitingState: 'unknown', waitingSince: null };

it('starts at submission regardless of a recent assignment or status edit', () => {
  expect(ticketWaiting(open, now)).toEqual(waiting(open.createdAt));
  expect(ticketWaiting({ ...open, status: 'in_progress', assignedTo: 'fixture' }, now)).toEqual(
    waiting(open.createdAt)
  );
});

it('old staff reply clears the waiting clock until the next customer turn', () => {
  const staff = { userRole: 'admin', createdAt: ago(96) };
  expect(ticketWaiting({ ...open, responses: [staff] }, now)).toEqual(cleared);
  const first = { userRole: 'customer', createdAt: ago(49) };
  const latest = { userRole: 'customer', createdAt: ago(1) };
  expect(ticketWaiting({ ...open, responses: [latest, staff, first] }, now)).toEqual(
    waiting(first.createdAt)
  );
  expect(ticketWaiting({ ...open, responses: [staff, latest] }, now)).toEqual(
    waiting(latest.createdAt)
  );
});

it('supports the legacy replies, partner authorRole and isStaff formats', () => {
  const staff = { authorRole: 'staff', timestamp: ago(80), isStaff: true };
  const partner = { authorRole: 'partner', createdAt: ago(48), isStaff: false };
  expect(ticketWaiting({ ...open, replies: [staff, partner] }, now)).toEqual(waiting(ago(48)));
  expect(ticketWaiting({ ...open, replies: [staff] }, now)).toEqual(cleared);
  expect(
    ticketWaiting({ ...open, replies: [staff, { isStaff: false, createdAt: ago(12) }] }, now)
  ).toEqual(waiting(ago(12)));
});

it('honours the historical responderType used by the ticket conversation', () => {
  const staff = { responderType: 'admin', timestamp: ago(72) };
  const customer = { responderType: 'customer', timestamp: ago(1) };
  expect(ticketWaiting({ ...open, replies: [staff] }, now)).toEqual(cleared);
  expect(ticketWaiting({ ...open, replies: [staff, customer] }, now)).toEqual(waiting(ago(1)));
});

it('does not invent an outstanding-turn start for a later customer-only summary', () => {
  expect(ticketWaiting({ ...open, lastReplyBy: 'customer', lastReplyAt: ago(1) }, now)).toEqual(
    unknown
  );
  expect(
    ticketWaiting({ ...open, lastReplyBy: 'customer', lastReplyAt: open.createdAt }, now)
  ).toEqual(waiting(open.createdAt));
});

it('uses a verified last-reply summary for legacy records but never resets a customer turn from metadata', () => {
  expect(ticketWaiting({ ...open, lastReplyAt: ago(80), lastReplyBy: 'admin' }, now)).toEqual(
    cleared
  );
  const replies = [
    { userRole: 'admin', createdAt: ago(80) },
    { userRole: 'supplier', createdAt: ago(70) },
  ];
  expect(
    ticketWaiting({ ...open, replies, lastReplyAt: ago(1), lastReplyBy: 'supplier' }, now)
  ).toEqual(waiting(ago(70)));
});

it('shows missing or contradictory history as unknown and resolved records as cleared', () => {
  expect(ticketWaiting({ ...open, createdAt: null }, now)).toEqual(unknown);
  expect(
    ticketWaiting(
      { ...open, responses: [{ userRole: 'admin', isStaff: false, createdAt: ago(1) }] },
      now
    )
  ).toEqual(unknown);
  expect(
    ticketWaiting({ ...open, responses: [{ userRole: 'admin', createdAt: 'bad-date' }] }, now)
  ).toEqual(unknown);
  expect(ticketWaiting({ ...open, status: 'closed' }, now)).toEqual(cleared);
});

it('orders active, urgent, unassigned, oldest and deterministic ties, unknown dates last within a bucket', () => {
  const row = (id, status, priority, assignedTo, createdAt) => ({
    id,
    status,
    priority,
    assignedTo,
    createdAt,
  });
  const rows = [
    row('closed', 'closed', 'urgent', null, ago(100)),
    row('unknown', 'open', 'urgent', null, null),
    row('assigned', 'open', 'urgent', 'fixture', ago(100)),
    row('b-tie', 'open', 'urgent', null, ago(24)),
    row('a-tie', 'in_progress', 'urgent', null, ago(24)),
    row('oldest', 'open', 'urgent', null, ago(48)),
    row('low', 'open', 'low', null, ago(100)),
  ];
  expect(rows.sort(compareTicketTriage).map(r => r.id)).toEqual([
    'oldest',
    'a-tie',
    'b-tie',
    'unknown',
    'assigned',
    'low',
    'closed',
  ]);
});
