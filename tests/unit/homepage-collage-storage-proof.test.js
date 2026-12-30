'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const {
  listCollageMedia,
  inspectCollageDirectory,
} = require('../../services/homepageCollageCatalog');
const {
  buildInventory,
  makeVerifiedCopy,
  verifyCopy,
} = require('../../scripts/lib/collage-storage-proof.cjs');

const prefix = '/uploads/homepage-collage/';
const origin = 'https://staging.example.invalid';
const files = {
  'café front.jpg': Buffer.from('photo fixture'),
  'film.MP4': Buffer.from([0, 64, 129, 255, 44, 77, 123]),
  'draft.webp': Buffer.from('draft photo fixture'),
  'spare.mov': Buffer.from('unassigned video fixture'),
};
const settings = {
  collageWidget: { uploadGallery: [`${prefix}caf%C3%A9%20front.jpg?rev=7`] },
  homepageManager: {
    activeVersion: 'v2',
    versions: {
      v1: {
        status: 'preview',
        settings: { collageWidget: { uploadGallery: [`${prefix}film.MP4`] } },
      },
      v2: {
        status: 'published',
        settings: {
          mediaLibrary: {
            mode: 'uploads',
            selectedUploads: [
              {
                id: 'saved-film',
                type: 'video',
                url: `${prefix}film.MP4?rev=7`,
                thumbnailUrl: `${prefix}draft.webp`,
                assignedTargets: ['hero'],
              },
            ],
            hero: { selectedMediaId: 'saved-film', order: ['saved-film'] },
          },
        },
      },
      v3: {
        status: 'draft',
        settings: { collageWidget: { uploadGallery: [`${prefix}draft.webp#preview`] } },
      },
    },
  },
};
let root;
let source;
let archives;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-collage-catalog-test-'));
  source = path.join(root, 'source');
  archives = path.join(root, 'archives');
  await Promise.all([fs.mkdir(source), fs.mkdir(archives)]);
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(source, name), content);
  }
  await fs.writeFile(path.join(source, '.gitkeep'), '');
});
afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

test('admin listing tolerates absent initial directory, while migration requires a real source', async () => {
  const missing = path.join(root, 'missing');
  await expect(listCollageMedia(missing)).resolves.toEqual([]);
  await expect(inspectCollageDirectory(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(listCollageMedia(path.join(source, 'draft.webp'))).rejects.toMatchObject({
    code: 'ENOTDIR',
  });
});

test('shared catalogue retains generated IDs, file type and exact legacy URL spellings', async () => {
  const rows = await listCollageMedia(source);
  expect(rows).toHaveLength(4);
  expect(rows.find(row => row.type === 'video' && row.filename === 'film.MP4')).toEqual({
    id: 'upload-film.MP4',
    type: 'video',
    url: `${prefix}film.MP4`,
    size: files['film.MP4'].length,
    filename: 'film.MP4',
    uploadedAt: expect.any(String),
  });
  expect(rows.find(row => row.filename === 'café front.jpg').url).toBe(`${prefix}café front.jpg`);
  const inserted = rows.map(row => row.uploadedAt);
  expect(inserted).toEqual([...inserted].sort().reverse());
});

test('all version slots, legacy URL aliases, a poster and saved hero IDs resolve without altering settings', async () => {
  const baseline = JSON.stringify(settings);
  const result = await buildInventory(source, settings);
  expect(result.issues).toEqual([]);
  expect(result.activeVersion).toBe('v2');
  const film = result.assets.find(asset => asset.filename === 'film.MP4');
  expect(film.references).toEqual(
    expect.arrayContaining([
      'v1.collageWidget.uploadGallery.0',
      'v2.mediaLibrary.selectedUploads.0.url',
      'v2.mediaLibrary.hero.selectedMediaId',
      'v2.mediaLibrary.hero.order.0',
    ])
  );
  expect(film.sha256).toBe(createHash('sha256').update(files['film.MP4']).digest('hex'));
  expect(result.assets.find(asset => asset.filename === 'draft.webp').references).toEqual(
    expect.arrayContaining([
      'v2.mediaLibrary.selectedUploads.0.thumbnailUrl',
      'v3.collageWidget.uploadGallery.0',
    ])
  );
  expect(result.assets.find(asset => asset.filename === 'spare.mov').references).toEqual([]);
  expect(JSON.stringify(result)).not.toContain('?rev=7');
  expect(JSON.stringify(settings)).toBe(baseline);
});

test('missing saved file and unclassified entries are not reported as a clean empty catalogue', async () => {
  await fs.unlink(path.join(source, 'draft.webp'));
  await fs.writeFile(path.join(source, 'historic.avi'), 'old media');
  await fs.mkdir(path.join(source, 'subdir'));
  const result = await buildInventory(source, settings);
  expect(result.issues).toEqual(
    expect.arrayContaining([
      { kind: 'unclassified-entry', filename: 'historic.avi' },
      { kind: 'unclassified-entry', filename: 'subdir' },
      {
        kind: 'missing-file',
        filename: 'draft.webp',
        locations: expect.arrayContaining(['v3.collageWidget.uploadGallery.0']),
      },
    ])
  );
  await expect(makeVerifiedCopy(source, settings, archives)).rejects.toThrow(
    'Unresolved inventory'
  );
  expect(await fs.readdir(archives)).toEqual([]);
});

test('only an explicitly known origin can resolve an absolute collage reference', async () => {
  const config = {
    collageWidget: { uploadGallery: [`${origin + prefix}film.MP4?token=never-log`] },
  };
  expect((await buildInventory(source, config)).issues).toEqual([
    { kind: 'unverified-origin', location: 'legacy.collageWidget.uploadGallery.0' },
  ]);
  const result = await buildInventory(source, config, { origin });
  expect(result.issues).toEqual([]);
  expect(JSON.stringify(result)).not.toContain('never-log');
});

test('missing and ambiguous stored playlist IDs block copying instead of guessing an asset', async () => {
  const config = structuredClone(settings);
  const lib = config.homepageManager.versions.v2.settings.mediaLibrary;
  lib.selectedUploads.push({ id: 'saved-film', url: `${prefix}spare.mov` });
  lib.hero.order.push('missing-id');
  const { issues } = await buildInventory(source, config);
  expect(issues).toEqual(
    expect.arrayContaining([
      { kind: 'ambiguous-media-id', location: 'v2.mediaLibrary.hero.selectedMediaId' },
      { kind: 'unresolved-media-id', location: 'v2.mediaLibrary.hero.order.1' },
    ])
  );
  await expect(makeVerifiedCopy(source, config, archives)).rejects.toThrow('Unresolved inventory');
});

test('verified archive can be reopened and independently restored, preserving bytes and offsets', async () => {
  const first = await makeVerifiedCopy(source, settings, archives);
  const trusted = JSON.parse(JSON.stringify(first.manifest));
  await fs.rename(source, path.join(root, 'offline-original'));
  const recoveredSettings = JSON.parse(JSON.stringify(settings));
  // Database engines may return JSON object keys in a different order; array order remains meaningful.
  const slot = recoveredSettings.homepageManager.versions.v2.settings.mediaLibrary;
  slot.selectedUploads[0] = Object.fromEntries(Object.entries(slot.selectedUploads[0]).reverse());
  await verifyCopy(first.directory, recoveredSettings, trusted);
  const second = await makeVerifiedCopy(
    path.join(first.directory, 'objects'),
    recoveredSettings,
    archives
  );
  expect(second.directory).not.toBe(first.directory);
  await verifyCopy(second.directory, recoveredSettings, trusted);
  const handle = await fs.open(path.join(second.directory, 'objects', 'film.MP4'));
  try {
    const portion = Buffer.alloc(3);
    const { bytesRead } = await handle.read(portion, 0, portion.length, 2);
    expect(bytesRead).toBe(3);
    expect(portion).toEqual(files['film.MP4'].subarray(2, 5));
  } finally {
    await handle.close();
  }
  expect(await fs.readFile(path.join(second.directory, 'objects', 'spare.mov'))).toEqual(
    files['spare.mov']
  );
});

test('a changed ID or saved URL is visible even when it still resolves to exactly the same bytes', async () => {
  const ready = await makeVerifiedCopy(source, settings, archives);
  const config = structuredClone(settings);
  const lib = config.homepageManager.versions.v2.settings.mediaLibrary;
  lib.hero.selectedMediaId = 'different-id';
  lib.hero.order = ['different-id'];
  lib.selectedUploads[0].id = 'different-id';
  await expect(verifyCopy(ready.directory, config, ready.manifest)).rejects.toThrow(
    'trusted inventory'
  );
  config.homepageManager = settings.homepageManager;
  config.collageWidget.uploadGallery = [`${prefix}caf%C3%A9%20front.jpg?rev=8`];
  await expect(verifyCopy(ready.directory, config, ready.manifest)).rejects.toThrow(
    'trusted inventory'
  );
});

test('same-length corrupted bytes, missing objects and a changed manifest fail independent verification', async () => {
  const ready = await makeVerifiedCopy(source, settings, archives);
  const film = path.join(ready.directory, 'objects', 'film.MP4');
  await fs.writeFile(film, Buffer.alloc(files['film.MP4'].length, 42));
  await expect(verifyCopy(ready.directory, settings, ready.manifest)).rejects.toThrow(
    'trusted inventory'
  );
  await fs.unlink(film);
  await expect(verifyCopy(ready.directory, settings, ready.manifest)).rejects.toThrow(
    'trusted inventory'
  );
  await fs.writeFile(film, files['film.MP4']);
  await fs.writeFile(path.join(ready.directory, 'manifest.json'), '{}');
  await expect(verifyCopy(ready.directory, settings, ready.manifest)).rejects.toThrow(
    'trusted inventory'
  );
});

test('an interrupted new copy leaves the last verified copy intact and retryable', async () => {
  const ready = await makeVerifiedCopy(source, settings, archives);
  jest.spyOn(fs, 'writeFile').mockRejectedValueOnce(new Error('temporary disk error'));
  await expect(makeVerifiedCopy(source, settings, archives)).rejects.toThrow(
    'temporary disk error'
  );
  expect(await fs.readdir(archives)).toEqual([path.basename(ready.directory)]);
  await verifyCopy(ready.directory, settings, ready.manifest);
  const retry = await makeVerifiedCopy(source, settings, archives);
  expect(retry.manifest).toEqual(ready.manifest);
});

test('legacy filenames whose public URL cannot round-trip require reconciliation, not a silent rewrite', async () => {
  await fs.writeFile(path.join(source, 'film%20part.mov'), 'fixture');
  expect((await buildInventory(source, settings)).issues).toContainEqual({
    kind: 'ambiguous-legacy-url',
    filename: 'film%20part.mov',
  });
  await expect(makeVerifiedCopy(source, settings, archives)).rejects.toThrow(
    'ambiguous-legacy-url'
  );
});
