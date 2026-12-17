/** Read-only document census for the repository's local static fixture. No sockets except loopback GET/HEAD. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const port = Number(process.env.PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw Error('Use a valid local fixture port.');
}
const local = `http://127.0.0.1:${port}`;
const canonical = new Set(['nowtrades.com', 'www.nowtrades.com']);
const oldHost = new Set(['event-flow.co.uk', 'www.event-flow.co.uk']);
const oldBrand = /\bevent[\s-]*flow(?:\.co\.uk)?\b/i;
const out = process.env.QA_DIR || 'test-results/nt-brand-census';

const directPages = [
  '/', '/about', '/auth', '/contact', '/credits', '/data-rights', '/faq', '/for-suppliers',
  '/forgot-password', '/guides', '/legal', '/marketplace', '/pricing', '/privacy',
  '/public-calendar', '/start', '/suppliers', '/terms', '/maintenance.html', '/offline.html',
];
const fixtureDetailPages = [
  '/events/spring-trade-show-static', '/package/fitted-wardrobe', '/community',
  '/community/discussions', '/community/guidelines', '/community/help', '/community/search',
  '/community/category/renovations', '/community/discussion/demo-1', '/community/member/fixture',
];
const safeArticles = fs.readdirSync('public/articles').filter(file => /^[a-z0-9-]+\.html$/.test(file));
const pages = new Set([...directPages, ...fixtureDetailPages, ...safeArticles.map(file =>
  `/articles/${file.slice(0, -5)}`
)]);
const routes = new Map();
const links = new Map();
const assets = new Map();
const permittedAsset = /^(?:\/(?:assets|messenger|supplier)\/[a-z\d_./-]+\.(?:js|mjs|css|png|jpg|jpeg|gif|svg|ico|webp|avif|webm|mp4|woff2?|ttf)|\/(?:favicon\.(?:ico|svg)|apple-touch-icon\.png|site\.webmanifest))$/i;

function readUrl(value, from) {
  if (!value || value.startsWith('#')) {
    return null;
  }
  try {
    const url = new URL(value, local + from);
    return ['http:', 'https:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function isInternal(url) {
  return url.origin === local || canonical.has(url.hostname);
}

function note(map, key, from) {
  if (!map.has(key)) {
    map.set(key, new Set());
  }
  map.get(key).add(from);
}

function inspect(html, from) {
  const dom = new JSDOM(html);
  const { document } = dom.window;
  for (const node of document.querySelectorAll('script,style,template,noscript,[hidden]')) {
    if (!node.matches('script[src]')) {
      node.remove();
    }
  }
  for (const a of document.querySelectorAll('a[href]')) {
    const url = readUrl(a.getAttribute('href'), from);
    if (url && (isInternal(url) || oldHost.has(url.hostname))) {
      note(links, oldHost.has(url.hostname) ? url.hostname + url.pathname : url.pathname, from);
    }
  }
  const fileTags = document.querySelectorAll('script[src], img[src], source[src], video[poster], link[rel=stylesheet], link[rel=icon], link[rel=apple-touch-icon], link[rel=manifest]');
  for (const node of fileTags) {
    const url = readUrl(node.getAttribute('src') || node.getAttribute('href') || node.getAttribute('poster'), from);
    if (url && isInternal(url) && permittedAsset.test(url.pathname) && !url.pathname.includes('..')) {
      note(assets, url.pathname, from);
    }
  }
  for (const node of document.querySelectorAll('img[srcset],source[srcset]')) {
    for (const candidate of node.getAttribute('srcset').split(',')) {
      const url = readUrl(candidate.trim().split(/\s+/, 1)[0], from);
      if (url && isInternal(url) && permittedAsset.test(url.pathname) && !url.pathname.includes('..')) {
        note(assets, url.pathname, from);
      }
    }
  }
  const title = document.title;
  const canonicalUrl = readUrl(document.querySelector('link[rel=canonical]')?.getAttribute('href'), from);
  const legacyCopy = oldBrand.test(document.body.textContent) || oldBrand.test(title);
  dom.window.close();
  return { title, canonicalHost: canonicalUrl?.hostname || '', legacyCopy };
}

async function request(target, method) {
  // Never follow a redirect or call provider destinations. The pause keeps this sequential crawl bounded.
  await new Promise(done => setTimeout(done, 18));
  return fetch(local + target, {
    method, redirect: 'manual', signal: AbortSignal.timeout(5000),
  });
}

async function pageRecord(target) {
  const result = await request(target, 'GET');
  const base = { status: result.status, title: '', canonicalHost: '', legacyCopy: false };
  const responseType = result.headers.get('content-type') || '';
  if (result.headers.get('x-nowtrades-fixture-fallback')) {
    return { ...base, outcome: 'fixture catch-all' };
  }
  if (result.status === 410) {
    return { ...base, outcome: 'retired 410' };
  }
  if (result.status >= 300 && result.status < 400) {
    const redirect = readUrl(result.headers.get('location'), target);
    return { ...base, outcome: 'redirect', title: isInternalOrBlank(redirect) };
  }
  if (!result.ok || !responseType.includes('text/html')) {
    return { ...base, outcome: 'not served as HTML' };
  }
  return { ...base, outcome: 'served HTML', ...inspect(await result.text(), target) };
}

function isInternalOrBlank(url) {
  return url && isInternal(url) ? url.pathname : '';
}

function classifyLink(target) {
  if (routes.has(target)) {
    return routes.get(target).outcome;
  }
  if (!target.startsWith('/')) {
    return 'old-site host';
  }
  if (/^\/(?:admin|dashboard|partner|supplier\/(?:marketplace-new-listing|profile-customization|subscription)|community\/new|plan|budget|timeline|settings|messages|messenger|notifications|my-marketplace-listings)(?:[/-]|$)/.test(target)) {
    return 'private or role-dependent; not requested';
  }
  if (/^\/(?:api|checkout|payment|verify|reset|newsletter|unsubscribed)(?:[/-]|$)/.test(target)) {
    return 'action, state or token route; not requested';
  }
  return 'not in verified local route map; unverified';
}

function writeTable(name, headers, rows) {
  const table = [headers, ...rows].map(row => row.map(value => String(value)
    .replace(/\s+/g, ' ').trim().replace(/^([=+@-])/, "'$1")).join('\t')).join('\n');
  fs.writeFileSync(path.join(out, `${name}.tsv`), `${table}\n`);
}

async function run() {
  const marker = await request('/api/health', 'GET');
  if (!marker.ok || (await marker.json()).mode !== 'static') {
    throw Error('Refusing to crawl a listener other than the static fixture.');
  }
  fs.mkdirSync(out, { recursive: true });
  for (const target of pages) {
    routes.set(target, await pageRecord(target));
  }
  const checkedAssets = [];
  for (const [target, sources] of assets) {
    const response = await request(target, 'HEAD');
    const type = response.headers.get('content-type') || '';
    const available = response.ok && !response.headers.get('x-nowtrades-fixture-fallback') &&
      !type.includes('text/html');
    checkedAssets.push([target, available ? 'served asset' : 'missing or wrong type',
      response.status, type, Array.from(sources).join(' ')]);
  }
  writeTable('routes', ['route', 'HTTP', 'outcome', 'title or redirect target', 'canonical host', 'legacy copy signal'],
    Array.from(routes, ([route, r]) => [route, r.status, r.outcome, r.title, r.canonicalHost, r.legacyCopy]));
  writeTable('links', ['target without query', 'fixture classification', 'source routes'],
    Array.from(links, ([target, sources]) => [target, classifyLink(target), Array.from(sources).join(' ')]).sort());
  writeTable('assets', ['asset', 'fixture classification', 'HTTP', 'content type', 'source routes'], checkedAssets.sort());
  console.log(JSON.stringify({
    inspectedRoutes: routes.size,
    servedHtml: Array.from(routes.values()).filter(r => r.outcome === 'served HTML').length,
    legacyCopySignals: Array.from(routes.values()).filter(r => r.legacyCopy).length,
    uniqueInternalOrLegacyLinks: links.size,
    uniqueAssetTargets: checkedAssets.length,
    missingAssets: checkedAssets.filter(row => row[1] !== 'served asset').length,
  }));
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
