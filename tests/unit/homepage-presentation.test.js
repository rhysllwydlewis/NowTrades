'use strict';

const fs = require('fs');
const path = require('path');
const { buildHomepageManager } = require('../../utils/homepage-manager');
const { selectHero, renderHomepagePresentation } = require('../../utils/homepage-presentation');
const upload = {
  id: 'upl',
  type: 'photo',
  url: '/uploads/homepage-collage/example.jpg',
  assignedTargets: ['hero'],
};
const photo = {
  id: 'ph',
  providerId: 'p',
  url: 'https://images.pexels.com/photos/42/test.jpeg',
  assignedTargets: ['hero'],
};
const video = {
  id: 'vid',
  providerId: 'v',
  type: 'video',
  url: 'https://videos.pexels.com/video-files/example.mp4',
  assignedTargets: ['hero'],
};
function settings(mode, overrides = {}) {
  const mediaLibrary = {
    mode,
    mediaTypes: { photos: true, videos: true },
    selectedUploads: [upload],
    selectedPexels: [photo, video],
    hero: { selectedMediaId: 'upl', order: ['vid', 'ph'] },
    ...overrides,
  };
  return buildHomepageManager({
    homepageManager: { versions: { v2: { settings: { mediaLibrary } } } },
  }).versions.v2.settings;
}

test.each([
  ['uploads', 'upl'],
  ['selected_with_fallback', 'upl'],
  ['selected_pexels', 'vid'],
  ['auto_pexels_photos', 'ph'],
  ['auto_pexels_videos', 'vid'],
  ['auto_pexels_mixed', 'vid'],
])('%s uses only eligible, explicitly saved media', (mode, expected) => {
  expect(selectHero(settings(mode))?.id).toBe(expected);
});
test.each([
  ['selected_with_fallback', { selectedUploads: [], selectedPexels: [] }],
  ['uploads', { mediaTypes: { photos: false, videos: true } }],
  ['selected_pexels', { selectedPexels: [{ ...photo, assignedTargets: ['general'] }] }],
  ['uploads', { selectedUploads: [{ ...upload, url: '/uploads/../private/photo' }] }],
  [
    'auto_pexels_videos',
    { selectedPexels: [{ ...video, url: 'https://unknown.invalid/video.mp4' }] },
  ],
])('no eligible %s candidate leaves the original artwork intact', (mode, overrides) => {
  expect(selectHero(settings(mode, overrides))).toBeNull();
  expect(renderHomepagePresentation('<main>Built-in</main>', settings(mode, overrides))).toBe(
    '<main>Built-in</main>'
  );
});

test.each(['index', 'home-v2', 'home-v3'])(
  'projects selected content into the actual %s hero',
  file => {
    const source = fs.readFileSync(path.join(__dirname, '../../public', `${file  }.html`), 'utf8');
    const result = renderHomepagePresentation(source, settings('selected_pexels'));
    expect(result).toContain('class="nt-hero nt-managed-hero"');
    expect(result).toContain(`<video src="${  video.url  }"`);
    expect(result).toContain('managed-homepage-hero.css');
    expect(result).not.toContain('class="nt-hero-art" aria-hidden="true"><picture>');
    expect(renderHomepagePresentation(source, settings('uploads'))).toContain(
      `<img src="${  upload.url  }"`
    );
    const off = settings('selected_pexels');
    off.collageWidget.enabled = false;
    expect(renderHomepagePresentation(source, off)).toBe(source);
  }
);

test.each(['index', 'home-v2', 'home-v3'])(
  '%s hides only the version-specific popular tiles',
  file => {
    const source = fs.readFileSync(path.join(__dirname, '../../public', `${file  }.html`), 'utf8');
    const slot = settings('uploads');
    slot.hiddenCategorySlugs = ['plumbing', 'tiling'];
    const html = renderHomepagePresentation(source, slot);
    expect(html).not.toContain('data-trade-category="Plumbing"');
    expect(html).not.toContain('data-trade-category="Tiling"');
    expect(html).toContain('data-trade-category="Handyman"');
    expect(html).toContain('href="/categories"');
    const { POPULAR_TRADE_TILES } = require('../../utils/homepage-manager');
    expect(source.match(/<a data-photo="[^"]+"/g)).toHaveLength(POPULAR_TRADE_TILES.length);
    slot.hiddenCategorySlugs = POPULAR_TRADE_TILES;
    expect(renderHomepagePresentation(source, slot)).not.toContain('id="trade-categories"');
  }
);
