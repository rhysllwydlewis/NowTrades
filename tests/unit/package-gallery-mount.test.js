'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('mounting the package gallery keeps navigation and keyboard thumbnails active', () => {
  const root = path.join(__dirname, '../..');
  execFileSync(
    process.execPath,
    [
      '-e',
      String.raw`
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const { JSDOM } = require('jsdom');
    const { window } = new JSDOM('<div id="package-gallery-container"><p>Placeholder</p></div>', {
      url: 'https://nowtrades.com/package/patio-installation',
      runScripts: 'outside-only',
    });
    window.eval(fs.readFileSync('public/assets/js/components/package-gallery.js', 'utf8'));
    window.PackageGallery.mount('package-gallery-container', [
      { url: '/assets/nowtrades/landscaping.webp' },
      { url: '/assets/nowtrades/carpentry.webp' },
    ]);
    const { document } = window;
    const counter = document.querySelector('#gallery-counter');
    assert.equal(counter.textContent, '1 / 2');
    document.querySelector('button[aria-label="Next image"]').click();
    assert.equal(counter.textContent, '2 / 2');
    const first = document.querySelector('[aria-label="View image 1"]');
    assert.equal(first.tabIndex, 0);
    first.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    assert.equal(counter.textContent, '1 / 2');
    assert.match(document.querySelector('.package-gallery-image.active').src, /landscaping\.webp$/);
    assert.equal(document.querySelectorAll('#package-gallery-styles').length, 1);
    // Reusing the surface must keep one style node and safely replace invalid sources.
    window.PackageGallery.mount('package-gallery-container', [
      { url: 'not a valid URL' },
      { url: 'https://source.unsplash.com/example' },
    ]);
    assert.equal(document.querySelectorAll('#package-gallery-styles').length, 1);
    for (const image of document.querySelectorAll('.package-gallery-image')) {
      assert.match(image.src, /placeholders\/package-event\.svg$/);
    }
  `,
    ],
    { cwd: root, stdio: 'pipe' }
  );
});
