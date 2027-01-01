'use strict';

const {
  buildHomepageManager,
  buildHomepageToggle,
  normaliseHomepageVersion,
} = require('./homepage-manager');

// Only render delivery URLs associated with a supported, deliberately saved asset.
// Neither reading a preview nor rendering the live page initiates provider discovery.
function deliveryUrl(value, provider) {
  if (
    typeof value !== 'string' ||
    !value ||
    [...value].some(c => c.charCodeAt(0) <= 32 || c === '\\')
  ) {
    return null;
  }
  try {
    const url = new URL(value, 'https://upload.invalid');
    if (url.username || url.password || url.hash) {
      return null;
    }
    if (provider === 'upload') {
      return value.startsWith('/uploads/') &&
        url.origin === 'https://upload.invalid' &&
        url.pathname.startsWith('/uploads/')
        ? url.pathname + url.search
        : null;
    }
    return url.protocol === 'https:' &&
      ['images.pexels.com', 'videos.pexels.com'].includes(url.host)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function selectHero(settings) {
  const library = settings.mediaLibrary;
  if (settings.collageWidget.enabled === false) {
    return null;
  }
  const mode = library.mode;
  const candidates = [
    ...(mode === 'uploads' ? [] : library.selectedPexels),
    ...(['uploads', 'selected_with_fallback'].includes(mode) ? library.selectedUploads : []),
  ];
  const eligible = candidates.filter(item => {
    const video = item.type === 'video';
    return (
      (item.id === library.hero.selectedMediaId || item.assignedTargets.includes('hero')) &&
      (video
        ? library.mediaTypes.videos && mode !== 'auto_pexels_photos'
        : library.mediaTypes.photos && mode !== 'auto_pexels_videos') &&
      deliveryUrl(item.url, item.provider)
    );
  });
  return (
    eligible.find(item => item.id === library.hero.selectedMediaId) ||
    library.hero.order.map(id => eligible.find(item => item.id === id)).find(Boolean) ||
    eligible[0] ||
    null
  );
}

function esc(value) {
  return String(value).replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}

function applyPopularTiles(content, hiddenSlugs) {
  if (!Array.isArray(hiddenSlugs) || hiddenSlugs.length === 0) {
    return content;
  }
  const hidden = new Set(hiddenSlugs);
  return content.replace(
    /<section\b[^>]*\bid="trade-categories"[^>]*>[\s\S]*?<\/section>/,
    section => {
      const shown = section.replace(
        /<a\s+data-photo="([^"]+)"[^>]*>[\s\S]*?<\/a>/g,
        (tile, slug) => (hidden.has(slug) ? '' : tile)
      );
      return shown.includes('data-trade-category=') ? shown : '';
    }
  );
}

function renderHomepagePresentation(template, settings) {
  const content = applyPopularTiles(template, settings.hiddenCategorySlugs);
  const item = selectHero(settings);
  if (!item) {
    return content;
  }
  const source = esc(deliveryUrl(item.url, item.provider));
  const hero = settings.mediaLibrary.hero;
  const poster = deliveryUrl(item.thumbnailUrl, item.provider);
  const media =
    item.type === 'video'
      ? `<video src="${source}" aria-label="${esc(item.alt || 'Homepage video')}" playsinline controls preload="metadata"${poster && poster !== item.url ? ` poster="${esc(poster)}"` : ''}${hero.muted ? ' muted' : ''}${hero.loop ? ' loop' : ''}${hero.autoplay && hero.muted ? ' autoplay' : ''}></video>`
      : `<img src="${source}" alt="" fetchpriority="high" decoding="async">`;
  return content
    .replace('<section class="nt-hero">', '<section class="nt-hero nt-managed-hero">')
    .replace(
      /<div class="nt-hero-art" aria-hidden="true"><picture>[\s\S]*?<\/picture><\/div>/,
      () => `<div class="nt-hero-art">${media}</div>`
    )
    .replace(
      '</head>',
      '<link rel="stylesheet" href="/assets/css/managed-homepage-hero.css?v=1"></head>'
    );
}

function presentationSnapshot(settings) {
  const manager = buildHomepageManager(settings);
  return {
    manager,
    toggles: {
      guidance: buildHomepageToggle(settings, 'guidance').enabled,
      quickLinks: buildHomepageToggle(settings, 'quickLinks').enabled,
    },
  };
}

async function readHomepageSnapshot() {
  const db = require('../db-unified');
  try {
    return presentationSnapshot(await db.read('settings', { requireCurrent: true }));
  } catch (err) {
    require('./logger').warn('Homepage settings unavailable; using built-in art.');
    return presentationSnapshot({
      homepageManager: {
        activeVersion: normaliseHomepageVersion(process.env.HOMEPAGE_VARIANT) || 'v1',
      },
    });
  }
}

module.exports = { selectHero, renderHomepagePresentation, readHomepageSnapshot };
