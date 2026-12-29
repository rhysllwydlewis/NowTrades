'use strict';

const db = require('../db-unified');
const { protectedAccountReason } = require('../utils/adminAccountSafety');

function accountIds(userIds) {
  return Array.isArray(userIds) &&
    userIds.length > 0 &&
    userIds.length <= 500 &&
    userIds.every(id => typeof id === 'string' && id.trim() && id.length <= 128)
    ? [...new Set(userIds)]
    : null;
}

async function applyAccountBatch(ids, actor, classify, save, extraCounts = {}) {
  const rows = await db.read('users', { throwOnError: true });
  if (!Array.isArray(rows)) {
    throw Object.assign(new Error('Unable to verify requested accounts.'), { status: 503 });
  }
  const byId = new Map(rows.map(row => [row.id || (row._id && String(row._id)), row]));
  const result = {
    updated: 0,
    alreadyDone: 0,
    skippedProtected: 0,
    notFound: 0,
    failed: 0,
    ...extraCounts,
    totalRequested: ids.length,
    skipped: [],
  };
  const savedIds = [];
  for (const id of ids) {
    const row = byId.get(id);
    let outcome = !row ? ['notFound', 'not_found'] : null;
    if (!outcome && protectedAccountReason(row, actor)) {
      outcome = ['skippedProtected', 'protected_account'];
    }
    if (!outcome) {
      outcome = classify(row);
    }
    if (!outcome && (await save(row)) !== true) {
      outcome = ['failed', 'not_saved'];
    }
    if (outcome) {
      const [counter, reason] = outcome;
      result[counter] += 1;
      if (reason) {
        result.skipped.push({ id, reason });
      }
    } else {
      result.updated += 1;
      if (row.id) {
        savedIds.push(row.id);
      }
    }
  }
  return { result, savedIds };
}

module.exports = { accountIds, applyAccountBatch };
