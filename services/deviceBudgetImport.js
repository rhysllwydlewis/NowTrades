'use strict';
const { createHash, randomUUID } = require('node:crypto');
const { ownedProjects, withProjectCreationLock } = require('./customerProjects');
const { stripHtml } = require('../utils/helpers');
const { budgetText } = require('./budgetText');

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_ROWS = 500;
const MAX_TOTAL = 1000000000;
const rows = value => (Array.isArray(value) ? value : []);
const text = (value, limit) => typeof value === 'string' && value.length <= limit;
const amount = value =>
  Number.isFinite(value) &&
  value >= 0 &&
  value <= MAX_TOTAL &&
  Math.abs(value * 100 - Math.round(value * 100)) < 0.0001;
const version = value => value || { $in: [null, '', undefined] };

function parseSource(body) {
  if (
    !body ||
    typeof body.requestId !== 'string' ||
    !REQUEST_ID.test(body.requestId) ||
    !['current', 'legacy'].includes(body.kind) ||
    !Array.isArray(body.items) ||
    body.items.length > MAX_ROWS ||
    !amount(body.total) ||
    (!body.items.length && !body.total)
  ) {
    return null;
  }
  const items = [];
  for (const value of body.items) {
    if (
      !value ||
      !text(value.id, 100) ||
      !text(value.category, 100) ||
      !text(value.item, 200) ||
      !budgetText(value.item).trim() ||
      !text(value.notes, 500) ||
      ![value.estimated, value.actual, value.paid].every(amount)
    ) {
      return null;
    }
    const { id, category, item, notes, estimated, actual, paid } = value;
    items.push({
      id: stripHtml(id.trim()),
      category: budgetText(category),
      item: budgetText(item),
      notes: budgetText(notes),
      estimated,
      actual,
      paid,
    });
  }
  return { requestId: body.requestId.toLowerCase(), kind: body.kind, total: body.total, items };
}

function importDeviceBudget(db, userId, id, source) {
  const receipt = createHash('sha256').update(JSON.stringify(source)).digest('hex');
  return withProjectCreationLock(db, async () => {
    const plans = await ownedProjects(db, userId);
    const target = plans.find(row => row.id === id);
    if (!target) {
      return { status: 404, error: 'Project not found.' };
    }
    const already = plans.find(row =>
      rows(row.deviceBudgetReceipts).some(old => old.requestId === source.requestId)
    );
    if (already) {
      if (already.id !== id) {
        return {
          status: 409,
          error: 'This device budget has already been moved to another project.',
        };
      }
      if (
        !rows(target.deviceBudgetReceipts).some(
          old => old.requestId === source.requestId && old.receipt === receipt
        )
      ) {
        return {
          status: 409,
          error:
            'An earlier version was already moved. Your newer device budget is unchanged. Review the project before adding any changes.',
        };
      }
      return { plan: target };
    }
    const existing = rows(target.budgetItems);
    const receipts = rows(target.deviceBudgetReceipts);
    if (existing.length + source.items.length > MAX_ROWS || receipts.length >= MAX_ROWS) {
      return {
        status: 400,
        code: 'DEVICE_BUDGET_CAPACITY',
        error:
          'This project has no room for this import. Choose another project or remove budget lines. Your device budget is unchanged.',
      };
    }
    const now = new Date().toISOString();
    const incoming = source.items.map(row => ({ ...row, id: randomUUID(), updatedAt: now }));
    const sets = {
      budgetItems: [...existing, ...incoming],
      deviceBudgetReceipts: [...receipts, { requestId: source.requestId, receipt }],
      budgetUpdatedAt: now,
      updatedAt: now,
    };
    if (
      source.total > 0 &&
      (target.budget === null ||
        target.budget === undefined ||
        String(target.budget).trim() === '' ||
        Number(target.budget) === 0)
    ) {
      sets.budget = String(source.total);
    }
    const filter = {
      id,
      userId,
      budgetUpdatedAt: version(target.budgetUpdatedAt),
      budget: target.budget ?? { $in: [null, undefined] },
    };
    const updated = await db.updateOne('plans', filter, { $set: sets }, { throwOnError: true });
    if (!updated) {
      return { status: 409, error: 'The project changed. Reload your budget and try again.' };
    }
    return { plan: { ...target, ...sets } };
  });
}

module.exports = { parseSource, importDeviceBudget };
