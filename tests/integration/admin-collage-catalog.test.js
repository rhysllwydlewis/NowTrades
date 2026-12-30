'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const express = require('express');

let mockDirectory;
jest.mock('../../services/homepageCollageCatalog', () => {
  const actual = jest.requireActual('../../services/homepageCollageCatalog');
  return { ...actual, listCollageMedia: () => actual.listCollageMedia(mockDirectory) };
});
jest.mock('../../services/homepageCollageUpload', () => {
  const actual = jest.requireActual('../../services/homepageCollageUpload');
  // Use the real Multer settings, extension/MIME matching, persistence and cleanup,
  // but never point the test at the application's upload directory.
  return {
    createCollageUpload: () => (req, res, next) =>
      actual.createCollageUpload(mockDirectory)(req, res, next),
  };
});
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, _res, next) => {
    req.user = { id: 'fixture-admin', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../middleware/audit', () => ({
  auditLog: jest.fn(),
  auditMiddleware: () => (_req, _res, next) => next(),
  AUDIT_ACTIONS: {},
}));
jest.mock('../../db-unified', () => ({
  read: async name => (['settings', 'content'].includes(name) ? {} : []),
  getDatabaseStatus: async () => ({ initialized: true, type: 'postgresql' }),
  getDatabaseType: () => 'local',
}));
jest.mock('../../utils/pexels-service', () => ({
  getPexelsService: () => ({ isConfigured: () => false, getMetrics: () => ({}) }),
}));

const app = express();
app.use('/admin', require('../../routes/admin'));
app.use('/management', require('../../routes/admin-management'));
app.use((error, _req, res, _next) =>
  res.status(error.status || 500).json({ error: error.message })
);
const media = '/admin/homepage/collage-media';

beforeEach(async () => {
  mockDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-admin-collage-test-'));
});
afterEach(async () => {
  await fs.rm(mockDirectory, { recursive: true, force: true });
});

test('an uploaded batch appears in the actual media list and management overview, with stable URLs and IDs', async () => {
  const posted = await request(app)
    .post(media)
    .attach('media', Buffer.from([0, 65, 128, 255]), {
      filename: 'work.MP4',
      contentType: 'video/mp4',
    })
    .attach('media', Buffer.from([1, 2, 3, 4, 5]), {
      filename: 'detail.JPG',
      contentType: 'image/jpeg',
    })
    .expect(200);
  expect(posted.body.media.map(row => row.type)).toEqual(['video', 'photo']);
  const indexed = (await request(app).get(media).expect(200)).body.media;
  expect(indexed).toHaveLength(2);
  for (const row of posted.body.media) {
    expect(indexed).toContainEqual(
      expect.objectContaining({
        id: row.id,
        filename: row.filename,
        url: row.url,
        type: row.type,
        size: row.size,
      })
    );
  }
  const overview = await request(app).get('/management/overview').expect(200);
  expect(overview.body.overview.media.homepageCollage).toEqual({ total: 2, photos: 1, videos: 1 });
});

test('repeated filenames do not replace previously accepted uploads', async () => {
  const same = req =>
    req.attach('media', Buffer.from('video fixture'), {
      filename: 'demo.mov',
      contentType: 'video/quicktime',
    });
  const first = await same(request(app).post(media)).expect(200);
  const second = await same(request(app).post(media)).expect(200);
  expect(second.body.media[0].id).not.toBe(first.body.media[0].id);
  expect((await request(app).get(media).expect(200)).body.media).toHaveLength(2);
});

test('an unsupported file rejects the whole batch instead of reporting a hidden success', async () => {
  await request(app)
    .post(media)
    .attach('media', Buffer.from('accepted'), { filename: 'fixture.png', contentType: 'image/png' })
    .attach('media', Buffer.from('not supported'), {
      filename: 'fixture.avi',
      contentType: 'video/x-msvideo',
    })
    .expect(400)
    .expect(({ body }) => expect(body.error).toContain('WebM'));
  expect((await request(app).get(media).expect(200)).body.media).toEqual([]);
  expect(await fs.readdir(mockDirectory)).toEqual([]);
});

test('an unreadable catalogue is not reported as zero media in either admin screen', async () => {
  const notDirectory = path.join(mockDirectory, 'not-a-directory');
  await fs.writeFile(notDirectory, 'synthetic fixture');
  const original = mockDirectory;
  try {
    mockDirectory = notDirectory;
    await request(app).get(media).expect(500);
    const report = (await request(app).get('/management/overview').expect(200)).body.overview;
    expect(report.media.homepageCollage).toBeNull();
    expect(report.media.supplierPhotos.total).toBe(0);
    expect(report.recommendations).toContainEqual(
      expect.objectContaining({
        id: 'homepage-media-unavailable',
        surface: 'media',
        severity: 'warning',
      })
    );
    const { JSDOM } = require('jsdom');
    const { Script } = require('node:vm');
    const dom = new JSDOM(
      '<main id="adminManagementOverview" data-management-surface="media"></main>',
      {
        runScripts: 'outside-only',
        url: 'https://fixture.invalid/admin-media',
      }
    );
    try {
      dom.window.AdminShared = { api: async () => ({ overview: report }) };
      const js = await fs.readFile(
        path.join(__dirname, '../../public/assets/js/pages/admin-management-overhaul.js'),
        'utf8'
      );
      new Script(js).runInContext(dom.getInternalVMContext());
      await new Promise(resolve => setImmediate(resolve));
      const document = dom.window.document;
      const cards = Array.from(
        document.querySelectorAll('.admin-ops-stat'),
        node => node.textContent
      );
      expect(cards).toContainEqual(expect.stringMatching(/Unavailable\s+Homepage uploads/));
      expect(cards).toContainEqual(expect.stringContaining('Pexels API configuration'));
      expect(document.body.textContent).not.toContain('null uploaded videos');
    } finally {
      dom.window.close();
    }
  } finally {
    mockDirectory = original;
  }
});
