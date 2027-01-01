'use strict';

const fs = require('node:fs/promises');
const { constants, createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const path = require('node:path');
const { inspectCollageDirectory } = require('../../services/homepageCollageCatalog');
const { referenceIndex, localFile } = require('../../services/homepageCollageReferences');

async function withRegularFile(file, expectedSize, callback) {
  const handle = await fs.open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== expectedSize) {
      throw new Error('Collage asset changed during verification.');
    }
    return await callback(handle);
  } finally {
    await handle.close();
  }
}

async function readDigest(file, expectedSize) {
  return withRegularFile(file, expectedSize, async handle => {
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      bytes += chunk.length;
      hash.update(chunk);
    }
    if (bytes !== expectedSize) {
      throw new Error('Collage asset changed during verification.');
    }
    return hash.digest('hex');
  });
}

async function buildInventory(directory, settings, { origin } = {}) {
  const { media, skipped } = await inspectCollageDirectory(directory);
  const { activeVersion, assignmentSha256, refs, issues } = referenceIndex(settings, origin);
  for (const filename of skipped) {
    issues.push({ kind: 'unclassified-entry', filename });
  }
  const assets = [];
  // Stable output is independent of filesystem birthtime and directory order.
  media.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
  for (const { id, filename, type, url, size } of media) {
    if (localFile(url, origin)?.filename !== filename) {
      issues.push({ kind: 'ambiguous-legacy-url', filename });
    }
    const sha256 = await readDigest(path.join(directory, filename), size);
    assets.push({
      id,
      filename,
      type,
      url,
      size,
      sha256,
      references: [...(refs.get(filename) || [])].sort(),
    });
    refs.delete(filename);
  }
  for (const [filename, locations] of refs) {
    issues.push({ kind: 'missing-file', filename, locations: [...locations].sort() });
  }
  return { version: 1, activeVersion, assignmentSha256, assets, issues };
}

// Paths are derived from the directory inventory, never from an untrusted manifest.
// A fresh directory and exclusive writes protect earlier archives and source files.
async function makeVerifiedCopy(source, settings, destinationParent, options) {
  const expected = await buildInventory(source, settings, options);
  if (expected.issues.length) {
    throw new Error(
      `Unresolved inventory: ${[...new Set(expected.issues.map(issue => issue.kind))].join(', ')}`
    );
  }
  const directory = await fs.mkdtemp(path.join(destinationParent, 'collage-copy-'));
  const objects = path.join(directory, 'objects');
  try {
    await fs.mkdir(objects, { mode: 0o700 });
    for (const { filename, size } of expected.assets) {
      await withRegularFile(path.join(source, filename), size, handle =>
        pipeline(
          handle.createReadStream({ autoClose: false }),
          createWriteStream(path.join(objects, filename), { flags: 'wx', mode: 0o600 })
        )
      );
    }
    // Read everything back from the destination before writing the completion manifest.
    const actual = await buildInventory(objects, settings, options);
    const sourceAfterCopy = await buildInventory(source, settings, options);
    if (!isDeepStrictEqual(expected, actual) || !isDeepStrictEqual(expected, sourceAfterCopy)) {
      throw new Error('Collage copy verification failed.');
    }
    await fs.writeFile(path.join(directory, 'manifest.json'), JSON.stringify(expected), {
      flag: 'wx',
      mode: 0o600,
    });
    return { directory, manifest: expected };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function verifyCopy(directory, settings, trustedManifest, options) {
  // The independently retained manifest, not an archive's self-reported hash, is authoritative.
  const stored = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
  const actual = await buildInventory(path.join(directory, 'objects'), settings, options);
  if (
    trustedManifest.issues.length ||
    !isDeepStrictEqual(stored, trustedManifest) ||
    !isDeepStrictEqual(actual, trustedManifest)
  ) {
    throw new Error('Collage archive does not match the trusted inventory.');
  }
}

module.exports = { buildInventory, makeVerifiedCopy, verifyCopy };
