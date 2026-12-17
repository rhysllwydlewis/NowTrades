'use strict';

const { resolveCategoryName, normaliseToken } = require('../../services/categoryLookup.service');

const categories = [
  { id: 'cat-1', slug: 'building', name: 'Building' },
  { id: 'cat-2', slug: 'plumbing', name: 'Plumbing' },
  { id: 'cat-3', slug: 'heating-gas', name: 'Heating & Gas' },
];

describe('categoryLookup.service', () => {
  describe('normaliseToken', () => {
    it('trims and lowercases', () => {
      expect(normaliseToken('  Building  ')).toBe('building');
    });

    it('handles missing values', () => {
      expect(normaliseToken(undefined)).toBe('');
      expect(normaliseToken(null)).toBe('');
    });
  });

  describe('resolveCategoryName', () => {
    it('resolves a lowercase slug to its canonical display name', () => {
      expect(resolveCategoryName(categories, 'building')).toBe('Building');
    });

    it('is case-insensitive on the slug', () => {
      expect(resolveCategoryName(categories, 'BUILDING')).toBe('Building');
    });

    it('resolves an already-canonical name back to itself', () => {
      expect(resolveCategoryName(categories, 'Plumbing')).toBe('Plumbing');
    });

    it('is case-insensitive on the name', () => {
      expect(resolveCategoryName(categories, 'plumbing')).toBe('Plumbing');
    });

    it('resolves a slug whose name is not a trivial case transform', () => {
      expect(resolveCategoryName(categories, 'heating-gas')).toBe('Heating & Gas');
    });

    it('returns empty string for an unknown value', () => {
      expect(resolveCategoryName(categories, 'not-a-category')).toBe('');
    });

    it('returns empty string for an empty/missing value', () => {
      expect(resolveCategoryName(categories, '')).toBe('');
      expect(resolveCategoryName(categories, undefined)).toBe('');
    });

    it('tolerates a non-array categories argument', () => {
      expect(resolveCategoryName(null, 'building')).toBe('Building');
      expect(resolveCategoryName(undefined, 'building')).toBe('Building');
    });

    it('tolerates malformed category records', () => {
      const malformed = [null, {}, { slug: 'building' }, undefined];
      // The entry with a slug but no name should not match (nothing to resolve to)
      expect(resolveCategoryName(malformed, 'building')).toBe('Building');
    });
  });
});
