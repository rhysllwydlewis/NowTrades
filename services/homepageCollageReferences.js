'use strict';
const { createHash } = require('node:crypto');
const { COLLAGE_URL, mimeFor } = require('./homepageCollageCatalog');
const {
  buildHomepageManager,
  normaliseMediaLibrary,
  HOMEPAGE_VERSION_KEYS,
} = require('../utils/homepage-manager');

// Resolve only local collage references. Do not fetch URLs, copy signed query strings,
// assume a similarly named remote path is ours, or follow names outside this namespace.
function localFile(value, origin) {
  let pathname = '';
  if (value.startsWith(COLLAGE_URL)) {
    [pathname] = value.split(/[?#]/, 1);
  } else if (/^(?:https?:)?\/\//i.test(value)) {
    let url = null;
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
  let filename = '';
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

module.exports = { referenceIndex, collectPaths, localFile };
