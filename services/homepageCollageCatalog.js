'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const COLLAGE_DIRECTORY = path.join(__dirname, '../public/uploads/homepage-collage');
const COLLAGE_URL = '/uploads/homepage-collage/';
const MIME_BY_EXTENSION = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
]);

function mimeFor(filename) {
  return MIME_BY_EXTENSION.get(path.extname(filename).toLowerCase());
}

function describeCollageAsset(filename, size, uploadedAt) {
  const mime = mimeFor(filename);
  if (!mime) {
    throw new Error('Unsupported homepage collage file format.');
  }
  return {
    id: `upload-${filename}`,
    filename,
    // Older saved galleries and the admin controls compare these URL strings verbatim.
    url: COLLAGE_URL + filename,
    type: mime.startsWith('video/') ? 'video' : 'photo',
    size,
    uploadedAt: uploadedAt.toISOString(),
  };
}

async function inspectCollageDirectory(directory, { allowMissing = false } = {}) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (allowMissing && error.code === 'ENOENT') {
      return { media: [], skipped: [] };
    }
    throw error;
  }
  const media = [];
  const skipped = [];
  for (const entry of entries) {
    if (entry.name === '.gitkeep' && entry.isFile()) {
      continue;
    }
    if (!entry.isFile() || !mimeFor(entry.name)) {
      skipped.push(entry.name);
      continue;
    }
    // Files can disappear between readdir and lstat during ordinary admin changes.
    const stat = await fs.lstat(path.join(directory, entry.name)).catch(error => {
      if (allowMissing && error.code === 'ENOENT') {
        return null;
      }
      throw error;
    });
    if (stat?.isFile()) {
      media.push(describeCollageAsset(entry.name, stat.size, stat.birthtime));
    } else if (stat) {
      skipped.push(entry.name);
    }
  }
  media.sort(
    (a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || a.filename.localeCompare(b.filename, 'en')
  );
  return { media, skipped: skipped.sort() };
}

async function listCollageMedia(directory = COLLAGE_DIRECTORY) {
  const { media } = await inspectCollageDirectory(directory, { allowMissing: true });
  return media;
}

module.exports = {
  COLLAGE_DIRECTORY,
  COLLAGE_URL,
  mimeFor,
  describeCollageAsset,
  inspectCollageDirectory,
  listCollageMedia,
};
