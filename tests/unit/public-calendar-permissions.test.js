/**
 * Unit tests for calendarPermissions utility and supplier type list.
 *
 * Tests:
 *   - VALID_CATEGORIES includes all required new types
 *   - PUBLISHER_CATEGORIES is a subset of VALID_CATEGORIES
 *   - canPublishPublicCalendar correctly derives permission from category
 *   - canPublishPublicCalendar respects admin override (tri-state)
 */

'use strict';

const { VALID_CATEGORIES, PUBLISHER_CATEGORIES } = require('../../models/Supplier');
const { canPublishPublicCalendar } = require('../../utils/calendarPermissions');

const trades = [
  'Plumbing',
  'Electrical',
  'Roofing',
  'Carpentry',
  'Decorating',
  'Building',
  'Heating & Gas',
  'Landscaping',
  'Tiling',
  'Handyman',
  'Plastering',
  'Windows & Doors',
  'Other',
];
const retired = [
  'Venues',
  'Catering',
  'Photography',
  'Videography',
  'Entertainment',
  'Florist',
  'Decor',
  'Transport',
  'Cake',
  'Stationery',
  'Hair & Makeup',
  'Planning',
  'Event Planner',
  'Wedding Fayre',
  'Beauty',
  'Bridalwear',
  'Jewellery',
  'Celebrant',
  'Music/DJ',
];

it('offers the complete trade list with no duplicate or retired categories', () => {
  expect([...VALID_CATEGORIES].sort()).toEqual([...trades].sort());
  expect(PUBLISHER_CATEGORIES).toEqual([]);
});

it('does not grant publication to absent accounts', () => {
  expect(canPublishPublicCalendar(null)).toBe(false);
  expect(canPublishPublicCalendar(undefined)).toBe(false);
});

describe.each([...trades, ...retired, undefined])('publisher category %s', category => {
  it('does not grant publishing by category, including legacy accounts', () => {
    expect(canPublishPublicCalendar({ category })).toBe(false);
    expect(canPublishPublicCalendar({ category, publicCalendarPublisherOverride: null })).toBe(
      false
    );
  });
  it('requires an explicit boolean grant', () => {
    for (const value of [true, false, 'true', 1]) {
      expect(canPublishPublicCalendar({ category, publicCalendarPublisherOverride: value })).toBe(
        value === true
      );
    }
  });
});
