/** Ordered public options used by every NowTrades header, including static HTML. */
const PRIMARY_LINKS = [
  ['/start', 'Plan'],
  ['/suppliers', 'Find Trades'],
  ['/marketplace', 'Marketplace'],
  ['/community', 'Community'],
  ['/guides', 'Guides'],
];

const MORE_LINKS = [
  ['/exchange-info', 'Exchange'],
  ['/public-calendar', 'Trade Calendar'],
  ['/pricing', 'Pricing'],
  ['/for-suppliers', 'For Tradespeople'],
  ['/#launch-section', 'How It Works'],
  ['/#request-quotes', 'Request Quotes'],
  ['/categories', 'Browse Categories'],
  ['/locations', 'Browse Locations'],
  ['/faq', 'Help &amp; FAQ'],
];

export const DESKTOP_NAV_PATTERN = /<nav\b[^>]*class="ef-nav-desktop"[^>]*>[\s\S]*?<\/nav>/;
export const MOBILE_NAV_PATTERN = /<nav\b[^>]*class="ef-mobile-nav"[^>]*>[\s\S]*?<\/nav>/;

export function publicNavigationLinks() {
  return [...PRIMARY_LINKS, ...MORE_LINKS].map(([href, label]) => ({ href, label }));
}

function renderLink([href, label], linkClass, currentHref) {
  const current = href === currentHref ? ' aria-current="page"' : '';
  return `<a href="${href}" class="${linkClass}"${current}>${label}</a>`;
}

// These entry pages lead with the homeowner journey while retaining every destination.
const TRADE_ORDER = ['/suppliers', '/#request-quotes', '/#launch-section', '/marketplace'];
function tradeLabel([href, label]) {
  return [href, href === '/start' ? 'Plan a project' : label];
}

export function renderDesktopNav(indent = '', currentHref = null, tradePage = false) {
  const all = [...PRIMARY_LINKS, ...MORE_LINKS];
  const direct = tradePage ? TRADE_ORDER.map(path => all.find(([href]) => href === path)) : PRIMARY_LINKS;
  const overflow = tradePage ? all.filter(link => !direct.includes(link)).map(tradeLabel) : MORE_LINKS;
  const primary = direct.map(link => `  ${renderLink(link, 'ef-nav-link', currentHref)}`);
  const more = overflow.map(link => `      ${renderLink(link, 'ef-nav-link', currentHref)}`);
  return [
    '<nav class="ef-nav-desktop" aria-label="Main navigation">',
    ...primary,
    '  <details class="ef-nav-more">',
    '    <summary class="ef-nav-link">More</summary>',
    '    <div class="ef-nav-more-panel">',
    ...more,
    '    </div>',
    '  </details>',
    '</nav>',
  ].join(`\n${indent}`);
}

export function renderMobileNav(indent = '', currentHref = null, tradePage = false) {
  const publicLinks = [...PRIMARY_LINKS, ...MORE_LINKS].map(
    link => `  ${renderLink(tradePage ? tradeLabel(link) : link, 'ef-mobile-link', currentHref)}`
  );
  return [
    '<nav class="ef-mobile-nav" aria-label="Primary navigation">',
    ...publicLinks,
    '  <div class="ef-mobile-divider"></div>',
    '  <a href="/auth" id="ef-mobile-auth" class="ef-mobile-link ef-mobile-primary">Log in</a>',
    '  <a href="/auth?tab=create" id="ef-mobile-signup" class="ef-mobile-link">Sign Up</a>',
    '  <a href="/dashboard" rel="nofollow" id="ef-mobile-dashboard" class="ef-mobile-link" style="display: none;">Dashboard</a>',
    '  <a href="/settings" rel="nofollow" id="ef-mobile-settings" class="ef-mobile-link" style="display: none;">Settings</a>',
    '  <a href="#" id="ef-mobile-logout" class="ef-mobile-link" style="display: none;">Log out</a>',
    '</nav>',
  ].join(`\n${indent}`);
}
