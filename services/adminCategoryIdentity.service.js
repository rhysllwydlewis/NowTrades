'use strict';

const {
  canonicalCategoryValue,
  normaliseCategoryToken,
} = require('../public/assets/js/utils/category-link');

const currentRead = { requireCurrent: true, throwOnError: true };
const problem = (status, message) => Object.assign(new Error(message), { status });

/** Keep the published address immutable and refuse changes across canonical categories. */
function validateCategoryIdentity(category, body) {
  if (body.slug !== undefined && body.slug !== category.slug) {
    throw problem(409, 'The category URL slug is permanent so existing links keep working.');
  }
  if (body.name === undefined || body.name === category.name) {
    return false;
  }
  if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 120) {
    throw problem(400, 'Enter a category name of 1–120 characters.');
  }
  // categoryHref chooses the stored name before the slug. A legacy mismatch
  // must retain its actual public filter, not be silently "repaired" to its slug.
  const before = canonicalCategoryValue(category);
  const after = canonicalCategoryValue({ ...category, name: body.name });
  if (before !== after) {
    throw problem(
      409,
      'This name would change the category used by the trades catalogue. Keep its existing identity.'
    );
  }
  return true;
}

function identityTokens(value) {
  // Keep unknown custom categories distinct; only registry-recognised aliases
  // receive an additional canonical identity token.
  return [
    normaliseCategoryToken(value),
    normaliseCategoryToken(canonicalCategoryValue(value)),
  ].filter(Boolean);
}

function categoryTokens(value) {
  const values = Array.isArray(value) ? value : [value];
  return values.flatMap(entry => {
    if (entry && typeof entry === 'object') {
      return [entry.name, entry.slug, entry.id].flatMap(identityTokens);
    }
    return identityTokens(entry);
  });
}

function hasCategoryReference(row, tokens) {
  return [row.category, row.categories, row.categoryName, row.categorySlug, row.categoryId].some(
    value => categoryTokens(value).some(token => tokens.has(token))
  );
}

/** A rare admin rename checks current trade/service mappings without exposing their records. */
async function requireUnreferencedCategoryName(db, category) {
  const [suppliers, packages] = await Promise.all([
    db.read('suppliers', currentRead),
    db.read('packages', currentRead),
  ]);
  if (!Array.isArray(suppliers) || !Array.isArray(packages)) {
    throw problem(503, 'Current category references could not be checked. The name was kept.');
  }
  const tokens = new Set([category.name, category.slug, category.id].flatMap(identityTokens));
  if ([...suppliers, ...packages].some(row => row && hasCategoryReference(row, tokens))) {
    throw problem(
      409,
      'This category is used by existing trade or service records. Keep its name and URL; you can change its description or visibility.'
    );
  }
}

module.exports = {
  validateCategoryIdentity,
  requireUnreferencedCategoryName,
  currentRead,
  problem,
};
