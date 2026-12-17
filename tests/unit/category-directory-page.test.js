/**
 * National category directory pages: ranking, indexability gate, metadata
 * and structured data for `/categories/:categorySlug`.
 */

'use strict';

const categoryDirectoryPages = require('../../services/categoryDirectoryPage.service');

const building = categoryDirectoryPages.resolveCategory('building');

/**
 * An approved, eligible supplier in a given category.
 * @param {string} id Supplier id.
 * @param {string} category Canonical category name.
 * @param {Object} overrides Extra fields.
 * @returns {Object} Supplier record.
 */
function supplier(id, category, overrides = {}) {
  return {
    id,
    name: `Supplier ${id}`,
    category,
    approved: true,
    ownerUserId: 'user-1',
    ...overrides,
  };
}

describe('resolveCategory', () => {
  it('resolves a slug to its canonical name', () => {
    expect(building).toEqual({ name: 'Building', slug: 'building' });
  });

  it('returns null for an unrecognised category', () => {
    expect(categoryDirectoryPages.resolveCategory('not-a-real-category')).toBeNull();
  });
});

describe('rankSuppliersForCategory', () => {
  it('only includes suppliers in the requested category', () => {
    const suppliers = [supplier('1', 'Building'), supplier('2', 'Plumbing')];
    const ranked = categoryDirectoryPages.rankSuppliersForCategory(suppliers, building, {
      validOwnerIds: new Set(['user-1']),
    });
    expect(ranked).toHaveLength(1);
    expect(ranked[0].supplier.id).toBe('1');
  });

  it('excludes an unapproved supplier', () => {
    const suppliers = [supplier('1', 'Building', { approved: false })];
    const ranked = categoryDirectoryPages.rankSuppliersForCategory(suppliers, building, {
      validOwnerIds: new Set(['user-1']),
    });
    expect(ranked).toHaveLength(0);
  });

  it('excludes a supplier whose owner is not a valid user', () => {
    const suppliers = [supplier('1', 'Building')];
    const ranked = categoryDirectoryPages.rankSuppliersForCategory(suppliers, building, {
      validOwnerIds: new Set(),
    });
    expect(ranked).toHaveLength(0);
  });

  it('excludes a known test fixture', () => {
    const suppliers = [supplier('1', 'Building', { name: 'test-no2-yy7lo4' })];
    const ranked = categoryDirectoryPages.rankSuppliersForCategory(suppliers, building, {
      validOwnerIds: new Set(['user-1']),
    });
    expect(ranked).toHaveLength(0);
  });

  it('collapses duplicate identities to the strongest scoring entry', () => {
    const suppliers = [
      supplier('1', 'Building', { canonicalSupplierId: 'biz-1', featured: true }),
      supplier('2', 'Building', { canonicalSupplierId: 'biz-1' }),
    ];
    const ranked = categoryDirectoryPages.rankSuppliersForCategory(suppliers, building, {
      validOwnerIds: new Set(['user-1']),
    });
    expect(ranked).toHaveLength(1);
  });

  it('respects a limit', () => {
    const suppliers = Array.from({ length: 5 }, (_, i) => supplier(String(i), 'Building'));
    const ranked = categoryDirectoryPages.rankSuppliersForCategory(suppliers, building, {
      validOwnerIds: new Set(['user-1']),
      limit: 2,
    });
    expect(ranked).toHaveLength(2);
  });
});

describe('isIndexable', () => {
  it('is false below the shared supplier-count threshold', () => {
    expect(categoryDirectoryPages.isIndexable([{}, {}])).toBe(false);
  });

  it('is true at or above the shared supplier-count threshold', () => {
    expect(categoryDirectoryPages.isIndexable([{}, {}, {}])).toBe(true);
  });
});

describe('buildCategoryDirectoryMetadata', () => {
  it('builds a self-referencing canonical URL and a real supplier count in the description', () => {
    const rankedSuppliers = [
      { supplier: supplier('1', 'Building') },
      { supplier: supplier('2', 'Building') },
    ];
    const metadata = categoryDirectoryPages.buildCategoryDirectoryMetadata({
      category: building,
      rankedSuppliers,
      baseUrl: 'https://nowtrades.com',
    });
    expect(metadata.canonicalUrl).toBe('https://nowtrades.com/categories/building');
    expect(metadata.description).toContain('2');
    expect(metadata.supplierCount).toBe(2);
  });
});

describe('composeCategoryDirectoryIntro', () => {
  it('returns an empty string with no suppliers, never inventing a claim', () => {
    expect(
      categoryDirectoryPages.composeCategoryDirectoryIntro(building, { rankedSuppliers: [] })
    ).toBe('');
  });

  it('states the real supplier count when there are suppliers', () => {
    const rankedSuppliers = [
      { supplier: supplier('1', 'Building') },
      { supplier: supplier('2', 'Building') },
    ];
    const intro = categoryDirectoryPages.composeCategoryDirectoryIntro(building, {
      rankedSuppliers,
    });
    expect(intro).toContain('2');
  });

  it('is stable across repeated calls for the same category', () => {
    const rankedSuppliers = [{ supplier: supplier('1', 'Building') }];
    const first = categoryDirectoryPages.composeCategoryDirectoryIntro(building, {
      rankedSuppliers,
    });
    const second = categoryDirectoryPages.composeCategoryDirectoryIntro(building, {
      rankedSuppliers,
    });
    expect(first).toBe(second);
  });
});

describe('buildCategoryDirectoryStructuredData', () => {
  it('omits mainEntity when no supplier resolves to a URL', () => {
    const metadata = { title: 'Building suppliers | NowTrades', description: 'x' };
    const data = categoryDirectoryPages.buildCategoryDirectoryStructuredData({
      category: building,
      metadata,
      rankedSuppliers: [{ supplier: supplier('1', 'Building') }],
      baseUrl: 'https://nowtrades.com',
      supplierUrlFor: () => '',
    });
    expect(data.mainEntity).toBeUndefined();
    expect(data['@type']).toBe('CollectionPage');
  });

  it('lists suppliers as an ItemList when URLs resolve', () => {
    const metadata = { title: 'Building suppliers | NowTrades', description: 'x' };
    const data = categoryDirectoryPages.buildCategoryDirectoryStructuredData({
      category: building,
      metadata,
      rankedSuppliers: [{ supplier: supplier('1', 'Building') }],
      baseUrl: 'https://nowtrades.com',
      supplierUrlFor: s => `https://nowtrades.com/supplier/${s.id}`,
    });
    expect(data.mainEntity.numberOfItems).toBe(1);
    expect(data.mainEntity.itemListElement[0].url).toBe('https://nowtrades.com/supplier/1');
  });
});

describe('buildCategoryDirectoryPageModel', () => {
  it('is not indexable below the supplier threshold', () => {
    const suppliers = [supplier('1', 'Building'), supplier('2', 'Building')];
    const model = categoryDirectoryPages.buildCategoryDirectoryPageModel({
      category: building,
      suppliers,
      validOwnerIds: new Set(['user-1']),
      baseUrl: 'https://nowtrades.com',
    });
    expect(model.indexable).toBe(false);
  });

  it('is indexable at or above the supplier threshold', () => {
    const suppliers = [
      supplier('1', 'Building'),
      supplier('2', 'Building'),
      supplier('3', 'Building'),
    ];
    const model = categoryDirectoryPages.buildCategoryDirectoryPageModel({
      category: building,
      suppliers,
      validOwnerIds: new Set(['user-1']),
      baseUrl: 'https://nowtrades.com',
    });
    expect(model.indexable).toBe(true);
    expect(model.rankedSuppliers).toHaveLength(3);
  });

  it('excludes the current category from related categories', () => {
    const plumbing = categoryDirectoryPages.resolveCategory('plumbing');
    const suppliers = [
      supplier('1', 'Building'),
      supplier('2', 'Building'),
      supplier('3', 'Building'),
    ];
    const allPopulatedCategories = [
      { category: building, rankedSuppliers: [{}, {}, {}] },
      { category: plumbing, rankedSuppliers: [{}, {}] },
    ];
    const model = categoryDirectoryPages.buildCategoryDirectoryPageModel({
      category: building,
      suppliers,
      validOwnerIds: new Set(['user-1']),
      allPopulatedCategories,
      baseUrl: 'https://nowtrades.com',
    });
    expect(model.relatedCategories.map(c => c.slug)).toEqual(['plumbing']);
  });
});

describe('populatedCategories', () => {
  it('shows every trade for discovery but counts only eligible suppliers', () => {
    const entries = categoryDirectoryPages.populatedCategories(
      [supplier('1', 'Building'), supplier('2', 'Roofing', { approved: false })],
      new Set(['user-1'])
    );
    expect(entries.map(e => e.category.name).sort()).toEqual(
      [...require('../../models/Supplier').VALID_CATEGORIES].sort()
    );
    expect(entries.filter(e => e.rankedSuppliers.length).map(e => e.category.name)).toEqual([
      'Building',
    ]);
    expect(entries.find(e => e.category.name === 'Building').rankedSuppliers).toHaveLength(1);
  });
});
describe('buildCategoryNamedFaqStructuredData', () => {
  it.each([
    ['plumbing', 'What should I include in a plumbing enquiry?'],
    ['electrical', 'How do I compare electrical quotes?'],
    ['roofing', 'What affects the cost of roofing work?'],
    ['carpentry', 'What measurements does a carpenter need?'],
    ['decorating', 'What should a decorating quote cover?'],
    ['landscaping', 'What should I ask a landscaper about access?'],
    ['tiling', 'What should I include in a tiling enquiry?'],
    ['plastering', 'How do I compare plastering estimates?'],
  ])('gives targeted advice for %s', (slug, question) => {
    const faq = categoryDirectoryPages.buildCategoryNamedFaqStructuredData(
      categoryDirectoryPages.resolveCategory(slug)
    );
    expect(faq['@type']).toBe('FAQPage');
    expect(faq.mainEntity[0].name).toBe(question);
    expect(faq.mainEntity[0].acceptedAnswer.text).toBe(
      categoryDirectoryPages.CATEGORY_NAMED_FAQS[slug].answer
    );
  });
  it.each(['building', 'cake', 'transport', 'stationery', 'photography'])(
    'omits FAQ for unsupported %s',
    slug => {
      expect(categoryDirectoryPages.buildCategoryNamedFaqStructuredData({ slug })).toBeNull();
    }
  );
});
