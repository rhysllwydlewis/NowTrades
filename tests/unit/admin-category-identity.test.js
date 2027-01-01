'use strict';

const adminRouter = require('../../routes/admin-config');
const publicRouter = require('../../routes/categories');
const express = require('express');
const request = require('supertest');

function fixture(category = { id: 'fixture', name: 'Fixture', slug: 'fixture', visible: true }) {
  const rows = {
    categories: [category],
    suppliers: [],
    packages: [],
  };
  const db = {
    read: jest.fn(collection => Promise.resolve(rows[collection])),
    findOne: jest.fn((collection, where) =>
      Promise.resolve(rows[collection]?.find(row => row.id === where.id) || null)
    ),
    updateOne: jest.fn((collection, where, update) => {
      const row = rows[collection]?.find(entry => entry.id === where.id);
      if (!row) {
        return Promise.resolve(false);
      }
      Object.assign(row, update.$set);
      return Promise.resolve(true);
    }),
    deleteOne: jest.fn(),
    withTransaction: jest.fn(work => work()),
  };
  const pass = (_req, _res, next) => next();
  adminRouter.initializeDependencies({
    dbUnified: db,
    photoUpload: {},
    authRequired: pass,
    roleRequired: () => pass,
    csrfProtection: pass,
    uploadValidation: {},
    uid: () => 'fixture',
    logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
  });
  publicRouter.initializeDependencies({ dbUnified: db });
  const app = express()
    .use(express.json())
    .use('/admin', adminRouter)
    .use('/categories', publicRouter);
  return {
    db,
    rows,
    edit: body => request(app).put('/admin/categories/fixture').send(body),
    retire: () => request(app).delete('/admin/categories/fixture'),
    visibility: visible =>
      request(app).put('/admin/categories/fixture/visibility').send({ visible }),
    publicCategory: () => request(app).get(`/categories/${category.slug}`),
  };
}

test('the permanent category slug cannot change, even with no visible references', async () => {
  const f = fixture();
  await f.edit({ slug: 'another-slug' }).expect(409);
  expect(f.rows.categories[0].slug).toBe('fixture');
  expect(f.db.updateOne).not.toHaveBeenCalled();
});

test('a rename may not map a canonical category to another trade', async () => {
  const f = fixture({ id: 'fixture', name: 'Plumbing', slug: 'plumbing' });
  await f.edit({ name: 'Electrical' }).expect(409);
  expect(f.db.updateOne).not.toHaveBeenCalled();
});

test.each(['supplier', 'service'])('a category name used by a %s cannot be renamed', async kind => {
  const f = fixture();
  if (kind === 'supplier') {
    f.rows.suppliers.push({ category: 'Fixture' });
  } else {
    f.rows.packages.push({ categories: ['fixture'] });
  }
  await f.edit({ name: 'Another fixture' }).expect(409);
  expect(f.rows.categories[0].name).toBe('Fixture');
  expect(f.db.updateOne).not.toHaveBeenCalled();
  expect(f.db.withTransaction).toHaveBeenCalledWith(expect.any(Function), {
    requireRollback: true,
    lockCollections: ['categories', 'suppliers', 'packages'],
  });
});

test('an unused noncanonical display name can change while its URL remains permanent', async () => {
  const f = fixture();
  await f.edit({ name: 'Another fixture' }).expect(200);
  const res = await f.publicCategory().expect(200);
  expect(res.body.category).toMatchObject({ slug: 'fixture', name: 'Another fixture' });
});

test('a missing reference authority refuses renaming without changing the record', async () => {
  const f = fixture();
  f.rows.packages = null;
  await f.edit({ name: 'Another fixture' }).expect(503);
  expect(f.db.updateOne).not.toHaveBeenCalled();
});

test('legacy deletion retires rather than deleting, preserving the URL and all linked services', async () => {
  const f = fixture();
  const linked = { id: 'service-fixture', categories: ['fixture'], approved: true };
  f.rows.packages.push(linked);
  const retired = await f.retire().expect(200);
  expect(retired.body).toMatchObject({
    retired: true,
    category: { visible: false, slug: 'fixture' },
  });
  expect(f.db.deleteOne).not.toHaveBeenCalled();
  const res = await f.publicCategory().expect(200);
  expect(res.body.category.visible).toBe(false);
  expect(res.body.packages).toEqual([linked]);
  await f.visibility(true).expect(200);
  expect((await f.publicCategory().expect(200)).body.category.visible).toBe(true);
});

test('an unapplied retirement or visibility change never reports success', async () => {
  const f = fixture();
  f.db.updateOne.mockResolvedValue(false);
  await f.retire().expect(503);
  await f.visibility(false).expect(503);
  expect(f.rows.categories[0].visible).toBe(true);
});

test('a legacy name/slug mismatch retains the existing name-first public catalogue filter', async () => {
  const { categoryHref } = require('../../public/assets/js/utils/category-link');
  const category = { id: 'fixture', name: 'Electrical', slug: 'plumbing' };
  const f = fixture(category);
  expect(categoryHref(category)).toBe('/suppliers?category=Electrical');
  await f.edit({ name: 'Plumbing' }).expect(409);
  expect(f.db.updateOne).not.toHaveBeenCalled();
  expect(categoryHref(category)).toBe('/suppliers?category=Electrical');
});

test.each([
  { category: 'Heating & Gas' },
  { categories: [{ slug: 'heating-gas' }] },
  { categoryName: 'Heating and Gas' },
])('recognised aliases cannot evade current reference checks: %j', async reference => {
  const f = fixture({ id: 'fixture', name: 'Heating and Gas', slug: 'heating-and-gas' });
  f.rows.suppliers.push(reference);
  await f.edit({ name: 'Heating & Gas' }).expect(409);
  expect(f.db.updateOne).not.toHaveBeenCalled();
});

test('unrelated custom values do not collide and a safe canonical alias retains its public filter', async () => {
  const f = fixture({ id: 'fixture', name: 'Heating and Gas', slug: 'heating-and-gas' });
  f.rows.packages.push({ category: 'Heating and Gas Appliances' });
  await f.edit({ name: 'Heating & Gas' }).expect(200);
  expect(f.rows.categories[0]).toMatchObject({ name: 'Heating & Gas', slug: 'heating-and-gas' });
});
