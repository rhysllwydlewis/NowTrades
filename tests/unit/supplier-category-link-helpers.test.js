'use strict';

/**
 * These client-side helpers are plain, dependency-free functions attached to
 * the global object (see the files themselves for why: they need to be
 * usable from both classic <script> tags and ES module pages without a
 * bundler). require()-ing them under Jest's node test environment attaches
 * them to Node's `global`, which is what `globalThis` resolves to in the
 * files themselves, so we can exercise the real shipped functions directly.
 */

require('../../public/assets/js/utils/supplier-link.js');
require('../../public/assets/js/utils/category-link.js');

const { supplierProfileHref } = global.EventFlowSupplierLink;
const { canonicalCategoryValue, categoryHref } = global.EventFlowCategoryLink;

describe('EventFlowSupplierLink.supplierProfileHref', () => {
  it('prefers a server-provided publicProfilePath', () => {
    expect(
      supplierProfileHref({
        id: 'sup_1',
        publicProfilePath: '/supplier/cwm-valley--abcdef0123456789',
      })
    ).toBe('/supplier/cwm-valley--abcdef0123456789');
  });

  it('falls back to the directory when publicProfilePath is absent', () => {
    expect(supplierProfileHref({ id: 'sup_1' })).toBe('/suppliers');
  });

  it('rejects malformed or unsafe server-provided paths', () => {
    expect(supplierProfileHref({ publicProfilePath: '/supplier/too-short--abc123' })).toBe(
      '/suppliers'
    );
    expect(supplierProfileHref({ publicProfilePath: 'https://evil.example/supplier/x' })).toBe(
      '/suppliers'
    );
  });

  it('falls back to /suppliers for a missing id', () => {
    expect(supplierProfileHref({})).toBe('/suppliers');
  });

  it('falls back to /suppliers for a null/undefined supplier', () => {
    expect(supplierProfileHref(null)).toBe('/suppliers');
    expect(supplierProfileHref(undefined)).toBe('/suppliers');
  });

  it('does not expose a bare supplierId field as a public URL', () => {
    expect(supplierProfileHref({ supplierId: 'sup_2' })).toBe('/suppliers');
  });
});

describe('EventFlowCategoryLink', () => {
  describe('canonicalCategoryValue', () => {
    it('prefers the canonical display name over the slug', () => {
      expect(canonicalCategoryValue({ slug: 'building', name: 'Building' })).toBe('Building');
    });

    it('resolves a recognised slug to the canonical display name', () => {
      expect(canonicalCategoryValue({ slug: 'building' })).toBe('Building');
    });

    it.each([
      ['building', 'Building'],
      ['PLUMBING', 'Plumbing'],
      ['electrical', 'Electrical'],
      ['roofing', 'Roofing'],
    ])('canonicalises %s to %s across the URL/API contract', (input, expected) => {
      expect(canonicalCategoryValue(input)).toBe(expected);
    });

    it('returns a neutral empty value for unknown categories', () => {
      expect(canonicalCategoryValue('made-up-category')).toBe('');
    });

    it('returns empty string for a missing category', () => {
      expect(canonicalCategoryValue(null)).toBe('');
      expect(canonicalCategoryValue(undefined)).toBe('');
    });
  });

  describe('categoryHref', () => {
    it('builds a /suppliers?category= link from the canonical name', () => {
      expect(categoryHref({ slug: 'building', name: 'Building' })).toBe(
        '/suppliers?category=Building'
      );
    });

    it('URL-encodes category names with special characters', () => {
      expect(categoryHref({ slug: 'heating-gas', name: 'Heating & Gas' })).toBe(
        '/suppliers?category=Heating%20%26%20Gas'
      );
    });

    it('falls back to the bare /suppliers listing when nothing is resolvable', () => {
      expect(categoryHref(null)).toBe('/suppliers');
      expect(categoryHref({})).toBe('/suppliers');
    });
  });
});
