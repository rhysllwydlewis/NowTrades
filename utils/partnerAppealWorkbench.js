'use strict';

// Staff workbench projections deliberately omit registration signals, identifiers
// used to correlate risk evidence, and any account-access controls.
const PAGE_SIZE = 25;
const APPEAL_STATUSES = new Set(['open', 'accepted', 'rejected', 'resolved']);

function summary(kind, row) {
  if (kind === 'appeals') {
    return {
      id: row.id,
      status: row.status,
      createdAt: row.createdAt,
      reviewedAt: row.reviewedAt || null,
    };
  }
  if (kind === 'events') {
    return { id: row.id, status: row.outcome, createdAt: row.createdAt };
  }
  const expires = Date.parse(row.expiresAt);
  const status = row.revokedAt
    ? 'revoked'
    : !Number.isFinite(expires)
      ? 'unknown'
      : expires <= Date.now()
        ? 'expired'
        : 'active';
  return {
    id: row.id,
    status,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt || null,
    revokedAt: row.revokedAt || null,
  };
}

function ordered(rows) {
  return [...rows].sort(
    (a, b) =>
      (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) ||
      String(a.id || '').localeCompare(String(b.id || ''))
  );
}

function pageRows(rows, requestedPage) {
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(totalPages, Math.max(1, Number.parseInt(requestedPage, 10) || 1));
  return { items: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total, totalPages, page };
}

function appealDetail(row) {
  return {
    ...summary('appeals', row),
    email: row.email || '',
    name: row.name || '',
    message: row.message || '',
    internalNote: row.internalNote || '',
    reviewedBy: row.reviewedBy || null,
    updatedAt: row.updatedAt ?? null,
  };
}

module.exports = { APPEAL_STATUSES, summary, ordered, pageRows, appealDetail };
