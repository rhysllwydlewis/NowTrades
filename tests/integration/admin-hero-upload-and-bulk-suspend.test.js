/**
 * Two admin routes that take user input: the homepage hero upload (cropped and stored transactionally) and bulk suspend (the duration text turns into an end date).
 */

'use strict';

const request = require('supertest');
const express = require('express');
const sharp = require('sharp');

jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'admin-1', email: 'admin@example.com', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({
  csrfProtection: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/audit', () => ({
  auditLog: jest.fn().mockResolvedValue({ id: 'fixture-audit' }),
  auditMiddleware: () => (_req, _res, next) => next(),
  AUDIT_ACTIONS: { BULK_USERS_SUSPENDED: 'BULK_USERS_SUSPENDED' },
}));

const mockUpdateOne = jest.fn().mockResolvedValue(true);
const mockInsert = jest.fn(async photo => ({ acknowledged: true, insertedId: photo._id }));
const mockWrite = jest.fn(async () => true);
const mockRead = jest.fn(async name => (name === 'users' ? [{ id: 'u1' }, { id: 'u2' }] : {}));
jest.mock('../../db', () => ({
  getDb: jest.fn(async () => ({ collection: () => ({ insertOne: mockInsert }) })),
}));
jest.mock('../../db-unified', () => ({
  withTransaction: jest.fn(work => work()),
  count: jest.fn(async () => 0),
  read: (...args) => mockRead(...args),
  write: (...args) => mockWrite(...args),
  updateOne: (...args) => mockUpdateOne(...args),
  findWithOptions: jest.fn(async () => []),
  getDatabaseType: jest.fn(() => 'local'),
}));

const adminRoutes = require('../../routes/admin');

const app = express();
app.use(express.json());
app.use('/api/admin', adminRoutes);

describe('POST /api/admin/homepage/hero-image', () => {
  test('stores and records the cropped image with a stable public photo URL', async () => {
    const png = await sharp({
      create: { width: 40, height: 30, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer();

    const res = await request(app)
      .post('/api/admin/homepage/hero-image')
      .attach('image', png, { filename: 'hero.png', contentType: 'image/png' });

    expect(res.status).toBe(200);
    const photo = mockInsert.mock.calls.at(-1)[0];
    expect(res.body.imageUrl).toBe(`/api/photos/${photo.id}`);
    expect(res.body.filename).toBe(`${photo.id}.jpg`);
    expect(photo.mimeType).toBe('image/jpeg');
    const meta = await sharp(Buffer.from(photo.data, 'base64')).metadata();
    expect(meta.width).toBe(1920);
    expect(meta.height).toBe(1080);
    expect(mockWrite).toHaveBeenLastCalledWith('content', {
      homepage: expect.objectContaining({ heroImage: res.body.imageUrl }),
    });
  });

  test('invalid content leaves the previous image untouched', async () => {
    mockInsert.mockClear();
    mockWrite.mockClear();
    const res = await request(app)
      .post('/api/admin/homepage/hero-image')
      .attach('image', Buffer.from('not an image'), {
        filename: 'hero.png',
        contentType: 'image/png',
      });
    expect(res.status).toBe(400);
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  test('editing homepage words preserves the uploaded image and legacy URL', async () => {
    for (const heroImage of ['/api/photos/photo_fixture', '/uploads/hero/legacy.jpg']) {
      mockRead.mockResolvedValueOnce({
        homepage: { heroImage, heroImageUpdatedAt: 'fixture-date' },
      });
      const res = await request(app)
        .put('/api/admin/content/homepage')
        .send({ title: 'Find local trades', subtitle: 'Search', ctaText: 'Get started' });
      expect(res.status).toBe(200);
      expect(res.body.content.heroImage).toBe(heroImage);
      expect(res.body.content.heroImageUpdatedAt).toBe('fixture-date');
    }
  });

  test('an empty homepage gets the current NowTrades default copy', async () => {
    mockRead.mockResolvedValueOnce({});
    const defaults = {
      title: 'Find Local Trades, Now.',
      subtitle: 'Compare local tradespeople and request quotes.',
      ctaText: 'Find trades',
    };
    const get = await request(app).get('/api/admin/content/homepage');
    expect(get.status).toBe(200);
    expect(get.body).toMatchObject(defaults);
    mockRead.mockResolvedValueOnce({});
    const put = await request(app).put('/api/admin/content/homepage').send({});
    expect(put.status).toBe(200);
    expect(put.body.content).toMatchObject(defaults);
  });

  test('refuses a request with no image', async () => {
    const res = await request(app).post('/api/admin/homepage/hero-image');
    expect(res.status).toBe(400);
  });
});

describe('POST /api/admin/users/bulk-suspend duration', () => {
  beforeEach(() => mockUpdateOne.mockClear());

  const suspendedUntil = async duration => {
    const before = Date.now();
    const res = await request(app)
      .post('/api/admin/users/bulk-suspend')
      .send({ userIds: ['u1'], duration });
    expect(res.status).toBe(200);
    const update = mockUpdateOne.mock.calls[0][2].$set;
    return { until: update.suspendedUntil, before };
  };

  test.each([
    ['1d', 86400000],
    ['2 days', 2 * 86400000],
    ['3h', 3 * 3600000],
    ['30m', 30 * 60000],
    ['1d 2h 30min', 86400000 + 2 * 3600000 + 30 * 60000],
  ])('reads %s', async (text, ms) => {
    const { until, before } = await suspendedUntil(text);
    const offset = new Date(until).getTime() - before;
    expect(offset).toBeGreaterThanOrEqual(ms);
    expect(offset).toBeLessThan(ms + 5000);
  });

  test('no duration means suspended until someone lifts it', async () => {
    const res = await request(app)
      .post('/api/admin/users/bulk-suspend')
      .send({ userIds: ['u1'] });
    expect(res.status).toBe(200);
    expect(mockUpdateOne.mock.calls[0][2].$set.suspendedUntil).toBeNull();
  });

  test('unrecognized duration is rejected instead of silently expiring immediately', async () => {
    await request(app)
      .post('/api/admin/users/bulk-suspend')
      .send({ userIds: ['u1'], duration: 'soon' })
      .expect(400);
    expect(mockUpdateOne).not.toHaveBeenCalled();
  });
});
