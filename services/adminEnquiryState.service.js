'use strict';

const db = require('../db-unified');

const exact = value => (value === undefined ? { $exists: false } : value);
const revision = row => row.updatedAt ?? null;
const read = (collection, id) =>
  db.findOne(collection, { id }, { throwOnError: true, requireCurrent: true });

// A displayed revision is optional for compatible API clients, but the server
// always fences the actual row it read before writing requested fields.
async function editEnquiry(collection, id, changes, expectedUpdatedAt, actor) {
  const row = await read(collection, id);
  if (!row) {
    return { status: 404, error: 'Enquiry not found.' };
  }
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== revision(row)) {
    return {
      status: 409,
      error: 'The enquiry changed. Refresh and review the latest status before saving.',
    };
  }
  const changed = Object.keys(changes).filter(field => changes[field] !== row[field]);
  if (!changed.length) {
    return { row, changed: false };
  }
  const now = new Date(Math.max(Date.now(), (Date.parse(row.updatedAt) || 0) + 1)).toISOString();
  const filter = { id, updatedAt: exact(row.updatedAt) };
  for (const field of changed) {
    filter[field] = exact(row[field]);
  }
  const updates = Object.fromEntries(changed.map(field => [field, changes[field]]));
  if (collection === 'external_contacts' && changed.includes('status')) {
    if (updates.status === 'archived') {
      updates.archivedAt = now;
    }
    if (updates.status === 'replied') {
      updates.repliedAt = now;
    }
  }
  const saved = await db.updateOne(
    collection,
    filter,
    {
      $set: { ...updates, updatedAt: now, ...(actor ? { updatedBy: actor } : {}) },
    },
    { throwOnError: true, requireCurrent: true }
  );
  const current = await read(collection, id);
  if (!current) {
    return { status: 404, error: 'Enquiry no longer exists.' };
  }
  if (!saved) {
    if (
      revision(current) !== revision(row) ||
      changed.some(field => current[field] !== row[field])
    ) {
      return {
        status: 409,
        error: 'The enquiry changed. Refresh and review the latest status before saving.',
      };
    }
    return { status: 500, error: 'Could not confirm the enquiry update. Please retry.' };
  }
  if (changed.some(field => current[field] !== changes[field])) {
    return {
      status: 409,
      error: 'The enquiry changed again. Refresh and review the latest status before saving.',
    };
  }
  return { row: current, changed: true };
}

module.exports = { editEnquiry, exact, read };
