'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');

function loadMarketplaceHandlers(source) {
  const callbacks = new Map();
  const router = {};
  for (const method of ['post', 'put', 'get', 'delete']) {
    router[method] = (path, ...handlers) => callbacks.set(`${method} ${path}`, handlers.at(-1));
  }
  const stubs = {
    express: { Router: () => router },
    '../services/marketplaceLifecycle.service': require('../services/marketplaceLifecycle.service'),
    '../middleware/audit': { auditLog: () => null },
    '../utils/geocoding': {
      geocodeLocation() {
        throw new Error('The category contract does not call a geocoding service');
      },
    },
    '../services/marketplaceListingLocation.service': { deriveListingCitySlug: () => null },
    '../utils/marketplaceCategories': require('../utils/marketplaceCategories'),
  };
  const module = { exports: {} };
  vm.runInNewContext(
    source,
    {
      module,
      require(name) {
        assert.ok(Object.hasOwn(stubs, name), `Unexpected Marketplace dependency: ${name}`);
        return stubs[name];
      },
    },
    { filename: 'routes/marketplace.js' }
  );
  return { callbacks, initialize: module.exports.initializeDependencies };
}

function createListingFixture() {
  const records = new Map();
  const writes = [];
  const unchanged = () => undefined;
  const deps = {
    authRequired: unchanged,
    requireVerifiedUser: unchanged,
    csrfProtection: unchanged,
    writeLimiter: unchanged,
    uid: prefix => `${prefix}_${records.size}`,
    logger: { info: unchanged, warn: unchanged, error: unchanged },
    sentry: { captureException: unchanged },
    dbUnified: {
      read(collection) {
        assert.equal(collection, 'marketplace_listings');
        return [...records.values()];
      },
      findOne(collection, filter) {
        assert.equal(collection, 'marketplace_listings');
        return records.get(filter.id) || null;
      },
      insertOne(collection, listing) {
        assert.equal(collection, 'marketplace_listings');
        writes.push('insert');
        records.set(listing.id, listing);
        return listing;
      },
      updateOne(collection, filter, update) {
        assert.equal(collection, 'marketplace_listings');
        const previous = records.get(filter.id);
        assert.equal(filter.userId, previous.userId);
        assert.equal(filter.updatedAt, previous.updatedAt);
        writes.push('update');
        records.set(filter.id, { ...previous, ...update.$set });
        return true;
      },
    },
  };
  return { records, writes, deps };
}

async function sendListingRequest(handler, { body, id }) {
  const req = { body, params: { id }, user: { id: 'fixture-owner', role: 'customer' } };
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  await handler(req, res);
  return res;
}

async function checkMarketplaceCategoryContract(source, keys) {
  const { callbacks, initialize } = loadMarketplaceHandlers(source);
  const { records, writes, deps } = createListingFixture();
  initialize(deps);
  const create = callbacks.get('post /listings');
  const update = callbacks.get('put /listings/:id');
  assert.equal(typeof create, 'function', 'Marketplace create handler must be registered');
  assert.equal(typeof update, 'function', 'Marketplace update handler must be registered');

  const writeListing = category =>
    sendListingRequest(create, {
      body: {
        title: 'Fixture workbench',
        description: 'Synthetic listing',
        price: 0,
        condition: 'good',
        category,
      },
    });
  const changeCategory = (id, category) => sendListingRequest(update, { id, body: { category } });

  // The production callbacks run over synthetic records; no database, provider or dependencies are needed in asset CI.
  const seed = await writeListing(keys[0]);
  assert.equal(seed.statusCode, 200, `Fixture listing create: ${JSON.stringify(seed.body)}`);
  const original = seed.body.listing.id;
  for (const key of keys) {
    const created = await writeListing(key);
    assert.equal(created.statusCode, 200, `${key} create accepts the category`);
    assert.equal(
      records.get(created.body.listing.id).category,
      key,
      `${key} create persists the category`
    );

    const updated = await changeCategory(original, key);
    assert.equal(updated.statusCode, 200, `${key} update accepts the category`);
    assert.equal(records.get(original).category, key, `${key} update persists the category`);
  }

  const existing = records.get(original).category;
  const count = writes.length;
  const retired = ['attire', 'decor', 'av-equipment', 'photography', 'party-supplies', 'florals'];
  const unknown = 'unknown-fixture-category';
  for (const invalid of [...retired, unknown]) {
    for (const result of [await writeListing(invalid), await changeCategory(original, invalid)]) {
      assert.equal(result.statusCode, 400, 'Unknown categories must be rejected');
      assert.equal(result.body.error, 'Invalid category');
    }
  }
  assert.equal(writes.length, count, 'Rejected requests must not write any records');
  assert.equal(
    records.get(original).category,
    existing,
    'Rejected update must leave its category unchanged'
  );
}

module.exports = { checkMarketplaceCategoryContract };
