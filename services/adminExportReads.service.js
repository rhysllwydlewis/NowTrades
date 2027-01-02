'use strict';

const db = require('../db-unified');

// The existing export scopes must use the current primary collection, not an
// empty fallback or stale local backup. Do not silently omit malformed records.
async function readCurrentExportRows(collection) {
  const rows = await db.read(collection, { throwOnError: true, requireCurrent: true });
  if (!Array.isArray(rows)) {
    throw new Error('Export collection unavailable');
  }
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('Export collection unavailable');
    }
  }
  return rows;
}

module.exports = { readCurrentExportRows };
