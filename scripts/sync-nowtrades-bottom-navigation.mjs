// Normalise existing shared rails only. No rails are added to redirects,
// embedded pages, full-screen Messenger or the distinct admin workspace.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeBottomNavigation } from './lib/bottom-navigation.mjs';

const root = fileURLToPath(new URL('../public', import.meta.url));
const check = process.argv.includes('--check');
const changed = [];

for (const directory of [root, join(root, 'articles'), join(root, 'supplier')]) {
  for (const name of (await readdir(directory)).sort()) {
    if (!name.endsWith('.html') || name.startsWith('admin')) {
      continue;
    }
    const file = join(directory, name);
    const original = await readFile(file, 'utf8');
    const updated = normalizeBottomNavigation(original);
    if (updated !== original) {
      changed.push(file.slice(root.length + 1));
      if (!check) {
        await writeFile(file, updated);
      }
    }
  }
}

if (check && changed.length) {
  console.error(`Out-of-date mobile bottom navigation: ${changed.join(', ')}`);
  process.exitCode = 1;
} else {
  console.log(`Mobile bottom navigation: ${changed.length} templates updated`);
}
