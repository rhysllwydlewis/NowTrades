/** Canonical supplier-category registry shared by Node and the browser. */
'use strict';
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.EventFlowCategoryLink = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, () => {
  const CATEGORY_DEFINITIONS = Object.freeze(
    [
  [
    "Plumbing",
    "plumbing"
  ],
  [
    "Electrical",
    "electrical"
  ],
  [
    "Roofing",
    "roofing"
  ],
  [
    "Carpentry",
    "carpentry"
  ],
  [
    "Decorating",
    "decorating"
  ],
  [
    "Building",
    "building"
  ],
  [
    "Heating & Gas",
    "heating-gas"
  ],
  [
    "Landscaping",
    "landscaping"
  ],
  [
    "Tiling",
    "tiling"
  ],
  [
    "Handyman",
    "handyman"
  ],
  [
    "Plastering",
    "plastering"
  ],
  [
    "Windows & Doors",
    "windows-doors"
  ],
  [
    "Other",
    "other"
  ]
].map(([name, slug]) => Object.freeze({ name, slug }))
  );

  // Display names used elsewhere (admin-managed category records, older
  // content) that don't literally match a canonical name/slug above but
  // should still resolve to one, so a category link never silently drops
  // its filter. E.g. the seeded "Decorations" category record should link
  // to the "Decor" supplier category, not fall back to an unfiltered browse.
  const CATEGORY_ALIASES = Object.freeze({
    'heating-and-gas': 'Heating & Gas', 'windows-and-doors': 'Windows & Doors',
  });

  function normaliseCategoryToken(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/%26/g, '&')
      .replace(/[\s_/&]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  }

  function canonicalCategoryValue(value) {
    const candidate = value && typeof value === 'object' ? value.name || value.slug : value;
    const token = normaliseCategoryToken(candidate);
    if (!token) {
      return '';
    }
    const match = CATEGORY_DEFINITIONS.find(
      category =>
        normaliseCategoryToken(category.name) === token ||
        normaliseCategoryToken(category.slug) === token
    );
    if (match) {
      return match.name;
    }
    return CATEGORY_ALIASES[token] || '';
  }

  function categoryHref(category) {
    const value = canonicalCategoryValue(category);
    return value ? `/suppliers?category=${encodeURIComponent(value)}` : '/suppliers';
  }

  return { CATEGORY_DEFINITIONS, normaliseCategoryToken, canonicalCategoryValue, categoryHref };
});
