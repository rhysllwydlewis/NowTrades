'use strict';
// Standalone regression check: node scripts/check-nowtrades-artwork.cjs
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { inflateSync } = require('node:zlib');
const root = path.join(__dirname, '..', 'public');
const read = name => fs.readFileSync(path.join(root, name.replace(/^\//, '')));
const text = name => read(name).toString('utf8');
const hash = buffer => createHash('sha256').update(buffer).digest('hex').slice(0, 12);
const pngSignature = '89504e470d0a1a0a';
const sizes = {
  'favicon-16x16.png': 16,
  'favicon-32x32.png': 32,
  'favicon-48x48.png': 48,
  'favicon-96x96.png': 96,
  'favicon-144x144.png': 144,
  'mstile-150x150.png': 150,
  'apple-touch-icon.png': 180,
  'icon-192.png': 192,
  'icon-512.png': 512,
  'icon-maskable-512.png': 512,
};

function inspectPng(buffer, name) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), pngSignature, name);
  assert.equal(buffer.toString('ascii', 12, 16), 'IHDR', name);
  const chunks = new Map();
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const size = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const end = offset + size + 12;
    assert.ok(end <= buffer.length, `${name}: truncated ${type} chunk`);
    const group = chunks.get(type) || [];
    group.push(buffer.subarray(offset + 8, end - 4));
    chunks.set(type, group);
    offset = end;
    if (type === 'IEND') {
      break;
    }
  }
  assert.equal(offset, buffer.length, name);
  assert.ok(chunks.has('IEND'), name);
  return chunks;
}

function validateIcon(name, size) {
  const image = read(name);
  const chunks = inspectPng(image, name);
  assert.equal(image.readUInt32BE(16), size, `${name}: width`);
  assert.equal(image.readUInt32BE(20), size, `${name}: height`);
  assert.equal(image[25], 3, `${name}: indexed PNG`);
  assert.equal(image[28], 0, `${name}: non-interlaced PNG`);
  const palette = chunks.get('PLTE')?.[0];
  const alpha = chunks.get('tRNS')?.[0];
  assert.ok(palette?.includes(Buffer.from([255, 176, 32])), `${name}: amber brand colour`);
  const raw = inflateSync(Buffer.concat(chunks.get('IDAT')));
  assert.equal(raw.length, size * (1 + Math.ceil((size * image[24]) / 8)), `${name}: pixel data`);
  if (name === 'apple-touch-icon.png' || name === 'icon-maskable-512.png') {
    assert.ok(!alpha || alpha.every(value => value === 255), `${name}: opaque platform icon`);
  }
}

const manifest = JSON.parse(text('site.webmanifest'));
assert.equal(manifest.name, 'NowTrades');
assert.equal(manifest.short_name, 'NowTrades');
for (const [name, size] of Object.entries(sizes)) {
  validateIcon(name, size);
}
for (const icon of manifest.icons) {
  const [asset, query] = icon.src.slice(1).split('?');
  const size = sizes[asset];
  assert.equal(query, `v=${hash(read(asset))}`, icon.src);
  assert.ok(size, icon.src);
  assert.equal(icon.sizes, `${size}x${size}`);
}
assert.ok(
  manifest.icons.some(
    icon => icon.src.startsWith('/icon-maskable-512.png?v=') && icon.purpose === 'maskable'
  )
);

const ico = read('favicon.ico');
assert.equal(ico.readUInt16LE(2), 1);
assert.equal(ico.readUInt16LE(4), 3);
for (const [i, size] of [16, 32, 48].entries()) {
  const entry = 6 + i * 16;
  const length = ico.readUInt32LE(entry + 8);
  const offset = ico.readUInt32LE(entry + 12);
  assert.equal(ico[entry], size);
  assert.equal(ico[entry + 1], size);
  assert.deepEqual(ico.subarray(offset, offset + length), read(`favicon-${size}x${size}.png`));
}

const tabSvg = `assets/nowtrades/tab-${hash(read('favicon.svg'))}.svg`;
const tabIco = `assets/nowtrades/tab-${hash(ico)}.ico`;
assert.deepEqual(read(tabSvg), read('favicon.svg'));
assert.deepEqual(read(tabIco), ico);

const master = text('assets/nowtrades/mark.svg');
const mark = master.match(/<g id="nowtrades-symbol">([\s\S]+?)<\/g>/)?.[1];
assert.ok(mark, 'canonical mark group');
assert.match(mark, /stroke-width="10"/, 'equal stroke weights');
assert.match(master, /NowTrades brand mark/);
for (const alias of [
  'favicon.svg',
  'assets/images/nowtrades-icon.svg',
  'assets/brand/eventflow-mark.svg',
]) {
  assert.equal(text(alias), master, alias);
}
for (const name of ['assets/nowtrades/logo.svg', 'assets/nowtrades/logo-dark.svg', 'bimi.svg']) {
  assert.ok(text(name).includes(mark), `${name} uses the canonical shape`);
}
assert.equal(text('assets/brand/eventflow-wordmark.svg'), text('assets/nowtrades/logo.svg'));
assert.ok(text('safari-pinned-tab.svg').includes(mark.replace('#10283A', '#000000')));

for (const name of ['index.html', 'home-v2.html', 'home-v3.html']) {
  const html = text(name);
  assert.ok(
    html.includes(`rel="manifest" href="/site.webmanifest?v=${hash(read('site.webmanifest'))}"`),
    name
  );
  assert.match(html, /rel="apple-touch-icon"/, name);
  assert.ok(html.includes(`href="/${tabSvg}"`), name);
  assert.ok(html.includes(`href="/${tabIco}"`), name);
  assert.match(
    html,
    /property="og:image" content="https:\/\/nowtrades\.com\/assets\/images\/eventflow-og-image\.png\?v=7"/,
    name
  );
  assert.doesNotMatch(html, /https:\/\/event-flow\.co\.uk/, name);
}
for (const name of [
  'faq.html',
  'for-suppliers.html',
  'newsletter/confirmed.html',
  'newsletter/expired.html',
  'newsletter/unsubscribe.html',
]) {
  const html = text(name);
  assert.equal(html.split(`href="/${tabIco}"`).length - 1, 1, name);
  assert.equal(html.split(`href="/${tabSvg}"`).length - 1, 1, name);
}
const social = read('assets/images/eventflow-og-image.png');
inspectPng(social, 'social preview');
assert.equal(social.readUInt32BE(16), 1200);
assert.equal(social.readUInt32BE(20), 630);
const hero = read('assets/nowtrades/hero-primary.webp');
assert.equal(hero.toString('ascii', 0, 4), 'RIFF');
assert.equal(hero.toString('ascii', 8, 12), 'WEBP');
assert.match(text('assets/js/config/canonical-base.js'), /https:\/\/nowtrades\.com/);
console.log('NowTrades artwork regression checks passed.');
