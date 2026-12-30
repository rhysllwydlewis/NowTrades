'use strict';

const fs = require('node:fs/promises');
const { constants, createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const path = require('node:path');
const {
  COLLAGE_URL,
  inspectCollageDirectory,
  mimeFor,
} = require('../../services/homepageCollageCatalog');
const {
  buildHomepageManager,
  normaliseMediaLibrary,
  HOMEPAGE_VERSION_KEYS,
} = require('../../utils/homepage-manager');

// Resolve only local collage references. Do not fetch URLs, copy signed query strings,
// assume a similarly named remote path is ours, or follow names outside this namespace.
function localFile(value, origin) {
  let pathname;
  if (value.startsWith(COLLAGE_URL)) {
    [pathname] = value.split(/[?#]/, 1);
  } else if (/^(?:https?:)?\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value, origin || 'https://collage-fixture.invalid');
    } catch {
      return null;
    }
    if (!url.pathname.startsWith(COLLAGE_URL)) {
      return null;
    }
    if (!origin || url.origin !== origin) {
      return { issue: 'unverified-origin' };
    }
    pathname = url.pathname;
  } else {
    return null;
  }
  let filename;
  try {
    filename = decodeURIComponent(pathname.slice(COLLAGE_URL.length));
  } catch {
    return { issue: 'invalid-local-reference' };
  }
  if (!filename || filename.includes('/') || filename.includes('\\') || !mimeFor(filename)) {
    return { issue: 'invalid-local-reference' };
  }
  return { filename };
}

function collectPaths(value, location, record) {
  if (typeof value === 'string') {
    record(value, location);
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      collectPaths(child, `${location}.${key}`, record);
    }
  }
}

function reportHeroLinks(library, scope, record, issues) {
  const selected = [...library.selectedUploads, ...library.selectedPexels];
  const byId = new Map();
  for (const item of selected) {
    if (!byId.has(item.id)) {
      byId.set(item.id, new Set());
    }
    byId.get(item.id).add(item.url);
  }
  function resolve(id, field) {
    if (!id) {
      return;
    }
    const location = `${scope}.mediaLibrary.hero.${field}`;
    const urls = byId.get(id);
    if (urls?.size !== 1) {
      issues.push({ kind: urls ? 'ambiguous-media-id' : 'unresolved-media-id', location });
      return;
    }
    record(urls.values().next().value, location);
  }
  resolve(library.hero.selectedMediaId, 'selectedMediaId');
  library.hero.order.forEach((id, i) => resolve(id, `order.${i}`));
}

function referenceIndex(settings, origin) {
  const refs = new Map();
  const issues = [];
  const manager = buildHomepageManager(settings);
  function record(text, location) {
    const target = localFile(text, origin);
    if (!target) {
      return;
    }
    if (target.issue) {
      issues.push({ kind: target.issue, location });
    } else {
      if (!refs.has(target.filename)) {
        refs.set(target.filename, new Set());
      }
      refs.get(target.filename).add(location);
    }
  }
  const roots = { collageWidget: settings.collageWidget, mediaLibrary: settings.mediaLibrary };
  collectPaths(roots, 'legacy', record);
  reportHeroLinks(
    normaliseMediaLibrary(roots.mediaLibrary || {}, roots.collageWidget || {}),
    'legacy',
    record,
    issues
  );
  for (const version of HOMEPAGE_VERSION_KEYS) {
    // Inspect what was saved (including inactive drafts), and separately resolve the
    // effective hero playlist using the same defaults/legacy aliases as playback.
    collectPaths(settings.homepageManager?.versions?.[version]?.settings, version, record);
    reportHeroLinks(manager.versions[version].settings.mediaLibrary, version, record, issues);
  }
  // The complete database has its own recovery path. Pin the exact stored media
  // settings (including explicit IDs, queue order and saved URL spelling) without
  // exporting arbitrary settings, contributor details or signed URLs as plaintext.
  const assignmentState = {
    activeVersion: manager.activeVersion,
    legacy: roots,
    versions: HOMEPAGE_VERSION_KEYS.map(version => {
      const slot = settings.homepageManager?.versions?.[version];
      return {
        version,
        enabled: slot?.enabled,
        status: slot?.status,
        collageWidget: slot?.settings?.collageWidget,
        mediaLibrary: slot?.settings?.mediaLibrary,
        hero: slot?.settings?.hero,
      };
    }),
  };
  const assignmentSha256 = createHash('sha256')
    .update(
      JSON.stringify(assignmentState, (_key, value) => {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          return Object.fromEntries(
            Object.keys(value)
              .sort()
              .map(key => [key, value[key]])
          );
        }
        return value;
      })
    )
    .digest('hex');
  return { activeVersion: manager.activeVersion, assignmentSha256, refs, issues };
}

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
