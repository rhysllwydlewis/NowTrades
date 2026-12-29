'use strict';

const { randomUUID } = require('node:crypto');
const { ownedProject } = require('./customerProjects');

const LIMITS = Object.freeze({ contacts: 100, tasks: 200 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

function field(value, max, required, multiline = false) {
  if (typeof value !== 'string') {
    if (!required && (value === undefined || value === null)) {
      return '';
    }
    throw Error('Expected a text field');
  }
  const cleaned = value.trim();
  const control = Array.from(cleaned).some(char => {
    const code = char.codePointAt(0);
    return (code < 32 || code === 127) && !(multiline && [9, 10, 13].includes(code));
  });
  if ((required && !cleaned) || cleaned.length > max || control) {
    throw Error('A text field is empty, too long or contains invalid characters');
  }
  return cleaned;
}

function dueDate(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string' || !DATE.test(value)) {
    throw Error('Task due date must be a calendar date');
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw Error('Task due date is invalid');
  }
  return value;
}

function recordId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw Error('Each entry must have a stable UUID');
  }
  return value.toLowerCase();
}

function exactKeys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Error('Each entry must be an object');
  }
  if (Object.keys(value).some(key => !allowed.includes(key))) {
    throw Error('An entry contains an unsupported field');
  }
}

function contact(row) {
  exactKeys(row, ['id', 'name', 'role', 'notes']);
  return {
    id: recordId(row.id),
    name: field(row.name, 150, true),
    role: field(row.role, 100, false),
    notes: field(row.notes, 1000, false, true),
  };
}

function task(row) {
  exactKeys(row, ['id', 'label', 'dueDate', 'done']);
  if (typeof row.done !== 'boolean') {
    throw Error('Task completion must be true or false');
  }
  return {
    id: recordId(row.id),
    label: field(row.label, 180, true),
    dueDate: dueDate(row.dueDate),
    done: row.done,
  };
}

function rows(value, serializer, maximum) {
  if (!Array.isArray(value) || value.length > maximum) {
    throw Error(`List must contain at most ${maximum} entries`);
  }
  const result = value.map(serializer);
  if (new Set(result.map(row => row.id)).size !== result.length) {
    throw Error('Duplicate entry IDs');
  }
  return result;
}

function validVersion(value) {
  return typeof value === 'string' && (value === '' || UUID.test(value));
}

function validateWorkspaceInput(body) {
  exactKeys(body, ['baseVersion', 'contacts', 'tasks']);
  if (!validVersion(body.baseVersion)) {
    throw Error('A valid project workspace version is required');
  }
  return {
    baseVersion: body.baseVersion,
    contacts: rows(body.contacts, contact, LIMITS.contacts),
    tasks: rows(body.tasks, task, LIMITS.tasks),
  };
}

function getWorkspace(plan) {
  const version = plan.detailsVersion ?? '';
  if (!validVersion(version)) {
    throw Error('Stored project workspace version invalid');
  }
  return {
    planId: plan.id,
    version,
    contacts: rows(
      plan.projectContacts === undefined ? [] : plan.projectContacts,
      contact,
      LIMITS.contacts
    ),
    tasks: rows(
      plan.projectChecklist === undefined ? [] : plan.projectChecklist,
      task,
      LIMITS.tasks
    ),
  };
}

function sameEntries(current, desired) {
  return (
    JSON.stringify(current.contacts) === JSON.stringify(desired.contacts) &&
    JSON.stringify(current.tasks) === JSON.stringify(desired.tasks)
  );
}

function conflict(current) {
  return {
    status: 409,
    body: {
      code: 'WORKSPACE_CHANGED',
      error: 'This project workspace changed elsewhere. Reload to see the latest version.',
      version: current.version,
    },
  };
}

function gone() {
  return { status: 404, body: { error: 'Project not found' } };
}

function accepted(workspace, replayed = false) {
  return { status: 200, body: { ok: true, workspace, replayed } };
}

async function saveWorkspace(db, userId, planId, desired) {
  const plan = await ownedProject(db, userId, planId);
  if (!plan) {
    return gone();
  }
  const current = getWorkspace(plan);
  // An identical retry after an unknown response is safe. A changed stale
  // draft must be reviewed against the latest version before it can replace it.
  if (sameEntries(current, desired)) {
    return accepted(current, desired.baseVersion !== current.version);
  }
  if (desired.baseVersion !== current.version) {
    return conflict(current);
  }
  const version = randomUUID();
  const versionFilter = current.version
    ? { detailsVersion: current.version }
    : { detailsVersion: { $in: [null, '', undefined] } };
  const saved = await db.updateOne(
    'plans',
    { id: planId, userId, ...versionFilter },
    {
      $set: {
        projectContacts: desired.contacts,
        projectChecklist: desired.tasks,
        detailsVersion: version,
        updatedAt: new Date().toISOString(),
      },
    },
    { throwOnError: true }
  );
  if (saved) {
    return accepted({ planId, version, contacts: desired.contacts, tasks: desired.tasks });
  }
  const latest = await ownedProject(db, userId, planId);
  if (!latest) {
    return gone();
  }
  const refreshed = getWorkspace(latest);
  if (sameEntries(refreshed, desired)) {
    return accepted(refreshed, true);
  }
  if (refreshed.version !== current.version) {
    return conflict(refreshed);
  }
  throw Error('Project workspace was not saved');
}

function addWorkspacePdf(doc, workspace) {
  if (workspace.contacts.length) {
    doc.addPage().fontSize(14).font('Helvetica-Bold').text('Project contacts');
    doc.moveDown(0.5).fontSize(11).font('Helvetica');
    workspace.contacts.forEach(row => {
      doc.text(row.role ? `${row.name} — ${row.role}` : row.name);
      if (row.notes) {
        doc.text(row.notes);
      }
      doc.moveDown(0.5);
    });
  }
  if (workspace.tasks.length) {
    doc.addPage().fontSize(14).font('Helvetica-Bold').text('Account project checklist');
    doc.moveDown(0.5).fontSize(11).font('Helvetica');
    workspace.tasks.forEach(row => {
      doc.text(`[${row.done ? 'Done' : 'Open'}] ${row.label}`);
      if (row.dueDate) {
        doc.text(
          `Due: ${new Date(`${row.dueDate}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC' })}`
        );
      }
      doc.moveDown(0.5);
    });
  }
}

module.exports = { LIMITS, validateWorkspaceInput, getWorkspace, saveWorkspace, addWorkspacePdf };
