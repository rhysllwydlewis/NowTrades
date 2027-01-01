'use strict';

// Review completion records evidence. Required subsequent work is a separate
// durable receipt on the same task, not an automatic legal/policy decision.
function requiresFollowUp(task) {
  return task.status === 'completed' && Boolean(task.outcome && task.outcome !== 'no_change');
}

function reviewFollowUp(task) {
  if (!requiresFollowUp(task)) {
    return null;
  }
  if (task.followUp) {
    if (
      typeof task.followUp === 'object' &&
      !Array.isArray(task.followUp) &&
      task.followUp.id === `${task.id}:follow-up` &&
      ['open', 'closed', 'unrecorded'].includes(task.followUp.status)
    ) {
      return task.followUp;
    }
    return { id: `${task.id}:follow-up`, status: 'unavailable' };
  }
  return {
    id: `${task.id}:follow-up`,
    status: 'unrecorded',
    owner: null,
    dueDate: null,
    openedAt: null,
    closedAt: null,
  };
}

function openFollowUp(task, actorId, now) {
  return {
    ...reviewFollowUp(task),
    status: 'open',
    openedAt: now,
    openedBy: actorId,
  };
}

function ownerLabel(value) {
  const owner = typeof value === 'string' ? value.trim() : '';
  if (!owner || owner.length > 120) {
    throw new Error('A follow-up owner (name or staff reference) is required');
  }
  return owner;
}

function dueDateLabel(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('A valid follow-up due date is required');
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error('A valid follow-up due date is required');
  }
  return value;
}

function applyFollowUp(task, action, actorId, now) {
  const previous = reviewFollowUp(task);
  if (!previous) {
    throw new Error('This review does not require follow-up');
  }
  if (previous.status === 'unavailable') {
    throw new Error('Stored follow-up evidence could not be confirmed');
  }
  if (previous.status === 'closed') {
    throw new Error('Follow-up is already closed');
  }
  if (action?.operation === 'assign') {
    return {
      ...previous,
      status: 'open',
      owner: ownerLabel(action.owner),
      dueDate: dueDateLabel(action.dueDate),
      openedAt: previous.openedAt || now,
      assignedAt: now,
      assignedBy: actorId,
    };
  }
  if (action?.operation === 'close') {
    const closureNote = typeof action.note === 'string' ? action.note.trim() : '';
    if (!closureNote || closureNote.length > 4000) {
      throw new Error('Record the evidence for closing this follow-up');
    }
    return {
      ...previous,
      status: 'closed',
      closedAt: now,
      closedBy: actorId,
      closureNote,
    };
  }
  throw new Error('Unsupported follow-up action');
}

module.exports = { requiresFollowUp, reviewFollowUp, openFollowUp, applyFollowUp };
