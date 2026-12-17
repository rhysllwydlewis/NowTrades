// Keep the live URL of each brand asset tied to its committed bytes. Stable
// paths still serve browsers that request /favicon.ico without reading HTML.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listHtmlPages } from './check-asset-versions.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicDir = join(root, 'public');
const check = process.argv.includes('--check');
const hashes = new Map();
const updated = [];
const brandCss = '/assets/css/eventflow-brand.css';
const browserTabFiles = new Map([
  ['/favicon.svg', 'svg'],
  ['/favicon.ico', 'ico'],
]);
const navbar = '/assets/js/navbar.js';
const adminNavbar = '/assets/js/admin-navbar.js';
const manifest = '/site.webmanifest';
const markAssets = [
  '/assets/nowtrades/logo.svg',
  '/assets/nowtrades/logo-dark.svg',
  '/assets/nowtrades/mark.svg',
  '/assets/brand/eventflow-wordmark.svg',
  '/assets/brand/eventflow-mark.svg',
  '/assets/images/nowtrades-icon.svg',
  '/favicon.svg',
  '/favicon.ico',
  '/favicon-16x16.png',
  '/favicon-32x32.png',
  '/favicon-48x48.png',
  '/favicon-96x96.png',
  '/favicon-144x144.png',
  '/apple-touch-icon.png',
  '/safari-pinned-tab.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/mstile-150x150.png',
];
const relevantScripts = [
  'middleware/nowtradesArchivedArticles.js',
  'middleware/nowtradesRetiredSite.js',
  'scripts/generate-community-pages.mjs',
  'scripts/new-article.mjs',
  'scripts/sync-nowtrades-navigation.mjs',
];

function fingerprint(data) {
  return createHash('sha256').update(data).digest('hex').slice(0, 12);
}

function versionReferences(value, paths) {
  return paths.reduce((source, asset) => {
    const escaped = asset.replaceAll('.', '\\.');
    const fingerprinted = hashes.get(asset);
    const tabExtension = browserTabFiles.get(asset);
    if (tabExtension) {
      const existing = new RegExp(
        `(?:${escaped}(?:\\?v=[\\w.-]+)?|/assets/nowtrades/tab-[a-f0-9]{12}\\.${tabExtension})(?=["'\\s)])`,
        'g'
      );
      return source.replace(existing, `/assets/nowtrades/tab-${fingerprinted}.${tabExtension}`);
    }
    const ref = new RegExp(`(${escaped})(?:\\?v=[\\w.-]+)?(?=["'\\s)])`, 'g');
    return source.replace(ref, `$1?v=${fingerprinted}`);
  }, value);
}

function stamp(file, references) {
  const path = join(root, file);
  const before = readFileSync(path, 'utf8');
  const after = versionReferences(before, references);
  if (before !== after) {
    updated.push(file);
    if (!check) {
      writeFileSync(path, after);
    }
  }
  return after;
}

for (const asset of markAssets) {
  const data = readFileSync(join(publicDir, asset.slice(1)));
  const hash = fingerprint(data);
  hashes.set(asset, hash);
  const extension = browserTabFiles.get(asset);
  if (extension) {
    const relative = `assets/nowtrades/tab-${hash}.${extension}`;
    const destination = join(publicDir, relative);
    if (!existsSync(destination) || !readFileSync(destination).equals(data)) {
      updated.push(`public/${relative}`);
      if (!check) {
        writeFileSync(destination, data);
      }
    }
  }
}
for (const asset of [brandCss, manifest]) {
  hashes.set(asset, fingerprint(stamp(`public${asset}`, markAssets)));
}
hashes.set(navbar, fingerprint(stamp(`public${navbar}`, [brandCss])));
hashes.set(adminNavbar, fingerprint(stamp(`public${adminNavbar}`, markAssets)));
const all = [...markAssets, brandCss, manifest, navbar, adminNavbar];
for (const prefix of ['public', 'templates']) {
  for (const page of listHtmlPages(join(root, prefix))) {
    stamp(`${prefix}/${page}`, all);
  }
}
for (const file of relevantScripts) {
  // Community templates already derive stylesheet and script hashes on render.
  stamp(file, file.endsWith('generate-community-pages.mjs') ? [...markAssets, manifest] : all);
}
stamp('public/browserconfig.xml', markAssets);
stamp('public/sw.js', [...markAssets, manifest]);

if (check && updated.length) {
  console.error(`NowTrades brand URLs are outdated: ${updated.join(', ')}`);
  process.exitCode = 1;
} else {
  console.log(`NowTrades brand URLs: ${updated.length} file(s) updated`);
}
