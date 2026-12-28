'use strict';

jest.mock('../../db-unified', () => ({ find: jest.fn(), findOne: jest.fn() }));

const express = require('express');
const request = require('supertest');
const dbUnified = require('../../db-unified');
const {
  createHomepageFeaturedRouter,
  homepagePlacements,
} = require('../../routes/homepage-featured');
const { buildSupplierProGrantUpdate } = require('../../utils/supplierProGrant');

const now = Date.now();
const future = new Date(now + 86400000 * 3).toISOString();
const past = new Date(now - 86400000 * 3).toISOString();
const records = {};

function matches(item, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (key === '$or') {
      return value.some(branch => matches(item, branch));
    }
    if (value && typeof value === 'object') {
      if ('$ne' in value) {
        return item[key] !== value.$ne;
      }
      if ('$in' in value) {
        return value.$in.includes(item[key]);
      }
    }
    return item[key] === value;
  });
}

function fixture(key, overrides = {}) {
  const supplier = {
    id: `supplier-${key}`,
    name: `${key} Plumbing`,
    ownerUserId: `owner-${key}`,
    category: 'Plumbing',
    approved: true,
    location: 'Cardiff',
    description_short: 'Local heating and plumbing services.',
    ...overrides.supplier,
  };
  const owner = {
    id: supplier.ownerUserId,
    role: 'supplier',
    email: `${key}@internal.invalid`,
    ...overrides.owner,
  };
  const pkg = {
    id: `service-${key}`,
    title: 'Boiler maintenance',
    supplierId: supplier.id,
    approved: true,
    ...overrides.pkg,
  };
  const subscription = {
    id: `sub-${key}`,
    userId: owner.id,
    plan: 'pro_plus',
    status: 'active',
    stripeSubscriptionId: `stripe-${key}`,
    currentPeriodEnd: future,
    ...overrides.subscription,
  };
  records.suppliers.push(supplier);
  if (overrides.owner !== null) {
    records.users.push(owner);
  }
  if (overrides.pkg !== null) {
    records.packages.push(pkg);
  }
  if (overrides.subscription !== null) {
    records.subscriptions.push(subscription);
  }
  return { supplier, owner, pkg, subscription };
}

beforeEach(() => {
  for (const collection of ['suppliers', 'packages', 'users', 'subscriptions']) {
    records[collection] = [];
  }
  dbUnified.find
    .mockReset()
    .mockImplementation(async (collection, filter) =>
      (records[collection] || []).filter(item => matches(item, filter))
    );
});

describe('homepage featured services: actual persisted entitlement and public lifecycle', () => {
  it('projects only the public service/card fields for a live top-plan business', async () => {
    const { supplier } = fixture('Harbour', {
      supplier: {
        email: 'private@example.invalid',
        ownerEmail: 'private@example.invalid',
        basePostcode: 'CF10 1AA',
        stripeCustomerId: 'stripe-private',
        adminNotes: 'private',
        averageRating: 4.5,
        reviewCount: 6,
        profilePhotoUrl: '/api/photos/public-photo',
      },
      pkg: { wholesalePrice: 12345, moderationNotes: 'private', stripePriceId: 'private' },
    });
    const [placement] = await homepagePlacements({ dbUnified, now });
    expect(placement).toEqual({
      id: supplier.id,
      name: supplier.name,
      category: 'Plumbing',
      location: 'Cardiff',
      description_short: 'Local heating and plumbing services.',
      averageRating: 4.5,
      reviewCount: 6,
      profilePhotoUrl: '/api/photos/public-photo',
      approved: true,
      canRequestQuote: true,
      publicProfilePath: expect.stringMatching(/^\/supplier\/harbour-plumbing--[0-9a-f]{16}$/),
      promotedService: { id: 'service-Harbour', title: 'Boiler maintenance' },
    });
    expect(JSON.stringify(placement)).not.toMatch(
      /private|ownerUserId|subscriptionTier|stripe|basePostcode/i
    );
    expect(dbUnified.find).toHaveBeenCalledWith(
      'subscriptions',
      { userId: 'owner-Harbour', status: { $ne: 'canceled' } },
      { throwOnError: true }
    );
  });

  it.each([
    ['Professional rather than Plus', { subscription: { plan: 'pro' } }],
    ['free entitlement', { subscription: { plan: 'free' } }],
    ['expired active subscription', { subscription: { currentPeriodEnd: past } }],
    ['past-due subscription', { subscription: { status: 'past_due' } }],
    [
      'expired trial',
      { subscription: { status: 'trialing', currentPeriodEnd: past, trialEnd: past } },
    ],
    ['canceled subscription', { subscription: { status: 'canceled' } }],
    [
      'canceled subscription with stale paid-tier shadow',
      {
        supplier: { isPro: true, subscriptionTier: 'pro_plus', proExpiresAt: future },
        subscription: { status: 'canceled' },
      },
    ],
    ['untrusted raw tier', { supplier: { subscriptionTier: 'pro_plus' }, subscription: null }],
    [
      'untrusted mirrored entitlement without a subscription or grant',
      {
        supplier: { isPro: true, subscriptionTier: 'pro_plus', proExpiresAt: future },
        subscription: null,
      },
    ],
    [
      'expired admin grant',
      {
        supplier: buildSupplierProGrantUpdate({
          tier: 'pro_plus',
          expiresAt: past,
          grantedBy: 'admin',
        }),
        subscription: null,
      },
    ],
    [
      'malformed expiry',
      {
        supplier: buildSupplierProGrantUpdate({
          tier: 'pro_plus',
          expiresAt: 'invalid',
          grantedBy: 'admin',
        }),
        subscription: null,
      },
    ],
    [
      'standard Professional grant with stale Plus billing shadow',
      {
        supplier: {
          ...buildSupplierProGrantUpdate({ tier: 'pro', expiresAt: future, grantedBy: 'admin' }),
          subscriptionTier: 'pro_plus',
        },
        subscription: null,
      },
    ],
    [
      'canceled grant retaining a stale Plus flag',
      {
        supplier: {
          isPro: true,
          subscriptionTier: 'pro_plus',
          subscription: { tier: 'pro_plus', status: 'cancelled' },
        },
        subscription: null,
      },
    ],
    [
      'malformed nested Plus shadow after cancellation',
      {
        supplier: { isPro: true, subscription: { tier: 'pro_plus', status: 'active' } },
        subscription: { status: 'canceled' },
      },
    ],
    [
      'unattributed lifetime grant',
      {
        supplier: buildSupplierProGrantUpdate({ tier: 'pro_plus' }),
        subscription: null,
      },
    ],
    [
      'grant with mismatched recorded expirations',
      {
        supplier: {
          ...buildSupplierProGrantUpdate({
            tier: 'pro_plus',
            expiresAt: future,
            grantedBy: 'admin',
          }),
          proExpiresAt: null,
        },
        subscription: null,
      },
    ],
    [
      'stale grant shadow with non-live subscription',
      {
        supplier: { isPro: true, proExpiresAt: future, subscriptionTier: 'pro_plus' },
        subscription: { status: 'past_due' },
      },
    ],
    ['orphan profile', { owner: null }],
    ['non-trade account', { owner: { role: 'customer' } }],
    ['banned owner', { owner: { banned: true } }],
    ['suspended owner', { owner: { suspended: true } }],
    ['deleted owner', { owner: { deletedAt: past } }],
    ['test owner', { owner: { isTest: true } }],
    ['unapproved profile', { supplier: { approved: false } }],
    ['paused profile', { supplier: { paused: true } }],
    ['test profile', { supplier: { isTest: true } }],
    ['test-discovery marker', { supplier: { name: 'Demo Test Plumbing' } }],
    ['non-trade category', { supplier: { category: 'Wedding Venue' } }],
    [
      'unclaimed supplier-bot profile',
      {
        supplier: {
          ownershipStatus: 'unclaimed',
          acquisition: { source: 'supplier_bot', publicationScope: 'public_unclaimed' },
        },
      },
    ],
    ['no public service', { pkg: null }],
    ['unapproved service', { pkg: { approved: false } }],
    ['paused service', { pkg: { paused: true } }],
    ['archived service', { pkg: { archivedAt: past } }],
    ['test service', { pkg: { isTest: true } }],
    ['invalid internal service-link id', { pkg: { id: '../external' } }],
  ])('refuses %s', async (_reason, overrides) => {
    fixture('Hidden', overrides);
    await expect(homepagePlacements({ dbUnified, now })).resolves.toEqual([]);
  });

  it('honours a valid trial and a confirmed current admin-granted Plus entitlement', async () => {
    fixture('Trial', {
      subscription: { status: 'trialing', currentPeriodEnd: past, trialEnd: future },
    });
    fixture('Granted', {
      supplier: buildSupplierProGrantUpdate({
        tier: 'pro_plus',
        expiresAt: future,
        grantedBy: 'authorised-admin',
      }),
      subscription: null,
    });
    expect((await homepagePlacements({ dbUnified, now })).map(item => item.id)).toEqual([
      'supplier-Granted',
      'supplier-Trial',
    ]);
  });

  it('honours an intentionally recorded lifetime admin grant with provenance', async () => {
    fixture('Lifetime', {
      supplier: buildSupplierProGrantUpdate({ tier: 'pro_plus', grantedBy: 'admin' }),
      subscription: null,
    });
    expect((await homepagePlacements({ dbUnified, now })).map(item => item.id)).toEqual([
      'supplier-Lifetime',
    ]);
  });

  it('rotates at most three distinct businesses, not three services from one business', async () => {
    for (const key of ['Alder', 'Birch', 'Cedar', 'Elm']) {
      fixture(key);
    }
    const multiple = fixture('Alder-secondary', {
      supplier: { ownerUserId: 'owner-Alder' },
      subscription: null,
    });
    records.packages.push({ ...multiple.pkg, id: 'second-service' });
    const hour = 60 * 60 * 1000;
    const start = Math.floor(now / hour / 4) * 4 * hour;
    const result = [];
    for (let offset = 0; offset < 4; offset++) {
      const placements = await homepagePlacements({ dbUnified, now: start + offset * hour });
      expect(placements).toHaveLength(3);
      expect(new Set(placements.map(item => item.id)).size).toBe(3);
      result.push(...placements.map(item => item.id));
    }
    expect(result).toHaveLength(12);
    for (const key of ['Alder', 'Birch', 'Cedar', 'Elm']) {
      expect(result.filter(id => id === `supplier-${key}`)).toHaveLength(3);
    }
  });

  it('does not perform per-owner entitlement lookups for unrelated free listings', async () => {
    fixture('Alder', { subscription: { plan: 'free' } });
    fixture('Birch', { subscription: { plan: 'pro' } });
    fixture('Cedar');
    const result = await homepagePlacements({ dbUnified, now });
    expect(result.map(item => item.id)).toEqual(['supplier-Cedar']);
    const ownerChecks = dbUnified.find.mock.calls.filter(
      ([collection, filter]) => collection === 'subscriptions' && filter.userId
    );
    expect(ownerChecks.map(([, filter]) => filter.userId)).toEqual(['owner-Cedar']);
  });
});

describe('public homepage route', () => {
  const app = () => {
    const server = express();
    server.use(
      '/api/v1/public/homepage-featured',
      createHomepageFeaturedRouter({ dbUnified, logger: { warn: jest.fn() } })
    );
    return server;
  };

  it('serves an ordinary guest a fresh public projection without authentication or billing data', async () => {
    fixture('Harbour');
    const response = await request(app()).get('/api/v1/public/homepage-featured').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.items.map(item => item.id)).toEqual(['supplier-Harbour']);
    expect(response.body.items[0]).not.toHaveProperty('ownerUserId');
  });

  it('does not expose a stale supplier grant when the authoritative subscription read fails', async () => {
    fixture('Harbour', {
      supplier: buildSupplierProGrantUpdate({
        tier: 'pro_plus',
        expiresAt: future,
        grantedBy: 'admin',
      }),
      subscription: null,
    });
    dbUnified.find.mockImplementation(async (collection, filter) => {
      if (collection === 'subscriptions' && filter.userId) {
        throw Error('private storage failure');
      }
      return records[collection].filter(row => matches(row, filter));
    });
    const response = await request(app()).get('/api/v1/public/homepage-featured').expect(503);
    expect(response.body).toEqual({ items: [] });
    expect(response.headers['cache-control']).toBe('no-store');
  });
});
