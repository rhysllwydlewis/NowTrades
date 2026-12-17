/** Build website and PWA artwork from the canonical SVG paths. Run from any directory. */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const source = path.join(root, 'assets/nowtrades/mark.svg');
const namespace = 'http://www.w3.org/2000/svg';
const svgOpen = `<svg xmlns="${namespace}" viewBox="0 0 96 96"`;
const ink = '#10283A';
const paper = '#F8FAFC';
const maskableName = 'icon-maskable-512.png';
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
  [maskableName]: 512,
};

const read = name => readFile(path.join(root, name), 'utf8');
const write = (name, data) => writeFile(path.join(root, name), data);

async function getArtwork() {
  const mark = await readFile(source, 'utf8');
  const match = mark.match(/<g id="nowtrades-symbol">([\s\S]+?)<\/g>/);
  if (!match) {
    throw new Error('Canonical mark must have a nowtrades-symbol group containing the emblem.');
  }
  const backdrop = mark.match(/<rect\b[^>]*\/>/)?.[0] || '';
  const surface = backdrop.match(/fill="(#[0-9a-f]{6})"/i)?.[1] || ink;
  return { mark, geometry: match[1].trim(), backdrop, surface };
}

function svgOf(geometry, background = ink, scale = 1) {
  const backdrop = background ? `<rect width="96" height="96" fill="${background}"/>` : '';
  const offset = (96 * (1 - scale)) / 2;
  const artwork =
    scale === 1
      ? geometry
      : `<g transform="translate(${offset} ${offset}) scale(${scale})">${geometry}</g>`;
  return `${svgOpen}>${backdrop}${artwork}</svg>\n`;
}

async function syncWordmark(name, mark) {
  const wordmark = await read(name);
  let next = wordmark.replace(/<g id="nowtrades-lockup-mark">[\s\S]+?<\/g>/, () => mark);
  if (next === wordmark && !wordmark.includes('id="nowtrades-lockup-mark"')) {
    next = wordmark.replace(
      /<rect x="2" y="2" width="92" height="92" rx="21" fill="#FFB020"\/><path d="M24 70V34L49 58L69 34 M55 34H69V48"[^>]+?\/>/,
      () => mark
    );
    if (next === wordmark) {
      throw new Error(`Could not locate mark slot in ${name}`);
    }
  }
  await write(name, next);
  return next;
}

function monochrome(geometry, colour) {
  return geometry.replace(/(fill|stroke)="(?!none")[^"]+"/g, `$1="${colour}"`);
}

async function exportVectors(mark, geometry, backdrop, surface) {
  const mask = monochrome(geometry, '#000000');
  const inverted = backdrop ? geometry : monochrome(geometry, paper);
  const lockup = shape => `<g id="nowtrades-lockup-mark">${backdrop}${shape}</g>`;
  const wordmark = await syncWordmark('assets/nowtrades/logo.svg', lockup(geometry));
  await syncWordmark('assets/nowtrades/logo-dark.svg', lockup(inverted));
  // A bare mark remains bare in a browser tab. Supply an inverted colour only
  // for a dark tab; its outline and geometry are unchanged.
  const tabIcon = backdrop
    ? mark
    : mark.replace(
        '<g id="nowtrades-symbol">',
        `<style>@media (prefers-color-scheme:dark){#nowtrades-symbol [fill]:not([fill="none"]){fill:${paper}}#nowtrades-symbol [stroke]:not([stroke="none"]){stroke:${paper}}}</style><g id="nowtrades-symbol">`
      );
  await Promise.all([
    write('favicon.svg', tabIcon),
    write('assets/images/nowtrades-icon.svg', mark),
    write('assets/brand/eventflow-mark.svg', mark),
    write('assets/brand/eventflow-wordmark.svg', wordmark),
    write('safari-pinned-tab.svg', svgOf(mask, null)),
    write(
      'bimi.svg',
      svgOf(inverted, surface).replace(
        '>',
        ' version="1.2" baseProfile="tiny-ps"><title>NowTrades</title>'
      )
    ),
  ]);
}

async function pngIcon(svg, size) {
  return sharp(Buffer.from(svg), { density: 384 })
    .resize(size, size)
    .png({ palette: true, colours: 16, dither: 0, effort: 10 })
    .toBuffer();
}

function icoOf(layers) {
  const table = Buffer.alloc(6 + 16 * layers.length);
  table.writeUInt16LE(1, 2);
  table.writeUInt16LE(layers.length, 4);
  let offset = table.length;
  layers.forEach(([size, png], index) => {
    const position = 6 + 16 * index;
    table[position] = size;
    table[position + 1] = size;
    table.writeUInt16LE(1, position + 4);
    table.writeUInt16LE(32, position + 6);
    table.writeUInt32LE(png.length, position + 8);
    table.writeUInt32LE(offset, position + 12);
    offset += png.length;
  });
  return Buffer.concat([table, ...layers.map(([, png]) => png)]);
}

async function exportRasterIcons(mark, geometry, backdrop, surface) {
  const inverted = backdrop ? geometry : monochrome(geometry, paper);
  const maskable = svgOf(inverted, surface, 0.76);
  const apple = svgOf(inverted, surface);
  // ICO and PNG cannot adapt to browser dark mode. Keep an unobtrusive light
  // outline behind the bare silhouette so it reads against both tab colours.
  const lightOutline = monochrome(geometry, paper).replace(
    /<path\b(?![^>]*stroke-width)/g,
    `<path stroke="${paper}" stroke-width="4" stroke-linejoin="round"`
  );
  const tabIcon = backdrop ? mark : svgOf(lightOutline + geometry, null);

  const data = await Promise.all(
    Object.entries(sizes).map(async ([name, size]) => {
      const svg =
        name === maskableName ? maskable : name === 'apple-touch-icon.png' ? apple : tabIcon;
      const png = await pngIcon(svg, size);
      await write(name, png);
      return [name, png];
    })
  );
  const rasters = new Map(data);
  await write(
    'favicon.ico',
    icoOf([16, 32, 48].map(size => [size, rasters.get(`favicon-${size}x${size}.png`)]))
  );
}

// Refresh only the emblem within the existing 1200x630 social card. Keep
// the approved photo, copy and wordmark unchanged.
async function refreshSocialCard(mark) {
  const name = 'assets/images/eventflow-og-image.png';
  const original = await readFile(path.join(root, name));
  const tile = await sharp(Buffer.from(mark), { density: 384 }).resize(100).png().toBuffer();
  const overlay = await sharp({
    create: { width: 102, height: 104, channels: 3, background: ink },
  })
    .composite([{ input: tile, left: 1, top: 2 }])
    .png()
    .toBuffer();
  const updated = await sharp(original)
    .composite([{ input: overlay, left: 39, top: 119 }])
    .removeAlpha()
    .png({ adaptiveFiltering: true, compressionLevel: 9 })
    .toBuffer();
  await write(name, updated);
}

const { mark, geometry, backdrop, surface } = await getArtwork();
await exportVectors(mark, geometry, backdrop, surface);
await exportRasterIcons(mark, geometry, backdrop, surface);
if (process.argv.includes('--refresh-social')) {
  await refreshSocialCard(mark);
}
