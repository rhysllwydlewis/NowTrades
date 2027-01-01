'use strict';

const router = require('../../routes/admin-config');

function fixture() {
  const category = {
    id: 'a',
    name: 'Fixture',
    slug: 'fixture',
    heroImage: '/old.png',
    pexelsAttribution: 'Previous photo credit',
  };
  const db = {
    read: jest.fn(async () => [{ ...category }]),
    updateOne: jest.fn(async (_collection, _filter, update) => {
      Object.assign(category, update.$set);
      return true;
    }),
    findOne: jest.fn(async () => ({ ...category })),
    withTransaction: jest.fn(work => work()),
  };
  const image = { processAndSaveImage: jest.fn(async () => ({ optimized: '/synthetic.png' })) };
  router.initializeDependencies({
    dbUnified: db,
    photoUpload: image,
    authRequired: jest.fn(),
    roleRequired: jest.fn(),
    csrfProtection: jest.fn(),
    uploadValidation: {},
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    uid: jest.fn(),
  });
  const run = async (route, method, req) => {
    const def = router.stack.find(l => l.route?.path === route && l.route.methods[method]).route;
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await def.stack.at(-1).handle({ params: { id: 'a' }, ...req }, res);
    return res;
  };
  const upload = () =>
    run('/categories/:id/hero-image', 'post', {
      file: {
        buffer: Buffer.from('fixture'),
        originalname: 'example.png',
        mimetype: 'image/png',
        size: 7,
      },
    });
  const edit = () => run('/categories/:id', 'put', { body: { name: 'New name' } });
  return { db, image, category, upload, edit };
}

test('a processor failure does not change the existing photo or credit', async () => {
  const f = fixture();
  f.image.processAndSaveImage.mockRejectedValueOnce(new Error('Fixture processor failed'));
  const res = await f.upload();
  expect(res.status).toHaveBeenCalledWith(500);
  expect(f.db.updateOne).not.toHaveBeenCalled();
  expect(f.category.heroImage).toBe('/old.png');
});
test('a custom photo replaces URL and removes old provider attribution in the same update', async () => {
  const f = fixture(),
    res = await f.upload();
  expect(f.db.updateOne).toHaveBeenCalledWith(
    'categories',
    { id: 'a' },
    { $set: { heroImage: '/synthetic.png', pexelsAttribution: '' } },
    { requireCurrent: true }
  );
  expect(res.json).toHaveBeenCalledWith({
    ok: true,
    category: f.category,
    imageUrl: '/synthetic.png',
  });
});
test.each(['upload', 'edit'])('unapplied %s yields no success receipt', async operation => {
  const f = fixture();
  f.db.updateOne.mockResolvedValue(false);
  const res = await f[operation]();
  expect(res.status).toHaveBeenCalledWith(503);
  expect(res.json).not.toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  expect(f.category.pexelsAttribution).toBe('Previous photo credit');
});
test('a metadata edit with no photo fields preserves both saved image fields', async () => {
  const f = fixture();
  const res = await f.edit();
  expect(res.json).toHaveBeenCalledWith({
    ok: true,
    category: {
      id: 'a',
      name: 'New name',
      slug: 'fixture',
      heroImage: '/old.png',
      pexelsAttribution: 'Previous photo credit',
    },
  });
});
