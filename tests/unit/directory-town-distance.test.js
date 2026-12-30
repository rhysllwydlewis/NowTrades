'use strict';
jest.mock('../../db-unified', () => ({ read: jest.fn(), find: jest.fn(), findOne: jest.fn() }));
jest.mock('../../services/catalogCache', () => ({
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../utils/helpers', () => ({
  ...jest.requireActual('../../utils/helpers'),
  supplierIsProActive: jest.fn().mockResolvedValue(false),
}));
jest.mock('../../utils/geocoding', () => ({
  ...jest.requireActual('../../utils/geocoding'),
  geocodeLocation: jest.fn().mockResolvedValue({ latitude: 51.5074, longitude: -0.1278 }),
}));

const db = require('../../db-unified');
const service = require('../../services/rankedSupplierSearch.service');
const records = [
  { id: 'far', name: 'Amber Bench Joinery', location: 'Sheffield' },
  {
    id: 'near',
    name: 'Slate Yard Carpentry',
    location: 'Llundain',
    baseLocation: {
      citySlug: 'sheffield',
      coordinates: { type: 'Point', coordinates: [-1.47, 53.38] },
    },
  },
  { id: 'point', name: 'Blue Sash Joinery', location: 'London', lat: 51.55, lng: -0.22 },
  {
    id: 'undisclosed',
    name: 'Cedar Door Joinery',
    location: 'Nationwide',
    distanceMiles: 0,
    distanceBasis: 'city-centre',
    baseLocation: {
      citySlug: 'london',
      postcode: 'PRIVATE-FIXTURE',
      coordinates: { type: 'Point', coordinates: [-0.1278, 51.5074] },
    },
  },
];
const search = (overrides = {}) =>
  service.searchSuppliers({ postcode: 'SW1A 1AA', sortBy: 'distance', ...overrides });
beforeEach(() => {
  const fixture = {
    users: [{ id: 'owner' }],
    suppliers: records.map(record => ({
      ownerUserId: 'owner',
      approved: true,
      status: 'published',
      category: 'Carpentry',
      description_short: 'Joinery and repairs',
      ...record,
    })),
  };
  db.read.mockImplementation(async key => fixture[key] || []);
  db.find.mockImplementation(async key => fixture[key] || []);
});

test.each(['', 'joinery'])(
  'ranks by public city centres and marks coarse estimates (query %j)',
  async q => {
    const page = await search({ q });
    expect(page.appliedSort).toBe('distance');
    expect(page.results.map(row => row.id)).toEqual(['near', 'point', 'far', 'undisclosed']);
    const [near, point, far, undisclosed] = page.results;
    expect(near).toMatchObject({ distanceMiles: 0, distanceBasis: 'city-centre' });
    expect(Number.isInteger(far.distanceMiles)).toBe(true);
    expect(far.distanceBasis).toBe('city-centre');
    expect(point.distanceMiles).toBeGreaterThan(0);
    expect(point.distanceMiles).toBeLessThan(10);
    expect(point.distanceBasis).toBeUndefined();
    expect(undisclosed.distanceMiles).toBeUndefined();
    expect(JSON.stringify(page.results)).not.toContain('PRIVATE-FIXTURE');
  }
);

test('a strict radius requires an actual point, never a city-centre estimate', async () => {
  const page = await search({ maxDistance: 10 });
  expect(page.results.map(row => row.id)).toEqual(['point']);
});

test('zero is also a strict radius, not an instruction to use approximate locations', async () => {
  const page = await search({ maxDistance: 0 });
  expect(page.results).toHaveLength(0);
});

test.each(['', '   ', null])('a blank radius (%j) still means unlimited', async maxDistance => {
  const page = await search({ maxDistance });
  expect(page.appliedSort).toBe('distance');
  expect(page.results.map(row => row.id)).toEqual(['near', 'point', 'far', 'undisclosed']);
});

test('no postcode does not create estimates', async () => {
  const page = await search({ postcode: '' });
  expect(page.appliedSort).toBe('relevance');
  expect(page.results.every(row => row.distanceMiles === undefined)).toBe(true);
});
