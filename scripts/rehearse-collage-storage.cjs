'use strict';

// No database, account, real uploads, environment-supplied endpoints or provider SDK.
// This command creates and removes only its own disposable fixture directory.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { makeVerifiedCopy, verifyCopy } = require('./lib/collage-storage-proof.cjs');

async function run() {
  if (process.argv.length !== 2) {
    throw new Error('This rehearsal takes no arguments; it only handles generated fixtures.');
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nowtrades-collage-proof-'));
  try {
    const source = path.join(root, 'fixture-library');
    await fs.mkdir(source);
    const url = '/uploads/homepage-collage/';
    const settings = {
      collageWidget: { uploadGallery: [`${url}front.jpg`] },
      homepageManager: {
        activeVersion: 'v2',
        versions: {
          v2: {
            status: 'published',
            settings: {
              mediaLibrary: {
                mode: 'uploads',
                selectedUploads: [
                  {
                    id: 'fixed-film-id',
                    type: 'video',
                    url: `${url}film.mp4?v=1`,
                    assignedTargets: ['hero'],
                  },
                ],
                hero: { selectedMediaId: 'fixed-film-id', order: ['fixed-film-id'] },
              },
            },
          },
          v3: {
            status: 'draft',
            settings: { collageWidget: { uploadGallery: [`${url}detail.webp`] } },
          },
        },
      },
    };
    const configPath = path.join(root, 'synthetic-db-homepages.json');
    await fs.writeFile(configPath, JSON.stringify(settings));
    for (const [i, name] of ['front.jpg', 'film.mp4', 'detail.webp', 'unassigned.mov'].entries()) {
      // Opaque deterministic payloads exercise integrity, not codec playback.
      await fs.writeFile(path.join(source, name), Buffer.alloc(8_192 + i * 67, i + 1));
    }
    const backup = await makeVerifiedCopy(source, settings, root);
    const independentlyRetained = JSON.parse(JSON.stringify(backup.manifest));
    const restoredSettings = JSON.parse(await fs.readFile(configPath, 'utf8'));
    await verifyCopy(backup.directory, restoredSettings, independentlyRetained);
    const restored = await makeVerifiedCopy(
      path.join(backup.directory, 'objects'),
      restoredSettings,
      root
    );
    await verifyCopy(restored.directory, restoredSettings, independentlyRetained);
    const assets = independentlyRetained.assets;
    process.stdout.write(
      `${JSON.stringify({
        result: 'verified synthetic copy and fresh restore',
        files: assets.length,
        referenced: assets.filter(asset => asset.references.length).length,
        unassigned: assets.filter(asset => !asset.references.length).length,
        bytes: assets.reduce((total, asset) => total + asset.size, 0),
        providerContacted: false,
      })}\n`
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

run().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
