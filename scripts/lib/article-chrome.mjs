/**
 * The canonical NowTrades site chrome, shared by every script that writes an
 * article file.
 *
 * Two scripts need the same header, bottom navigation and footer:
 * `generate-article-shells.mjs`, which keeps the 34 committed articles in step,
 * and `new-article.mjs`, which scaffolds a new one. Giving them one source
 * means a scaffolded article is already drift-free the moment it is written —
 * the `--check` run that guards the other 34 passes over it without changes.
 *
 * Canonical sources, and why each one:
 *
 *   Site header  Shell and account controls come from guides.html; its public
 *                links come from site-navigation.mjs before every write.
 *
 *   Bottom nav   Shared with the public site via bottom-navigation.mjs.
 *   Footer       Shared first-paint visitor markup and assets.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOTTOM_NAV_MARKUP } from './bottom-navigation.mjs';
import { applySiteFooterAssets, footerAsset, SITE_FOOTER, SITE_FOOTER_PATTERN } from './nowtrades-footer.mjs';
import {
  DESKTOP_NAV_PATTERN,
  MOBILE_NAV_PATTERN,
  renderDesktopNav,
  renderMobileNav,
} from './site-navigation.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const publicDir = path.join(here, '..', '..', 'public');
export const articlesDir = path.join(publicDir, 'articles');
const headerSourceFile = path.join(publicDir, 'guides.html');

export const HEADER_PATTERN = /<header class="ef-header"[\s\S]*?<\/header>/;
export const BOTTOM_NAV_PATTERN = /<nav aria-label="Mobile bottom navigation"[\s\S]*?<\/nav>/;
export const FOOTER_PATTERN = SITE_FOOTER_PATTERN;

export { BOTTOM_NAV_MARKUP };
export const FOOTER_MARKUP = SITE_FOOTER;

export const NOTIFICATION_DROPDOWN_MARKUP = `<!-- Notification dropdown: pre-rendered here, shown and hidden by notifications.js. -->
<div id="notification-dropdown" class="notification-dropdown" hidden aria-hidden="true" style="display: none;">
<div class="notification-header">
<h3>Notifications</h3>
<button class="notification-mark-all" id="notification-mark-all-read" type="button">Mark all as read</button>
</div>
<div class="notification-list"></div>
<div class="notification-footer">
<a href="/notifications" rel="nofollow" class="notification-view-all">View all</a>
</div>
</div>`;

/**
 * The scripts the shared header needs, in the order it needs them.
 *
 * Every article renders the header's notification bell, and not one of the 34
 * loaded notifications.js, so on an article the bell was a control that did
 * nothing: no dropdown opened, no count ever appeared. Twenty-six of them even
 * shipped the dropdown markup for the script that was not there.
 *
 * websocket-client.js is deliberately absent. Eighteen articles loaded it, but
 * it only defines window.WebSocketClient and nothing on an article ever
 * constructs one — notifications.js loads socket.io itself. It was a download
 * with no reader.
 */
export const HEADER_SCRIPTS = [
  '/assets/js/utils/auth-state.js?v=7db0ea13518c',
  footerAsset('/assets/js/burger-menu.js'),
  footerAsset('/assets/js/navbar.js'),
  '/assets/js/notifications.js?v=2.0.4',
];

export const HEADER_SCRIPTS_MARKUP = HEADER_SCRIPTS.map(
  src => `<script defer="" src="${src}"></script>`
).join('\n');

// Matches the contiguous run of those tags, plus websocket-client.js so the run
// is consumed whole rather than leaving an orphan behind the replacement.
const HEADER_SCRIPTS_PATTERN =
  /(?:<script[^>]*src="\/assets\/js\/(?:utils\/auth-state|burger-menu|navbar|websocket-client|notifications)\.js(?:\?v=[\w.]+)?"[^>]*><\/script>\s*)+/;

/**
 * Refuse to touch a block whose match is not a single, balanced element.
 *
 * Every pattern here is anchored on a tag that does not nest inside itself, so a
 * non-greedy match cannot stop early and truncate the block. This re-proves that
 * for every file on every run rather than trusting it: a truncated match would
 * silently delete the rest of the page.
 * @param {string} matched The matched block.
 * @param {{name: string, tag: string}} block The block definition.
 * @param {string} file The file being processed.
 * @returns {void} Nothing.
 */
export function assertSafe(matched, block, file) {
  const opens = matched.match(new RegExp(`<${block.tag}[\\s>]`, 'g'))?.length ?? 0;
  const closes = matched.split(`</${block.tag}>`).length - 1;
  const divOpens = matched.split('<div').length - 1;
  const divCloses = matched.split('</div>').length - 1;

  if (opens !== 1 || closes !== 1 || divOpens !== divCloses) {
    throw new Error(
      `${file}: refusing to replace the ${block.name} — matched markup is not a single balanced ` +
        `<${block.tag}> (${opens} open, ${closes} close, ${divOpens} <div> vs ${divCloses} </div>).`
    );
  }
}

/**
 * Read the canonical site header out of guides.html.
 * @returns {Promise<string>} The header markup.
 */
export async function readCanonicalHeader() {
  const source = await readFile(headerSourceFile, 'utf8');
  const match = source.match(HEADER_PATTERN);

  if (!match) {
    throw new Error(
      'guides.html: no <header class="ef-header"> found to use as the canonical header.'
    );
  }

  assertSafe(match[0], { name: 'site header', tag: 'header' }, 'guides.html');

  // Articles belong to the Guides section, so their generated chrome starts
  // with the same current section before the shared runtime recomputes it.
  return match[0]
    .replace(DESKTOP_NAV_PATTERN, () => renderDesktopNav('      ', '/guides'))
    .replace(MOBILE_NAV_PATTERN, () => renderMobileNav('    ', '/guides'));
}

/**
 * Locate the notification dropdown by walking div tags rather than matching.
 *
 * The other three blocks are anchored on a tag that cannot nest inside itself,
 * so a non-greedy pattern is provably safe for them. The dropdown is a <div> of
 * nested <div>s: `<div id="notification-dropdown"[\s\S]*?</div>` stops at the
 * first inner close and would have truncated the block in all 34 articles,
 * deleting the rest of the page with it. Counting depth is the only honest way
 * to find where it actually ends.
 * @param {string} source The page HTML.
 * @param {string} file The file name, for error messages.
 * @returns {{start: number, end: number}|null} The span, or null when absent.
 */
export function findNotificationDropdown(source, file) {
  const opener = /<div[^>]*\sid="notification-dropdown"/g;
  const first = opener.exec(source);

  if (!first) {
    return null;
  }
  // test() continues from the lastIndex the exec above left, so this asks
  // whether a second one follows the first.
  if (opener.test(source)) {
    throw new Error(`${file}: more than one #notification-dropdown — refusing to guess which.`);
  }

  // Nine articles label the block with a comment. Take it into the span so the
  // replacement does not leave a second, differently worded one behind it.
  const preamble = source
    .slice(0, first.index)
    .match(/<!--[^>]*[Nn]otification [Dd]ropdown[\s\S]*?-->\s*$/);
  const start = preamble ? first.index - preamble[0].length : first.index;

  // Comments are skipped rather than scanned: a commented-out <div> inside the
  // block would otherwise raise the depth and never come back down, and the
  // scanner would run off the end of the document swallowing the whole page.
  const tag = /<!--[\s\S]*?-->|<div\b|<\/div>/g;
  tag.lastIndex = first.index;
  let depth = 0;

  for (let match = tag.exec(source); match; match = tag.exec(source)) {
    if (match[0].startsWith('<!--')) {
      continue;
    }
    if (match[0] === '<div') {
      depth += 1;
      continue;
    }
    depth -= 1;
    if (depth === 0) {
      return { start, end: match.index + '</div>'.length };
    }
  }

  throw new Error(`${file}: #notification-dropdown is never closed.`);
}

/**
 * Replace the notification dropdown, or add it when the page has none.
 *
 * Eight of the 34 articles had no dropdown at all, so notifications.js fell back
 * to building one at runtime — it works, but only after the script loads, and it
 * logs a warning every time. The 26 that had one carried two shapes between
 * them, neither with `type="button"` on the mark-all control.
 * @param {string} source The article HTML.
 * @param {string} file The file name, for error messages.
 * @returns {string} The article with the canonical dropdown.
 */
export function applyNotificationDropdown(source, file) {
  const span = findNotificationDropdown(source, file);

  if (span) {
    return source.slice(0, span.start) + NOTIFICATION_DROPDOWN_MARKUP + source.slice(span.end);
  }

  // It belongs immediately after the header, next to the bell that opens it.
  const closing = '</header>';
  const at = source.indexOf(closing);

  if (at < 0) {
    throw new Error(`${file}: no </header> to place the notification dropdown after.`);
  }

  const insertAt = at + closing.length;
  return `${source.slice(0, insertAt)}\n${NOTIFICATION_DROPDOWN_MARKUP}${source.slice(insertAt)}`;
}

/**
 * Replace the run of header scripts with the canonical one.
 * @param {string} source The article HTML.
 * @param {string} file The file name, for error messages.
 * @returns {string} The article with the canonical script run.
 */
export function applyHeaderScripts(source, file) {
  const matches = source.match(new RegExp(HEADER_SCRIPTS_PATTERN, 'g')) || [];

  if (matches.length === 0) {
    throw new Error(`${file}: no header script run found.`);
  }
  if (matches.length > 1) {
    // A file that loads these in two places is doing something this does not
    // model, and collapsing them would change load order.
    throw new Error(
      `${file}: header scripts appear in ${matches.length} places — refusing to rewrite them.`
    );
  }

  const run = matches[0];
  // Keep whatever trailing whitespace separated the run from what follows it.
  const trailing = run.match(/\s*$/)[0];
  return source.replace(run, () => HEADER_SCRIPTS_MARKUP + trailing);
}

/**
 * Build the block list for this run.
 * @returns {Promise<Array<{name: string, tag: string, pattern: RegExp, markup: string}>>} The blocks.
 */
export async function buildBlocks() {
  return [
    {
      name: 'site header',
      tag: 'header',
      pattern: HEADER_PATTERN,
      markup: await readCanonicalHeader(),
    },
    {
      name: 'mobile bottom navigation',
      tag: 'nav',
      pattern: BOTTOM_NAV_PATTERN,
      markup: BOTTOM_NAV_MARKUP,
    },
    {
      name: 'footer',
      tag: 'footer',
      pattern: FOOTER_PATTERN,
      markup: FOOTER_MARKUP,
    },
  ];
}

/**
 * Apply every canonical block to one article's source.
 * @param {string} source The article HTML.
 * @param {string} file The file name, for error messages.
 * @param {Array<{name: string, tag: string, pattern: RegExp, markup: string}>} blocks The blocks.
 * @returns {string} The article with canonical chrome.
 */
export function applyChrome(source, file, blocks) {
  let result = source;

  for (const block of blocks) {
    const match = result.match(block.pattern);
    if (!match) {
      throw new Error(`${file}: no ${block.name} found.`);
    }
    assertSafe(match[0], block, file);
    // Replace via a function so `$&` and friends in the markup stay literal.
    result = result.replace(block.pattern, () => block.markup);
  }

  return applySiteFooterAssets(applyHeaderScripts(applyNotificationDropdown(result, file), file));
}
