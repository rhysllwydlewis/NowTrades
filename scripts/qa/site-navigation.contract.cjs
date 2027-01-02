/** Source-only navigation release gate. Browser acceptance verifies runtime state separately. */
'use strict';

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '../..');
const PUBLIC = path.join(ROOT, 'public');
const SITE_OPTIONS = [
  ['/start', 'Plan'],
  ['/suppliers', 'Find Trades'],
  ['/marketplace', 'Marketplace'],
  ['/community', 'Community'],
  ['/guides', 'Guides'],
  ['/exchange-info', 'Exchange'],
  ['/public-calendar', 'Trade Calendar'],
  ['/pricing', 'Pricing'],
  ['/for-suppliers', 'For Tradespeople'],
  ['/#launch-section', 'How It Works'],
  ['/#request-quotes', 'Request Quotes'],
  ['/categories', 'Browse Categories'],
  ['/locations', 'Browse Locations'],
  ['/faq', 'Help & FAQ'],
];
const DESKTOP_DIRECT_COUNT = 5;
const MOBILE_ACCOUNT = new Map([
  ['ef-mobile-auth', '/auth'],
  ['ef-mobile-signup', '/auth?tab=create'],
  ['ef-mobile-dashboard', '/dashboard'],
  ['ef-mobile-settings', '/settings'],
  ['ef-mobile-logout', '#'],
]);

// These do not serve the shared website shell: redirects/compatibility,
// offline or health fallback, diagnostics, and design/test fixtures.
const STANDALONE = new Set([
  'conversation.html',
  'dashboard.html',
  'demo-loading-spinner.html',
  // The separately guarded synthetic Exchange has its own workspace shell.
  'exchange.html',
  'exchange-admin.html',
  'google-auth-diagnostics.html',
  'maintenance.html',
  'messages.html',
  'messaging-demo.html',
  'mobile-preview.html',
  'offline.html',
  'supplier-card-showcase.html',
  'test-notifications.html',
  'wedding.html',
]);
const MESSENGER = 'messenger/index.html';
const NOT_FOUND = 'templates/nowtrades-not-found.html';

function walkTemplates(directory = PUBLIC, prefix = '') {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) {
      if (relative !== 'uploads' && relative !== 'assets') {
        files.push(...walkTemplates(path.join(directory, entry.name), `${relative}/`));
      }
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      files.push(relative);
    }
  }
  return files.sort();
}

function shellScope(file) {
  if (
    STANDALONE.has(file) ||
    /^(?:admin(?:[-.]|\/)|components\/|partials\/|newsletter\/|partner\/)/.test(file)
  ) {
    return 'standalone';
  }
  if (file === MESSENGER) {
    return 'focused-messenger';
  }
  return 'shared';
}

function withTemplate(file, check) {
  // Fragment parsing is inert: scripts never execute and no resource is fetched.
  const directory = file === NOT_FOUND ? ROOT : PUBLIC;
  check(JSDOM.fragment(fs.readFileSync(path.join(directory, file), 'utf8')));
}

function exactlyOne(scope, selector) {
  const nodes = scope.querySelectorAll(selector);
  assert.equal(nodes.length, 1);
  return nodes[0];
}

function label(node) {
  return (
    node.getAttribute('aria-label') ||
    node.textContent.trim() ||
    node.querySelector('img[alt]')?.alt ||
    ''
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function links(scope, selector = 'a[href]') {
  return Array.from(scope.querySelectorAll(selector), anchor => [
    anchor.getAttribute('href'),
    label(anchor),
  ]);
}

function hasAsset(doc, selector, attribute, exactPath) {
  const assets = Array.from(doc.querySelectorAll(selector));
  return assets.some(node => node.getAttribute(attribute)?.split('?', 1)[0] === exactPath);
}

const FOOTER_GROUPS = {
  'For homeowners': [
    ['/suppliers', 'Find Trades'],
    ['/#request-quotes', 'Request Quotes'],
    ['/#launch-section', 'How It Works'],
    ['/categories', 'Browse Categories'],
    ['/locations', 'Browse Locations'],
    ['/guides', 'Project Guides'],
    ['/marketplace', 'Marketplace'],
    ['/community', 'Community'],
    ['/public-calendar', 'Trade Calendar'],
    ['/faq', 'Help & FAQs'],
  ],
  'For tradespeople': [
    ['/auth?tab=create&role=supplier', 'Join as a Trade'],
    ['/for-suppliers', 'Trade Member Benefits'],
    ['/pricing', 'Pricing'],
    ['/contact', 'Trade Support'],
  ],
  'About NowTrades': [
    ['/#about', 'About Us'],
    ['/contact', 'Contact Us'],
    ['/terms', 'Terms & Conditions'],
    ['/privacy', 'Privacy Policy'],
    ['/legal', 'Legal Hub'],
    ['/data-rights', 'Data Rights'],
    ['/community/guidelines', 'Community Guidelines'],
    ['/legal#illegal-content', 'Report Illegal Content'],
    ['/credits', 'Credits'],
  ],
};

function groups(footer) {
  return Array.from(footer.querySelectorAll('nav[aria-label]'), nav => [label(nav), links(nav)]);
}

const canonicalFooter = JSDOM.fragment(
  fs.readFileSync(path.join(PUBLIC, 'partials/nowtrades-footer.html'), 'utf8')
).querySelector('footer[data-nowtrades-footer]');
const canonicalFooterLinks = links(canonicalFooter);
const canonicalFooterGroups = groups(canonicalFooter);

const homeFooter = JSDOM.fragment(
  fs.readFileSync(path.join(PUBLIC, 'partials/nowtrades-home-footer.html'), 'utf8')
).querySelector('footer[data-nowtrades-footer]');

function verifyFooter(doc, home = false) {
  const footer = exactlyOne(doc, 'footer[data-nowtrades-footer]');
  assert.deepEqual(links(footer), home ? links(homeFooter) : canonicalFooterLinks);
  assert.deepEqual(groups(footer), home ? groups(homeFooter) : canonicalFooterGroups);
  const prefs = exactlyOne(footer, 'button[data-cookie-prefs]');
  assert.equal(prefs.type, 'button');
  assert.equal(label(prefs), 'Cookie preferences');
  assert.ok(
    hasAsset(doc, 'link[rel=stylesheet][href]', 'href', '/assets/css/nowtrades-footer.css')
  );
}

const templates = walkTemplates();
const shared = templates.filter(file => shellScope(file) === 'shared');
const focused = templates.filter(file => shellScope(file) === 'focused-messenger');
const standalone = templates.filter(file => shellScope(file) === 'standalone');

function each(files, format, run) {
  for (const file of files) {
    test(format.replace('%s', file), () => run(file));
  }
}

describe('NowTrades source navigation contracts', () => {
  test('inventory includes root, generated articles and community, role shells and focused Messenger', () => {
    const representativePages = [
      'index.html',
      'exchange-info.html',
      'articles/plan-a-kitchen-renovation.html',
      'community-discussion.html',
      'event-detail.html',
      'legal.html',
      'location.html',
      'supplier.html',
      'auth.html',
      'dashboard-customer.html',
      'dashboard-supplier.html',
      'supplier/subscription.html',
    ];
    for (const required of representativePages) {
      assert.ok(shared.includes(required), required);
    }
    assert.deepEqual(focused, [MESSENGER]);
    assert.equal(new Set(templates).size, templates.length);
    assert.ok(shared.length > 100);
  });

  each(
    [...shared, ...focused, NOT_FOUND],
    '%s has every ordered desktop and drawer option, with usable shell controls',
    file => {
      withTemplate(file, doc => {
        const header = exactlyOne(doc, 'header.ef-header');
        const desktop = exactlyOne(header, '.ef-nav-desktop');
        const more = exactlyOne(desktop, 'details.ef-nav-more');
        assert.equal(more.firstElementChild?.tagName, 'SUMMARY');
        assert.equal(label(more.firstElementChild), 'More');
        const tradePage = ['index.html', 'home-v2.html', 'home-v3.html', 'suppliers.html'].includes(file);
        const options = tradePage ? [['/start', 'Plan a project'], ...SITE_OPTIONS.slice(1)] : SITE_OPTIONS;
        const direct = ['/suppliers', '/#request-quotes', '/#launch-section', '/marketplace'];
        const ordered = tradePage ? [
          ...direct.map(destination => options.find(([href]) => href === destination)),
          ...options.filter(([href]) => !direct.includes(href)),
        ] : options;
        const count = tradePage ? direct.length : DESKTOP_DIRECT_COUNT;
        assert.deepEqual(links(desktop), ordered);
        assert.deepEqual(links(more), ordered.slice(count));
        assert.equal(
          Array.from(desktop.querySelectorAll('a[href]'))
            .slice(0, count)
            .every(anchor => !more.contains(anchor)),
          true
        );

        const toggle = exactlyOne(doc, '#ef-mobile-toggle');
        assert.equal(toggle.tagName, 'BUTTON');
        assert.equal(toggle.getAttribute('aria-expanded'), 'false');
        assert.equal(toggle.getAttribute('aria-controls'), 'ef-mobile-menu');
        const drawer = exactlyOne(header, '#ef-mobile-menu');
        const mobile = exactlyOne(drawer, '.ef-mobile-nav');
        const drawerOptions = Array.from(mobile.querySelectorAll('a[href]'))
          .filter(anchor => !MOBILE_ACCOUNT.has(anchor.id))
          .map(anchor => [anchor.getAttribute('href'), label(anchor)]);
        assert.deepEqual(drawerOptions, options);
        for (const [id, href] of MOBILE_ACCOUNT) {
          const control = exactlyOne(doc, `#${id}`);
          assert.equal(mobile.contains(control), true);
          assert.equal(control.getAttribute('href'), href);
        }
        assert.equal(doc.querySelector('#ef-mobile-settings').relList.contains('nofollow'), true);
        assert.equal(label(doc.querySelector('#ef-mobile-signup')), 'Sign Up');
        for (const id of ['ef-mobile-dashboard', 'ef-mobile-settings', 'ef-mobile-logout']) {
          const roleOnly = doc.querySelector(`#${id}`);
          assert.equal(roleOnly.hidden || roleOnly.style.display === 'none', true);
        }
        for (const nav of [desktop, mobile]) {
          const current = Array.from(nav.querySelectorAll('[aria-current="page"]'));
          assert.ok(current.length <= 1);
          assert.equal(
            current.every(anchor => !anchor.getAttribute('href')?.includes('#')),
            true
          );
        }

        assert.equal(
          hasAsset(doc, 'link[rel=stylesheet][href]', 'href', '/assets/css/navbar.css'),
          true
        );
        assert.equal(hasAsset(doc, 'script[src]', 'src', '/assets/js/burger-menu.js'), true);
        assert.equal(hasAsset(doc, 'script[src]', 'src', '/assets/js/navbar.js'), true);
        if (doc.querySelector('#ef-notification-btn')) {
          exactlyOne(doc, '#ef-notification-btn');
          exactlyOne(doc, '#notification-dropdown');
          assert.equal(hasAsset(doc, 'script[src]', 'src', '/assets/js/notifications.js'), true);
          assert.equal(
            hasAsset(doc, 'link[rel=stylesheet][href]', 'href', '/assets/css/components.css'),
            true
          );
        }
      });
    }
  );
  each(
    shared,
    '%s carries the complete canonical footer and usable synchronous guest bottom rail',
    file => {
      withTemplate(file, doc => {
        verifyFooter(doc, ['index.html', 'home-v2.html', 'home-v3.html'].includes(file));

        const rail = exactlyOne(doc, '.ef-bottom-nav');
        assert.deepEqual(
          Array.from(rail.children, child => child.id || child.getAttribute('data-bottom-tab')),
          ['quotes', 'trades', 'categories', 'ef-bottom-dashboard', 'ef-bottom-menu']
        );
        assert.deepEqual(links(rail, 'a[href]:not(#ef-bottom-dashboard)'), [
          ['/#request-quotes', 'Request quotes'],
          ['/suppliers', 'Find trades'],
          ['/categories', 'Browse categories'],
        ]);
        assert.deepEqual(
          Array.from(rail.querySelectorAll('a:not(#ef-bottom-dashboard) .ef-bottom-label'), label),
          ['Quotes', 'Trades', 'Categories']
        );
        const dashboard = exactlyOne(doc, '#ef-bottom-dashboard');
        assert.equal(rail.contains(dashboard), true);
        assert.equal(dashboard.hidden || dashboard.style.display === 'none', true);
        assert.equal(dashboard.getAttribute('href'), '/dashboard');
        const button = exactlyOne(doc, '#ef-bottom-menu');
        assert.equal(rail.contains(button), true);
        assert.equal(button.tagName, 'BUTTON');
        assert.equal(button.type, 'button');
        assert.equal(button.getAttribute('aria-controls'), 'ef-mobile-menu');
        assert.equal(button.getAttribute('aria-expanded'), 'false');
        assert.equal(label(button), 'Open menu');
        assert.equal(rail.querySelectorAll('[aria-current="page"]').length, 0);
      });
    }
  );

  each(
    [
      'partner/index.html',
      'partner/dashboard.html',
      'partner/media-pack.html',
      'partner/terms.html',
    ],
    '%s retains its own partner header but carries the same footer',
    file => withTemplate(file, verifyFooter)
  );

  test('the branded 404 carries the same canonical footer', () => {
    withTemplate(NOT_FOUND, verifyFooter);
  });

  test('the homepage footer groups trade, customer and legal destinations', () => {
    assert.deepEqual(groups(homeFooter).map(([name, items]) => [
      name, items.map(([href]) => href),
    ]), [
      ['Find a trade', ['/categories', '/locations', '/#request-quotes', '/guides']],
      ['For tradespeople', ['/auth?tab=create&role=supplier', '/pricing', '/contact', '/marketplace']],
      ['NowTrades', ['/#about', '/community', '/faq', '/contact']],
      ['Legal & safety', ['/terms', '/privacy', '/data-rights', '/legal#illegal-content']],
    ]);
  });

  test('the shared footer partial preserves the full ordered link and content union', () => {
    assert.deepEqual(canonicalFooterGroups, Object.entries(FOOTER_GROUPS));
    assert.deepEqual(canonicalFooterLinks, [
      ['/', 'NowTrades home'],
      ['https://vexi.co.uk', 'VEXI'],
      ...Object.values(FOOTER_GROUPS).flat(),
      ['#top', 'Back to top ↑'],
    ]);
  });

  each(standalone, '%s does not silently bypass the shared-header contract', file => {
    withTemplate(file, doc => assert.equal(doc.querySelector('header.ef-header'), null));
  });

  test('Messenger intentionally retains the shared header but uses its own full-height workspace', () => {
    withTemplate(MESSENGER, doc => {
      assert.equal(doc.querySelector('footer[data-nowtrades-footer]'), null);
      assert.equal(doc.querySelector('.ef-bottom-nav'), null);
    });
  });

  each(
    ['exchange.html', 'exchange-admin.html'],
    '%s retains its independently guarded Exchange workspace chrome',
    file =>
      withTemplate(file, doc => {
        assert.equal(shellScope(file), 'standalone');
        assert.equal(doc.querySelector('header.ef-header'), null);
        assert.equal(doc.querySelector('footer[data-nowtrades-footer]'), null);
        assert.equal(doc.querySelector('.ef-bottom-nav'), null);
        exactlyOne(doc, 'header');
        exactlyOne(doc, 'main');
        exactlyOne(doc, 'aside[aria-label]');
        const robots = exactlyOne(doc, 'meta[name=robots]').content;
        assert.ok(robots.split(',').includes('noindex'));
        assert.ok(robots.split(',').includes('nofollow'));
        assert.ok(robots.split(',').includes('noarchive'));
      })
  );
});
