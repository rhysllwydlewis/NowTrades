'use strict';

const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const SKIP_CONTROL =
  /<(?:a|button)\b[^>]*>\s*Skip\s+to\s+(?:(?:main|dashboard)\s+)?content\s*<\/(?:a|button)>/i;

function htmlFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return htmlFiles(full);
    return entry.name.endsWith('.html') ? [full] : [];
  });
}

test('served markup and its generators do not emit skip-to-content controls', () => {
  const files = [
    ...htmlFiles(path.join(ROOT, 'public')),
    ...htmlFiles(path.join(ROOT, 'templates')),
    ...['generate-community-pages.mjs', 'sync-nowtrades-navigation.mjs'].map(file =>
      path.join(ROOT, 'scripts', file)
    ),
  ];
  const offenders = files
    .filter(file => SKIP_CONTROL.test(readFileSync(file, 'utf8')))
    .map(file => path.relative(ROOT, file));
  expect(offenders).toEqual([]);
});
