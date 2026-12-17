/** Export the NowTrades master artwork to brand-named email paths and existing compatibility aliases. */
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'assets');
const outDir = path.join(root, 'email');
async function main() {
  await mkdir(outDir, { recursive: true });
  for (const [source, file, width, height] of [
    ['logo.svg', 'nowtrades-wordmark.png', 988, 207],
    ['logo-dark.svg', 'nowtrades-wordmark-white.png', 988, 207],
    ['mark.svg', 'nowtrades-mark-white.png', 176, 176],
  ]) {
    const svg = await readFile(path.join(root, 'nowtrades', source));
    const image = await sharp(svg, { density: 600 })
      .resize(width, height, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    await writeFile(path.join(outDir, file), image);
    await writeFile(path.join(outDir, file.replace('nowtrades-', 'eventflow-')), image);
  }
}

main().catch(error => {
  process.stderr.write(`${error.stack}\n`);
  process.exitCode = 1;
});
