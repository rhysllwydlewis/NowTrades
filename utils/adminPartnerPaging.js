'use strict';

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function paginatePartnerRows(rows, requestedPage, requestedLimit, defaultLimit = 25) {
  const limit = Math.min(100, positiveInteger(requestedLimit, defaultLimit));
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(totalPages, positiveInteger(requestedPage, 1));
  return {
    items: rows.slice((page - 1) * limit, page * limit),
    total,
    page,
    limit,
    totalPages,
  };
}

function newestPartnerRows(dateOf) {
  return (a, b) =>
    (Date.parse(dateOf(b)) || 0) - (Date.parse(dateOf(a)) || 0) ||
    String(a.id || '').localeCompare(String(b.id || ''));
}

module.exports = { paginatePartnerRows, newestPartnerRows };
