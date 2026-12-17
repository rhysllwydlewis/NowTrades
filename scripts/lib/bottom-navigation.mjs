// The ungated rail remains usable before navbar.js or the authentication check runs.
// Signed-in roles get their own shortcuts from navbar.js.
export const BOTTOM_NAV_MARKUP = `<nav aria-label="Mobile bottom navigation" class="ef-bottom-nav" role="navigation">
  <a aria-label="Request quotes" class="ef-bottom-link" data-bottom-tab="quotes" href="/#request-quotes">
    <svg aria-hidden="true" class="ef-bottom-icon" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24"><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.4-3.6A8.5 8.5 0 1 1 21 11.5ZM8 11h8M8 15h5"></path></svg>
    <span class="ef-bottom-label">Quotes</span>
  </a>
  <a aria-label="Find trades" class="ef-bottom-link" data-bottom-tab="trades" href="/suppliers">
    <svg aria-hidden="true" class="ef-bottom-icon" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24"><path d="M21 21l-4.3-4.3M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z"></path></svg>
    <span class="ef-bottom-label">Trades</span>
  </a>
  <a aria-label="Browse categories" class="ef-bottom-link" data-bottom-tab="categories" href="/categories">
    <svg aria-hidden="true" class="ef-bottom-icon" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24"><path d="M3 5h5v5H3zM3 14h5v5H3zM12 7.5h9M12 16.5h9"></path></svg>
    <span class="ef-bottom-label">Categories</span>
  </a>
  <a aria-label="Go to dashboard" class="ef-bottom-link" data-bottom-tab="dashboard" href="/dashboard" id="ef-bottom-dashboard" style="display:none">
    <svg aria-hidden="true" class="ef-bottom-icon" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"></path></svg>
    <span class="ef-bottom-label">Dashboard</span>
    <span class="ef-badge" id="ef-bottom-dashboard-badge" style="display:none"></span>
  </a>
  <button aria-controls="ef-mobile-menu" aria-expanded="false" aria-label="Open menu" class="ef-cta ef-bottom-link" id="ef-bottom-menu" type="button">
    <svg aria-hidden="true" class="ef-bottom-icon" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18"></path></svg>
  </button>
</nav>`;

const existingRail = /<nav\b(?=[^>]*\bclass=["'][^"']*\bef-bottom-nav\b)[^>]*>[\s\S]*?<\/nav>/g;

export function normalizeBottomNavigation(html) {
  if (!/\bid=["']ef-mobile-menu["']/.test(html)) {
    return html;
  }
  return html.replace(existingRail, rail =>
    /\bid=["']ef-bottom-menu["']/.test(rail) ? BOTTOM_NAV_MARKUP : rail
  );
}
