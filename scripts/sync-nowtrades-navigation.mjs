// Explicit migration: preserve page-specific ARIA state, custom marketing headers,
// auth controls, document content and unrelated scripts. Re-running is safe.
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  publicDir,
  articlesDir,
  readCanonicalNavLinks,
  applyChrome,
  buildBlocks,
  HEADER_SCRIPTS_MARKUP,
} from './lib/article-chrome.mjs';

async function main() {
  const { desktop, mobile } = await readCanonicalNavLinks();
  const blocks = await buildBlocks();
  const changes = [];
  for (const dir of [publicDir, join(publicDir, 'supplier'), articlesDir]) {
    for (const name of await readdir(dir)) {
      if (!name.endsWith('.html') || name.startsWith('admin')) {
        continue;
      }
      const file = join(dir, name);
      const original = await readFile(file, 'utf8');
      let html = original;
      if (dir === articlesDir) {
        // Only the original NowTrades guide template split these five deferred scripts.
        // Normalise that exact known order, leaving other scripts and the body intact.
        if (
          html.includes(
            '<nav class="ef-bottom-nav" role="navigation" aria-label="Mobile bottom navigation">'
          )
        ) {
          html = html.replace(
            '<nav class="ef-bottom-nav" role="navigation" aria-label="Mobile bottom navigation">',
            '<nav aria-label="Mobile bottom navigation" class="ef-bottom-nav" role="navigation">'
          );
          const scripts =
            /<script src="\/assets\/js\/(utils\/auth-state|burger-menu|navbar|notifications|websocket-client)\.js\?v=[\d.]+" defer><\/script>/g;
          if (
            [...html.matchAll(scripts)].map(m => m[1]).join(',') !==
            'utils/auth-state,burger-menu,navbar,notifications,websocket-client'
          ) {
            throw Error(`${name}: unexpected header script order`);
          }
          html = html.replace(scripts, (_, id) =>
            id === 'utils/auth-state' ? HEADER_SCRIPTS_MARKUP : ''
          );
        }
        html = applyChrome(html, name, blocks);
      } else {
        for (const [layout, links] of [
          ['desktop', desktop],
          ['mobile', mobile],
        ]) {
          const navClass = layout === 'desktop' ? 'ef-nav-desktop' : 'ef-mobile-nav';
          const pattern = new RegExp(`<nav[^>]*class="${navClass}"[^>]*>[\\s\\S]*?<\\/nav>`);
          html = html.replace(pattern, nav => {
            if (nav.includes('href="/#launch-section"')) {
              return nav;
            }
            return nav.replace(/<a\s([^>]+)>([^<]*)<\/a>/g, (matchedLink, attrs) => {
              if (/\bid="/.test(attrs)) {
                return matchedLink;
              }
              const href = attrs.match(/href="([^"]+)"/)?.[1];
              const link = links.find(
                item => item.href === (href === '/#request-quotes' ? '/start' : href)
              );
              return link
                ? `<a ${attrs.replace(`href="${href}"`, `href="${link.href}"`)}>${link.label}</a>`
                : original;
            });
          });
        }
        html = html.replace(/<nav[^>]*class="ef-bottom-nav"[^>]*>[\s\S]*?<\/nav>/g, nav =>
          nav
            .replaceAll('Plan your event', 'Plan your project')
            .replaceAll('Browse suppliers', 'Find trades')
            .replaceAll('>Suppliers</span>', '>Trades</span>')
        );
      }
      if (html !== original) {
        changes.push([file, html]);
      }
    }
  }
  if (process.argv.includes('--check') && changes.length) {
    throw Error(`Navigation drift: ${changes.map(([file]) => file).join(', ')}`);
  }
  for (const [file, html] of changes) {
    await writeFile(file, html);
  }
  console.log(`Updated ${changes.length} NowTrades pages`);
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
