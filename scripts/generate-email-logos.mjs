/** Export the NowTrades master artwork to existing email asset paths. */
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'assets');
const outDir = path.join(root, 'email');
await mkdir(outDir, { recursive: true });
for (const [source, file, width, height] of [
  ['logo.svg', 'eventflow-wordmark.png', 988, 207],
  ['logo-dark.svg', 'eventflow-wordmark-white.png', 988, 207],
  ['mark.svg', 'eventflow-mark-white.png', 176, 176],
]) {
  const svg = await readFile(path.join(root, 'nowtrades', source));
  await writeFile(path.join(outDir,file), await sharp(svg,{density:600}).resize(width,height,{fit:'contain',background:{r:0,g:0,b:0,alpha:0}}).png().toBuffer());
}
