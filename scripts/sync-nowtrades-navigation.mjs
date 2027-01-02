// Canonical public navigation at first paint. Account controls remain separate
// from the common public options, and the admin workspace owns its own chrome.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BOTTOM_NAV_MARKUP } from './lib/bottom-navigation.mjs';
import { applySiteFooterAssets, footerAsset, SITE_FOOTER } from './lib/nowtrades-footer.mjs';
import {
  HEADER_SCRIPTS_MARKUP,
  NOTIFICATION_DROPDOWN_MARKUP,
  publicDir,
  readCanonicalHeader,
} from './lib/article-chrome.mjs';
import {
  DESKTOP_NAV_PATTERN,
  MOBILE_NAV_PATTERN,
  renderDesktopNav,
  renderMobileNav,
} from './lib/site-navigation.mjs';

async function* publicPages(dir = publicDir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory() && ['articles', 'partner', 'supplier', 'messenger'].includes(entry.name)) {
      yield* publicPages(file);
    } else if (entry.isFile() && entry.name.endsWith('.html') && !entry.name.startsWith('admin')) {
      yield file;
    }
  }
}

function currentLink(nav) {
  const link = nav.match(/<a[^>]*aria-current="page"[^>]*>/)?.[0];
  return link?.match(/href="([^"]+)"/)?.[1];
}

function existingIndent(html, position) {
  const startOfLine = html.lastIndexOf('\n', position - 1) + 1;
  const prefix = html.slice(startOfLine, position);
  return /^[\t ]*$/.test(prefix) ? prefix : '';
}

function rewriteNav(html, file) {
  const tradePage = ['index.html', 'home-v2.html', 'home-v3.html', 'suppliers.html']
    .some(name => file === join(publicDir, name));
  const hasDesktop = DESKTOP_NAV_PATTERN.test(html);
  const hasMobile = MOBILE_NAV_PATTERN.test(html);
  if (!hasDesktop && !hasMobile) {
    return html;
  }
  if (!hasDesktop || !hasMobile) {
    throw Error(`${file}: shared header is missing one of the public menu surfaces`);
  }
  // Both layouts should give the same first-paint section where a page
  // already declares one. Dynamic routes reconcile their state on startup.
  const desktop = html.match(DESKTOP_NAV_PATTERN)[0];
  const active = currentLink(desktop) || currentLink(html.match(MOBILE_NAV_PATTERN)[0]);
  return html
    .replace(DESKTOP_NAV_PATTERN, (_nav, position) =>
      renderDesktopNav(existingIndent(html, position), active, tradePage)
    )
    .replace(MOBILE_NAV_PATTERN, (_nav, position, source) =>
      renderMobileNav(existingIndent(source, position), active, tradePage)
    );
}

async function renderNotFound() {
  const header = (await readCanonicalHeader()).replaceAll(' aria-current="page"', '').replace(/[ \t]+$/gm, '');
  return applySiteFooterAssets(`<!doctype html>
<html lang="en-GB">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Page not found | NowTrades</title>
  <link rel="icon" href="/assets/nowtrades/tab-9acd1b59e0b0.svg">
  <link rel="stylesheet" href="/assets/css/tokens.css">
  <link rel="stylesheet" href="/assets/css/styles.css">
  <link rel="stylesheet" href="${footerAsset('/assets/css/components.css')}">
  <link rel="stylesheet" href="${footerAsset('/assets/css/navbar.css')}">
  ${HEADER_SCRIPTS_MARKUP}
</head>
<body>
  ${header}
  ${NOTIFICATION_DROPDOWN_MARKUP}
  <main id="main-content" class="container">
    <h1>Page not found</h1>
    <p>We couldn't find that page. Use the menu or return to the homepage.</p>
    <a class="ef-btn ef-btn-primary" href="/">Return to homepage</a>
  </main>
  ${SITE_FOOTER}
  ${BOTTOM_NAV_MARKUP}
</body>
</html>
`);
}

async function main() {
  const changes = [];
  for await (const file of publicPages()) {
    const original = await readFile(file, 'utf8');
    const html = rewriteNav(original, file);
    if (html !== original) {
      changes.push([file, html]);
    }
  }
  const notFoundFile = join(publicDir, '..', 'templates', 'nowtrades-not-found.html');
  const notFound = await renderNotFound();
  if (notFound !== await readFile(notFoundFile, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  })) {
    changes.push([notFoundFile, notFound]);
  }

  if (process.argv.includes('--check') && changes.length) {
    throw Error(`Navigation drift: ${changes.map(([file]) => file).join(', ')}`);
  }
  for (const [file, html] of changes) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, html);
  }
  console.log(`Updated ${changes.length} NowTrades pages`);
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
