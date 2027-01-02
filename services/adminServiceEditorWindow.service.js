'use strict';

const { createHash } = require('node:crypto');
const { isActiveAdminService } = require('./adminDashboardMetrics.service');

const PAGE_SIZE = 50;
const FILTERS = new Set(['all', 'real', 'test']);
const EDITOR_FIELDS = [
  'id',
  'supplierId',
  'title',
  'description',
  'image',
  'price',
  'price_display',
  'approved',
  'featured',
  'isTest',
];

function invalidRequest() {
  const error = new Error('Invalid service window request');
  error.status = 400;
  return error;
}

function parseWindowQuery(query) {
  const {
    page = '1',
    filter = 'all',
    search = '',
    supplier = '',
    selected = '',
    snapshot = '',
    state = '',
  } = query;
  if (
    [page, filter, search, supplier, selected, snapshot, state].some(
      value => typeof value !== 'string'
    )
  ) {
    throw invalidRequest();
  }
  if (!/^[1-9][0-9]*$/.test(page) || !Number.isSafeInteger(Number(page)) || !FILTERS.has(filter)) {
    throw invalidRequest();
  }
  if (
    (state !== '' && state !== 'active') ||
    (snapshot !== '' && !/^[a-f0-9]{64}$/.test(snapshot))
  ) {
    throw invalidRequest();
  }
  return {
    page: Number(page),
    filter,
    search,
    supplier,
    selected,
    snapshot,
    active: state === 'active',
  };
}

function assertCurrentRows(rows) {
  if (!Array.isArray(rows)) {
    throw new Error('Service list could not be confirmed');
  }
  const ids = new Set();
  for (const row of rows) {
    // Package IDs are nonempty strings. Reject missing, non-string or duplicate
    // identities before they can be coerced to the same DOM attribute.
    if (
      !row ||
      typeof row !== 'object' ||
      Array.isArray(row) ||
      typeof row.id !== 'string' ||
      !row.id.trim() ||
      ids.has(row.id)
    ) {
      throw new Error('Service list could not be confirmed');
    }
    ids.add(row.id);
  }
}

function matchesText(pkg, term) {
  return (
    (pkg.title && pkg.title.toLowerCase().includes(term)) ||
    (pkg.description && pkg.description.toLowerCase().includes(term))
  );
}

function filterEditorRows(rows, options) {
  let filtered = rows;
  if (options.filter === 'test') {
    filtered = filtered.filter(pkg => pkg.isTest === true);
  } else if (options.filter === 'real') {
    filtered = filtered.filter(pkg => !pkg.isTest);
  }
  if (options.supplier) {
    filtered = filtered.filter(pkg => pkg.supplierId === options.supplier);
  }
  if (options.search.trim()) {
    const term = options.search.toLowerCase();
    filtered = filtered.filter(pkg => matchesText(pkg, term));
  }
  return filtered;
}

function editorRow(row) {
  return Object.fromEntries(
    EDITOR_FIELDS.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])
  );
}

function buildEditorWindow(rows, options) {
  if (!Array.isArray(rows)) {
    throw new Error('Service list could not be confirmed');
  }
  const base = options.active ? rows.filter(isActiveAdminService) : rows;
  assertCurrentRows(base);
  const filtered = filterEditorRows(base, options);
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // IDs and current source order alone determine window membership. Do not
  // hash private fields, cache records, or pretend a changed list is the same.
  const snapshot = createHash('sha256')
    .update(JSON.stringify(filtered.map(row => [Object.hasOwn(row, 'id'), row.id])))
    .digest('hex');
  const restarted = Boolean(options.snapshot && options.snapshot !== snapshot);
  const page = restarted ? 1 : Math.min(options.page, pages);
  const selected = options.selected ? base.find(row => row.id === options.selected) : null;
  return {
    items: filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(editorRow),
    total,
    baseTotal: base.length,
    page,
    pages,
    limit: PAGE_SIZE,
    snapshot,
    restarted,
    selected: selected ? editorRow(selected) : null,
  };
}

async function readServiceEditorWindow(db, query) {
  const options = parseWindowQuery(query);
  const rows = await db.readAdminReportFields('serviceEditor');
  return buildEditorWindow(rows, options);
}

module.exports = { readServiceEditorWindow, buildEditorWindow, parseWindowQuery };
