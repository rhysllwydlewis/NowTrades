'use strict';
jest.mock('../../db-unified', () => ({
  read: jest.fn(),
  findOne: jest.fn(),
  insertOne: jest.fn(),
  withTransaction: jest.fn(work => work()),
}));
jest.mock('../../services/homepageCollageCatalog', () => ({
  ...jest.requireActual('../../services/homepageCollageCatalog'),
  listCollageMedia: jest.fn(),
}));
const db = require('../../db-unified');
const { listCollageMedia } = require('../../services/homepageCollageCatalog');
const {
  retireUpload,
  verifyNewAssignments,
  listAvailableUploads,
} = require('../../services/homepageMediaIntegrity.service');
const file = 'café fixture.jpg',
  url = '/uploads/homepage-collage/caf%C3%A9%20fixture.jpg?revision=3';
let rows;
beforeEach(() => {
  jest.clearAllMocks();
  rows = {
    settings: {},
    content: {},
    categories: [],
    homepage_media_retirements: [],
    audit_logs: [],
  };
  db.read.mockImplementation(async key => structuredClone(rows[key]));
  db.findOne.mockImplementation(async (key, filter) =>
    rows[key].find(r => Object.entries(filter).every(([k, v]) => r[k] === v))
  );
  db.insertOne.mockImplementation(async (key, row) => {
    rows[key].push({ ...row });
    return row;
  });
  listCollageMedia.mockResolvedValue([{ filename: file }]);
});
test.each(['v1', 'v2', 'v3'])(
  'retains an upload used by %s even when the browser missed the assignment',
  async version => {
    rows.settings.homepageManager = {
      versions: {
        [version]: {
          settings: {
            mediaLibrary: {
              selectedUploads: [
                { id: 'hero', url: '/uploads/homepage-collage/other.png', thumbnailUrl: url },
              ],
              hero: { selectedMediaId: 'hero', order: ['hero'] },
            },
          },
        },
      },
    };
    await expect(retireUpload(file, { id: 'staff' })).rejects.toMatchObject({ status: 409 });
    expect(db.insertOne).not.toHaveBeenCalled();
  }
);
test.each(['legacy', 'content', 'category', 'uncertain'])('retains a %s reference', async kind => {
  if (kind === 'legacy') {
    rows.settings.collageWidget = { uploadGallery: [url] };
  }
  if (kind === 'content') {
    rows.content.homepage = { heroImage: url };
  }
  if (kind === 'category') {
    rows.categories = [{ heroImage: url }];
  }
  if (kind === 'uncertain') {
    rows.settings.mediaLibrary = { hero: { selectedMediaId: 'unresolved' } };
  }
  await expect(retireUpload(file, { id: 'staff' })).rejects.toMatchObject({ status: 409 });
});
test('an unassigned catalog entry can be archived only once; stale submissions cannot reassign it', async () => {
  await expect(retireUpload(file, { id: 'staff' })).resolves.toMatchObject({
    archived: true,
    alreadyArchived: false,
  });
  await expect(retireUpload(file, { id: 'staff' })).resolves.toMatchObject({
    archived: true,
    alreadyArchived: true,
  });
  expect(rows.audit_logs).toHaveLength(1);
  await expect(listAvailableUploads()).resolves.toEqual([]);
  await expect(
    verifyNewAssignments(new Set(), { collageWidget: { uploadGallery: [url] } })
  ).rejects.toMatchObject({ status: 409 });
  expect(await listCollageMedia()).toEqual([{ filename: file }]); // No file removed.
});
test('an unreadable authority never permits archival', async () => {
  db.read.mockImplementation(async key => (key === 'categories' ? null : rows[key]));
  await expect(retireUpload(file, { id: 'staff' })).rejects.toMatchObject({ status: 503 });
  expect(db.insertOne).not.toHaveBeenCalled();
});
