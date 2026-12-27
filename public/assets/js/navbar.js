/**
 * EventFlow Navigation - Gold Standard JavaScript
 * Completely rebuilt from scratch with modern, accessible interactions
 */

'use strict';
(function () {
  // Load the visible website brand separately from favicon/PWA/search assets.
  // This keeps the supplied mark and supplied wordmark as independent assets.
  function ensureBrandStyles() {
    if (document.querySelector('link[data-eventflow-brand]')) {
      return;
    }

    const brandStyles = document.createElement('link');
    brandStyles.rel = 'stylesheet';
    brandStyles.href = '/assets/css/eventflow-brand.css?v=adcda546e7f3';
    brandStyles.dataset.eventflowBrand = 'true';
    document.head.appendChild(brandStyles);
  }

  ensureBrandStyles();

  // Seasonal navbar theme (Halloween, Christmas, ...). The loader asks the server
  // whether a theme is on and downloads artwork only if so, so it is inert for
  // most of the year. Loaded here so every page with this navbar gets it.
  function ensureSeasonalTheme() {
    if (window.__efSeasonalTheme || document.querySelector('script[data-eventflow-seasonal]')) {
      return;
    }

    const loader = document.createElement('script');
    loader.src = '/assets/js/seasonal-theme.js?v=1.0.1';
    loader.async = true;
    loader.dataset.eventflowSeasonal = 'true';
    document.head.appendChild(loader);
  }

  ensureSeasonalTheme();

  // Debug flag - set to false to disable console logs
  const DEBUG = false;

  // ==========================================
  // STATE MANAGEMENT
  // ==========================================

  const state = {
    isInitialized: false,
    isMobileMenuOpen: false,
    csrfToken: null,
    user: null,
    lastScrollY: 0,
    scrollThreshold: 10,
  };

  // ==========================================
  // AUTH HINT
  // ==========================================

  // The kind of account this browser last saw signed in. utils/auth-hint.js reads it from <head>
  // so the first paint already has the signed-in layout; this file keeps it up to date. It only
  // shapes the header while the server is asked who is signed in, and is never trusted for
  // anything else.
  const AUTH_HINT_KEY = 'ef_auth_hint';
  const AUTH_HINT_WIDTH_KEY = 'ef_auth_hint_w';
  const HINT_ROLES = ['customer', 'supplier'];

  // The stand-in users drawn from the hint. Tracked here rather than by a property on the user, so
  // nothing the server sends can be mistaken for one.
  const hintedUsers = new WeakSet();

  // How long the header may show the remembered account type while the server has not answered.
  // Past it the header goes back to "Log in" (without forgetting the hint, which the server's answer
  // still settles), so a visitor whose session has ended, with an auth request that stalls, can sign
  // in rather than wait. auth-hint.js uses the same figure for the early styles.
  const HINT_PATIENCE_MS = 6000;
  let hintTimer = 0;
  let keepHint = false;

  function readAuthHint() {
    try {
      const role = window.localStorage.getItem(AUTH_HINT_KEY);
      return HINT_ROLES.includes(role) ? role : '';
    } catch {
      return '';
    }
  }

  function saveAuthHint(user) {
    try {
      if (HINT_ROLES.includes(user?.role)) {
        window.localStorage.setItem(AUTH_HINT_KEY, user.role);
      } else {
        window.localStorage.removeItem(AUTH_HINT_KEY);
      }
    } catch {
      // Storage can be blocked; the header then waits for the server as before.
    }
  }

  // ==========================================
  // DOM REFERENCES
  // ==========================================

  let elements = {};

  /**
   * Remembers how wide the signed-in header actions really are on this device, so the next page can
   * reserve exactly that much before they are drawn (the width depends on the device's fonts).
   * Only the desktop layout with the Account control reserves space, so only that is measured, and
   * only for a real signed-in user: the remembered one is drawn at the reservation itself.
   */
  function rememberActionsWidth(user) {
    if (!user || hintedUsers.has(user)) {
      return;
    }
    try {
      const actions = document.querySelector('.ef-header-actions');
      const account = elements.accountMenu;
      if (
        !actions ||
        !account ||
        account.hidden ||
        !window.matchMedia('(min-width: 1280px)').matches
      ) {
        return;
      }
      const width = actions.getBoundingClientRect().width;
      if (width >= 150 && width <= 500) {
        window.localStorage.setItem(AUTH_HINT_WIDTH_KEY, width.toFixed(2));
      }
    } catch {
      // Storage can be blocked; the stylesheet's default width is used then.
    }
  }

  function initElements() {
    elements = {
      // Header
      header: document.querySelector('.ef-header'),

      // Mobile toggle
      mobileToggle: document.getElementById('ef-mobile-toggle'),
      mobileMenu: document.getElementById('ef-mobile-menu'),
      bottomMenu: document.getElementById('ef-bottom-menu'),

      // Auth elements
      authLink: document.getElementById('ef-auth-link'),
      dashboardLink: document.getElementById('ef-dashboard-link'),
      mobileAuth: document.getElementById('ef-mobile-auth'),
      mobileSignup: document.getElementById('ef-mobile-signup'),
      mobileDashboard: document.getElementById('ef-mobile-dashboard'),
      mobileSettings: document.getElementById('ef-mobile-settings'),
      mobileLogout: document.getElementById('ef-mobile-logout'),
      bottomDashboard: document.getElementById('ef-bottom-dashboard'),

      // Notifications
      notificationBtn: document.getElementById('ef-notification-btn'),
      notificationBadge: document.getElementById('ef-notification-badge'),
      bottomDashboardBadge: document.getElementById('ef-bottom-dashboard-badge'),
    };

    // Log warning if critical elements are missing
    if (!elements.header) {
      if (DEBUG) {
        console.warn('Event-Flow.co.uk navbar: .ef-header element not found');
      }
    }
  }

  // ==========================================
  // CSRF TOKEN
  // ==========================================

  async function initCsrfToken() {
    try {
      const response = await fetch('/api/v1/csrf-token', { credentials: 'include' });
      if (response.ok) {
        const data = await response.json();
        state.csrfToken = data.csrfToken;
        window.__CSRF_TOKEN__ = data.csrfToken;
      }
    } catch (error) {
      if (DEBUG) {
        console.warn('Failed to fetch CSRF token:', error);
      }
    }
  }

  // ==========================================
  // MOBILE MENU
  // ==========================================

  // NOTE: Mobile menu functionality moved to burger-menu.js
  // Legacy mobile menu code removed - now handled by standalone burger-menu.js component

  // ==========================================
  // PRIVATE LOCAL EXCHANGE PREVIEW
  // ==========================================

  const exchangePreviewLinkIds = ['ef-mobile-exchange-preview', 'ef-desktop-exchange-preview'];
  let exchangePreviewRequest = null;
  let exchangePreviewLogout = false;
  let exchangePreviewPaused = false;
  let exchangePreviewSessionChecks = 0;
  let exchangePreviewOpenSlots = '';

  function isLocalPreviewHost() {
    return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  }

  function openExchangePreviewSlots() {
    if (document.hidden) {
      return [];
    }
    const slots = [];
    const drawer = elements.mobileMenu;
    const mobileNav = drawer?.querySelector('.ef-mobile-nav');
    if (drawer?.classList.contains('open') && isPreviewPanelVisible(mobileNav)) {
      slots.push({ id: exchangePreviewLinkIds[0], panel: mobileNav, mobile: true });
    }
    const more = document.querySelector('.ef-nav-more');
    const desktopPanel = more?.querySelector('.ef-nav-more-panel');
    if (more?.open && isPreviewPanelVisible(desktopPanel)) {
      slots.push({ id: exchangePreviewLinkIds[1], panel: desktopPanel, mobile: false });
    }
    return slots;
  }

  function isPreviewPanelVisible(panel) {
    return Boolean(
      panel?.getClientRects().length && getComputedStyle(panel).visibility === 'visible'
    );
  }

  function previewSlotKey(slots) {
    return slots.map(slot => slot.id).join(',');
  }

  function clearExchangePreview() {
    exchangePreviewOpenSlots = '';
    const request = exchangePreviewRequest;
    exchangePreviewRequest = null;
    request?.abort();
    for (const id of exchangePreviewLinkIds) {
      const link = document.getElementById(id);
      if (
        link &&
        link === document.activeElement &&
        link.previousElementSibling?.getClientRects().length
      ) {
        link.previousElementSibling.focus();
      }
      link?.remove();
    }
  }

  function currentExchangePreviewUser() {
    const auth = getAuthState();
    const user = auth?.getUser?.();
    if (
      exchangePreviewLogout ||
      exchangePreviewPaused ||
      exchangePreviewSessionChecks ||
      !auth?.isAuthenticated?.()
    ) {
      return null;
    }
    if (!user?.id || !state.user || hintedUsers.has(state.user)) {
      return null;
    }
    return String(user.id) === String(state.user.id) ? String(user.id) : null;
  }

  function addExchangePreviewLink(slot, target) {
    const link = document.createElement('a');
    link.id = slot.id;
    link.className = slot.mobile ? 'ef-mobile-link' : 'ef-nav-link';
    link.setAttribute('href', target);
    link.rel = 'nofollow';
    link.textContent = target === '/exchange-admin' ? 'Exchange admin preview' : 'Exchange preview';
    if (slot.mobile) {
      slot.panel.insertBefore(link, slot.panel.querySelector('.ef-mobile-divider'));
    } else {
      slot.panel.appendChild(link);
    }
  }

  async function refreshExchangePreview() {
    if (!isLocalPreviewHost()) {
      return;
    }
    clearExchangePreview();
    const slots = openExchangePreviewSlots();
    exchangePreviewOpenSlots = previewSlotKey(slots);
    const identity = currentExchangePreviewUser();
    if (!identity || !slots.length) {
      return;
    }
    const request = new AbortController();
    exchangePreviewRequest = request;
    try {
      // No public markup, remembered role or client flag grants access. Only an
      // affirmative response from the loopback-only authenticated endpoint can.
      const response = await fetch('/api/exchange/v1/navigation', {
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: request.signal,
        headers: { Accept: 'application/json' },
      });
      const result = response.ok ? await response.json() : null;
      if (exchangePreviewRequest !== request || currentExchangePreviewUser() !== identity) {
        return;
      }
      if (result?.eligible !== true || !['/exchange', '/exchange-admin'].includes(result.target)) {
        return;
      }
      // Re-read the actual disclosure state; a closed or hidden menu never gets
      // a link from an old response, even if its request could not be aborted.
      openExchangePreviewSlots().forEach(slot => addExchangePreviewLink(slot, result.target));
      updateHeaderCurrentPage();
    } catch {
      // Unavailable, denied, malformed or cancelled: keep the ordinary menu.
    } finally {
      if (exchangePreviewRequest === request) {
        exchangePreviewRequest = null;
      }
    }
  }

  async function recheckExchangePreviewSession() {
    clearExchangePreview();
    const auth = getAuthState();
    if (!auth || exchangePreviewLogout || !openExchangePreviewSlots().length) {
      return;
    }
    exchangePreviewSessionChecks += 1;
    try {
      await auth.refresh();
    } catch {
      return;
    } finally {
      exchangePreviewSessionChecks -= 1;
    }
    refreshExchangePreview();
  }

  function initExchangePreviewNavigation() {
    if (!isLocalPreviewHost()) {
      return;
    }
    window.addEventListener('ef-menu-visibility-changed', event => {
      if (event.detail?.open) {
        refreshExchangePreview();
      } else {
        clearExchangePreview();
      }
    });
    window.addEventListener('pagehide', () => {
      exchangePreviewPaused = true;
      clearExchangePreview();
    });
    window.addEventListener('pageshow', event => {
      exchangePreviewPaused = false;
      if (event.persisted) {
        recheckExchangePreviewSession();
      }
    });
    document.addEventListener('visibilitychange', () => {
      exchangePreviewPaused = document.hidden;
      if (document.hidden) {
        clearExchangePreview();
      } else {
        recheckExchangePreviewSession();
      }
    });
    window.addEventListener('resize', () => {
      // A native More disclosure stays open across responsive layout changes.
      // Remove hidden links and recheck the newly visible menu, without making
      // a request on every ordinary resize event.
      if (previewSlotKey(openExchangePreviewSlots()) !== exchangePreviewOpenSlots) {
        refreshExchangePreview();
      }
    });
  }

  // ==========================================
  // DESKTOP ACCOUNT DISCLOSURE
  // ==========================================

  function setAccountMenuOpen(open, restoreFocus = false) {
    if (!elements.accountPanel) {
      return;
    }
    elements.accountPanel.hidden = !open;
    elements.accountToggle.setAttribute('aria-expanded', String(open));
    if (restoreFocus) {
      elements.accountToggle.focus();
    }
  }

  function updateAccountMenu(user) {
    const hasAccountMenu = Boolean(
      elements.accountMenu && ['customer', 'supplier'].includes(user?.role)
    );
    document.body.classList.toggle('ef-account-menu-enabled', hasAccountMenu);
    if (elements.accountMenu) {
      setAccountMenuOpen(false);
      elements.accountMenu.hidden = !hasAccountMenu;
    }
  }

  function initAccountMenu() {
    if (!elements.authLink || !elements.header) {
      return;
    }

    // Build the shared control once, rather than copying account markup into
    // every page. Only customer/supplier auth states reveal it.
    const menu = document.createElement('div');
    menu.className = 'ef-account-menu';
    menu.hidden = true;
    menu.innerHTML = `
      <button type="button" id="ef-account-toggle" class="ef-btn ef-btn-secondary ef-account-toggle" aria-expanded="false" aria-controls="ef-account-panel">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></svg>
        <span>Account</span>
        <svg class="ef-account-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <div id="ef-account-panel" class="ef-account-panel" hidden>
        <a href="/settings" rel="nofollow" class="ef-account-item" id="ef-account-settings">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          <span>Settings</span>
        </a>
        <button type="button" class="ef-account-item ef-account-logout" id="ef-account-logout">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M9 4H4v16h5M14 8l4 4-4 4M8 12h10"/></svg>
          <span>Log out</span>
        </button>
      </div>`;
    elements.authLink.before(menu);
    elements.accountMenu = menu;
    elements.accountToggle = menu.querySelector('#ef-account-toggle');
    elements.accountPanel = menu.querySelector('#ef-account-panel');

    elements.accountToggle.addEventListener('click', () => {
      setAccountMenuOpen(elements.accountPanel.hidden);
    });
    menu.querySelector('#ef-account-logout').addEventListener('click', () => {
      setAccountMenuOpen(false);
      logout();
    });
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !elements.accountPanel.hidden) {
        event.preventDefault();
        event.stopPropagation();
        setAccountMenuOpen(false, true);
      }
    });
    menu.addEventListener('focusout', event => {
      if (!menu.contains(event.relatedTarget)) {
        setAccountMenuOpen(false);
      }
    });
    document.addEventListener('pointerdown', event => {
      if (!menu.contains(event.target)) {
        setAccountMenuOpen(false);
      }
    });

    // A disclosure must not remain open when its desktop trigger disappears.
    window.matchMedia('(min-width: 1280px)').addEventListener('change', event => {
      const hadFocus = menu.contains(document.activeElement);
      setAccountMenuOpen(false);
      if (!event.matches && hadFocus) {
        elements.mobileToggle?.focus();
      }
    });
  }

  // ==========================================
  // SCROLL BEHAVIOR
  // ==========================================

  function initScrollBehavior() {
    if (!elements.header) {
      return;
    }

    let ticking = false;

    const updateHeaderOnScroll = () => {
      const currentScrollY = window.scrollY;

      if (currentScrollY > 50) {
        elements.header.classList.add('scrolled');
      } else {
        elements.header.classList.remove('scrolled');
      }

      state.lastScrollY = currentScrollY;
      ticking = false;
    };

    window.addEventListener(
      'scroll',
      () => {
        if (!ticking) {
          window.requestAnimationFrame(updateHeaderOnScroll);
          ticking = true;
        }
      },
      { passive: true }
    );

    // Initial check
    updateHeaderOnScroll();
  }

  // ==========================================
  // AUTH STATE MANAGEMENT
  // ==========================================

  function markNavigationInProgress() {
    window.__EF_NAVIGATING_AWAY__ = true;
  }

  function getAuthState() {
    return window.__authState || window.AuthStateManager;
  }

  async function logout() {
    // Clear even before the logout request completes or the account changes.
    exchangePreviewLogout = true;
    clearExchangePreview();
    // Clear local storage
    try {
      localStorage.removeItem('user');
      localStorage.removeItem(AUTH_HINT_KEY);
      localStorage.removeItem(AUTH_HINT_WIDTH_KEY);
      localStorage.removeItem('eventflow_onboarding_new');
      sessionStorage.clear();
      if (isLocalPreviewHost()) {
        // Also invalidate other local preview tabs even if they had no saved
        // user or role hint (for example, an administrator).
        localStorage.setItem('eventflow_logout', Date.now().toString());
      }
    } catch (error) {
      if (DEBUG) {
        console.warn('Failed to clear storage:', error);
      }
    }

    // Call logout API. A click that lands before the page's own token fetch has
    // finished must not skip the request and redirect as if signed out: the
    // session cookie would survive and the next page would still be signed in.
    if (!state.csrfToken) {
      await initCsrfToken();
    }
    if (state.csrfToken) {
      try {
        await fetch('/api/v1/auth/logout', {
          method: 'POST',
          headers: {
            'X-CSRF-Token': state.csrfToken,
          },
          credentials: 'include',
        });
      } catch (error) {
        if (DEBUG) {
          console.warn('Logout API failed:', error);
        }
      }
    }

    // Update centralized auth state
    const authState = getAuthState();
    if (authState) {
      authState.logout();
    }

    // Redirect to home
    window.location.href = `/?t=${Date.now()}`;
  }

  /** Stops showing the remembered account type, keeping the hint for the server's answer to settle. */
  function giveUpHint() {
    keepHint = true;
    try {
      updateAuthUI(null);
    } finally {
      keepHint = false;
    }
  }

  /**
   * Called as the header is drawn for `user`. The remembered account type (a user in `hintedUsers`)
   * is drawn while the server is still being asked and changes nothing here; the server's answer
   * (or null) settles the header: the early state from auth-hint.js is no longer needed, the next
   * page remembers this answer, and how wide the real actions are is noted for the next page.
   */
  function settleAuthHint(user) {
    if (hintedUsers.has(user)) {
      return;
    }
    window.clearTimeout(hintTimer);
    document.documentElement.classList.remove('ef-hint-in');
    if (!keepHint) {
      saveAuthHint(user);
    }
  }

  const bottomShortcuts = {
    quotes: ['/#request-quotes', 'Quotes', 'Request quotes', 'M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.4-3.6A8.5 8.5 0 1 1 21 11.5ZM8 11h8M8 15h5'],
    trades: ['/suppliers', 'Trades', 'Find trades', 'M21 21l-4.3-4.3M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z'],
    categories: ['/categories', 'Categories', 'Browse categories', 'M3 5h5v5H3zM3 14h5v5H3zM12 7.5h9M12 16.5h9'],
    plan: ['/start', 'Plan', 'Plan your project', 'M8 4H5v17h14V4h-3M8 3h8v4H8zM8 12h8M8 16h5'],
    guides: ['/guides', 'Guides', 'View guides', 'M4 19a2 2 0 0 1 2-2h14M6 3h14v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z'],
    dashboard: ['/dashboard', 'Dashboard', 'Go to dashboard', 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
  };

  function drawBottomTab(link, key, href, accessibleLabel) {
    const [, visibleLabel, label, path] = bottomShortcuts[key];
    link.href = href;
    link.setAttribute('aria-label', accessibleLabel || label);
    if (link.dataset.bottomTab === key) {
      return;
    }
    link.dataset.bottomTab = key;

    const svgNamespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNamespace, 'svg');
    for (const [name, value] of Object.entries({
      'aria-hidden': 'true',
      class: 'ef-bottom-icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'stroke-width': '2',
    })) {
      svg.setAttribute(name, value);
    }
    const line = document.createElementNS(svgNamespace, 'path');
    line.setAttribute('d', path);
    svg.append(line);
    const caption = document.createElement('span');
    caption.className = 'ef-bottom-label';
    caption.textContent = visibleLabel;
    link.prepend(svg, caption);
    for (const old of Array.from(link.children).slice(2)) {
      if (old.id !== 'ef-bottom-dashboard-badge') {
        old.remove();
      }
    }
  }

  function syncBottomNavigation(role, dashboardUrl = '/dashboard') {
    const bar = document.querySelector('.ef-bottom-nav');
    const menu = bar?.querySelector('#ef-bottom-menu');
    if (!menu) {
      return;
    }
    // This rail is for fast actions. Settings and the full set of destinations
    // remain in the existing drawer; do not replace its button or listeners.
    bar.querySelector('#ef-bottom-settings')?.remove();
    const tabs = Array.from(bar.querySelectorAll('a.ef-bottom-link:not([id])'));
    const keys = role === 'customer' ? ['plan', 'trades', 'guides'] : ['quotes', 'trades', 'categories'];
    keys.forEach((key, index) => {
      const link = tabs[index] || document.createElement('a');
      link.classList.add('ef-bottom-link');
      if (!link.isConnected) {
        bar.insertBefore(link, menu);
      }
      const isTradeQuotes = key === 'quotes' && role === 'supplier';
      drawBottomTab(
        link,
        key,
        isTradeQuotes ? '/dashboard/supplier#sdh-enquiries' : bottomShortcuts[key][0],
        isTradeQuotes ? 'Quotes and enquiries' : undefined
      );
    });
    tabs.slice(keys.length).forEach(link => link.remove());

    let dashboard = bar.querySelector('#ef-bottom-dashboard');
    if (!dashboard) {
      dashboard = document.createElement('a');
      dashboard.id = 'ef-bottom-dashboard';
      dashboard.className = 'ef-bottom-link';
      const badge = document.createElement('span');
      badge.id = 'ef-bottom-dashboard-badge';
      badge.className = 'ef-badge';
      badge.style.display = 'none';
      dashboard.append(badge);
    }
    if (dashboard.nextElementSibling !== menu) {
      bar.insertBefore(dashboard, menu);
    }
    drawBottomTab(dashboard, 'dashboard', dashboardUrl);
    dashboard.style.display = role ? 'flex' : 'none';
    bar.classList.toggle('logged-in', Boolean(role));
    updateBottomCurrent();
  }

  function updateBottomCurrent() {
    const normalize = path =>
      path.replace(/\/index\.html?$/i, '/').replace(/\.html?$/i, '').replace(/\/+$/, '') || '/';
    const currentPath = normalize(window.location.pathname)
      .replace(/^\/dashboard-(customer|supplier)$/, '/dashboard/$1');
    const candidates = Array.from(document.querySelectorAll('.ef-bottom-nav a[data-bottom-tab]'));
    candidates.forEach(tab => tab.removeAttribute('aria-current'));
    const available = candidates.filter(tab => tab.style.display !== 'none');
    const locationTab = available.find(tab => {
      const url = new URL(tab.href);
      return url.hash && url.hash === window.location.hash && normalize(url.pathname) === currentPath;
    });
    if (locationTab) {
      locationTab.setAttribute('aria-current', 'location');
      return;
    }
    const pageTab = available.find(tab => {
      const url = new URL(tab.href);
      if (url.hash) {
        return false;
      }
      const path = normalize(url.pathname);
      return path === currentPath || currentPath.startsWith(`${path}/`) ||
        (tab.dataset.bottomTab === 'guides' && currentPath.startsWith('/articles/'));
    });
    pageTab?.setAttribute('aria-current', 'page');
  }

  /**
   * Draws the header for `user`. A user in `hintedUsers` is the remembered account type, drawn while
   * the server is still being asked; the server's answer (or null) replaces it.
   */
  function updateAuthUI(user) {
    state.user = user;
    settleAuthHint(user);
    updateAccountMenu(user);

    // The signed-in header carries a notifications button, "Log out" and
    // "Dashboard" — roughly 190px more than the signed-out header — so the
    // width at which the desktop nav still fits differs by auth state. Expose
    // that state to CSS rather than letting the header overflow.
    document.body.classList.toggle('ef-signed-in', Boolean(user));
    if (elements.mobileSignup) {
      elements.mobileSignup.style.display = user ? 'none' : '';
    }

    if (user) {
      // User is logged in
      const dashboardUrl =
        user.role === 'admin'
          ? '/admin'
          : user.role === 'supplier'
            ? '/dashboard/supplier'
            : '/dashboard/customer';

      syncBottomNavigation(user.role || 'customer', dashboardUrl);

      // Update desktop auth link to logout
      if (elements.authLink) {
        elements.authLink.textContent = 'Log out';
        elements.authLink.href = '#';
        elements.authLink.classList.remove('ef-btn-primary');
        elements.authLink.classList.add('ef-btn-secondary');
        // Remove old click handlers and add new one
        const newAuthLink = elements.authLink.cloneNode(true);
        elements.authLink.parentNode.replaceChild(newAuthLink, elements.authLink);
        elements.authLink = newAuthLink;
        elements.authLink.addEventListener('click', e => {
          e.preventDefault();
          logout();
        });
      }

      // Show dashboard link
      if (elements.dashboardLink) {
        elements.dashboardLink.href = dashboardUrl;
        elements.dashboardLink.style.display = '';
      }

      // Update mobile auth to logout
      if (elements.mobileAuth) {
        elements.mobileAuth.textContent = 'Log in';
        elements.mobileAuth.style.display = 'none';
      }

      // Show mobile dashboard
      if (elements.mobileDashboard) {
        elements.mobileDashboard.href = dashboardUrl;
        elements.mobileDashboard.style.display = '';
      }

      // Show mobile settings
      if (elements.mobileSettings) {
        elements.mobileSettings.style.display = '';
      }

      // Show mobile logout
      if (elements.mobileLogout) {
        elements.mobileLogout.style.display = '';
        // Remove old click handlers and add new one
        const newMobileLogout = elements.mobileLogout.cloneNode(true);
        elements.mobileLogout.parentNode.replaceChild(newMobileLogout, elements.mobileLogout);
        elements.mobileLogout = newMobileLogout;
        elements.mobileLogout.addEventListener('click', e => {
          e.preventDefault();
          logout();
        });
      }

      // Re-run active-page highlighting now that dashboard href is resolved
      setCurrentPage();

      // Show notification bell ONLY when logged in (desktop)
      // Re-query DOM to ensure fresh reference
      const btn = document.getElementById('ef-notification-btn');
      if (btn) {
        btn.style.display = 'flex';
      }
    } else {
      // User is logged out

      syncBottomNavigation(null);

      // Update desktop auth link
      if (elements.authLink) {
        elements.authLink.textContent = 'Log in';
        elements.authLink.href = '/auth';
        elements.authLink.classList.remove('ef-btn-secondary');
        elements.authLink.classList.add('ef-btn-primary');
        const newAuthLink = elements.authLink.cloneNode(true);
        elements.authLink.parentNode.replaceChild(newAuthLink, elements.authLink);
        elements.authLink = newAuthLink;
      }

      // Hide dashboard link
      if (elements.dashboardLink) {
        elements.dashboardLink.style.display = 'none';
      }

      // Show mobile auth
      if (elements.mobileAuth) {
        elements.mobileAuth.textContent = 'Log in';
        elements.mobileAuth.href = '/auth';
        elements.mobileAuth.style.display = '';
      }

      // Hide mobile dashboard and logout
      if (elements.mobileDashboard) {
        elements.mobileDashboard.style.display = 'none';
      }
      if (elements.mobileSettings) {
        elements.mobileSettings.style.display = 'none';
      }
      if (elements.mobileLogout) {
        elements.mobileLogout.style.display = 'none';
      }

      // Hide notification bell
      // Re-query DOM to ensure fresh reference
      const btn = document.getElementById('ef-notification-btn');
      if (btn) {
        btn.style.display = 'none';
      }
    }

    updateHeaderCurrentPage();
    rememberActionsWidth(user);
    refreshExchangePreview();
  }

  // ==========================================
  // CURRENT PAGE INDICATOR
  // ==========================================

  function headerPagePath(pathname) {
    return (
      pathname
        .replace(/\/+$/, '')
        .replace(/\/index\.html?$/i, '')
        .replace(/\.html?$/i, '') || '/'
    );
  }

  function matchesHeaderPage(destination, page) {
    return (
      destination.origin === page.origin &&
      headerPagePath(destination.pathname) === headerPagePath(page.pathname) &&
      Array.from(destination.searchParams).every(([name, value]) =>
        page.searchParams.getAll(name).includes(value)
      )
    );
  }

  function headerCurrentRank(link, page, currentSection) {
    const href = (link.getAttribute('href') || '').trim();
    if (!href || link.hidden || link.style.display === 'none') {
      return 0;
    }

    try {
      const destination = new URL(href, page);
      if (!matchesHeaderPage(destination, page)) {
        return 0;
      }
      // Section jumps represent a location within this page, and only when the
      // current fragment actually points to an existing element.
      if (href.includes('#')) {
        return currentSection && destination.hash === currentSection ? 3 : 0;
      }
      // A selected account tab is more specific than the generic sign-in URL.
      return destination.search ? 2 : 1;
    } catch {
      return 0;
    }
  }

  function setHeaderCurrentGroup(selector, page, section) {
    let current = null;
    let bestRank = 0;
    for (const link of document.querySelectorAll(selector)) {
      link.removeAttribute('aria-current');
      const rank = headerCurrentRank(link, page, section);
      if (rank > bestRank) {
        current = link;
        bestRank = rank;
      }
    }
    current?.setAttribute('aria-current', bestRank === 3 ? 'location' : 'page');
  }

  function updateHeaderCurrentPage() {
    const page = new URL(window.location.href);
    const section = page.hash && document.getElementById(page.hash.slice(1)) ? page.hash : '';
    setHeaderCurrentGroup('.ef-nav-desktop a.ef-nav-link', page, section);
    setHeaderCurrentGroup('.ef-mobile-nav a.ef-mobile-link', page, section);
  }

  function setCurrentPage() {
    const normalizePath = path => {
      if (!path) {
        return '/';
      }

      const normalized = path.replace(/index\.html?$/i, '').replace(/\/$/, '');

      return normalized || '/';
    };

    const page = new URL(window.location.href);
    const currentPath = normalizePath(page.pathname);

    // Keep key nav sections highlighted on nested routes, but never treat the
    // whole site as a child of Home.
    const pathMatches = linkPath =>
      linkPath === currentPath || (linkPath !== '/' && currentPath.startsWith(`${linkPath}/`));

    const actionDestination = link => {
      const href = link.getAttribute('href')?.trim();
      if (!href || href === '#') {
        return null;
      }
      try {
        const destination = new URL(href, page);
        const isLocalPage =
          /^https?:$/.test(destination.protocol) && destination.origin === page.origin;
        return isLocalPage ? destination : null;
      } catch {
        return null;
      }
    };

    const applyCurrentPage = selector => {
      const links = document.querySelectorAll(selector);
      links.forEach(link => {
        link.removeAttribute('aria-current');

        const destination = actionDestination(link);
        if (destination && pathMatches(normalizePath(destination.pathname))) {
          link.setAttribute('aria-current', 'page');
        }
      });
    };

    updateHeaderCurrentPage();
    applyCurrentPage('.ef-header-actions .ef-nav-link');
    applyCurrentPage('.ef-account-item');

    // Notification icon button uses button semantics, so set current state manually
    if (elements.notificationBtn) {
      const isNotificationsPage =
        currentPath === '/notifications' || currentPath === '/notifications.html';
      if (isNotificationsPage) {
        elements.notificationBtn.setAttribute('aria-current', 'page');
        elements.notificationBtn.setAttribute('aria-pressed', 'true');
      } else {
        elements.notificationBtn.removeAttribute('aria-current');
        elements.notificationBtn.removeAttribute('aria-pressed');
      }
    }
  }

  // ==========================================
  // KEYBOARD NAVIGATION
  // ==========================================

  function initKeyboardNav() {
    // Track if user is using keyboard
    document.addEventListener('keydown', e => {
      if (e.key === 'Tab') {
        document.body.classList.add('keyboard-nav');
      }
    });

    document.addEventListener('mousedown', () => {
      document.body.classList.remove('keyboard-nav');
    });
  }

  // ==========================================
  // NOTIFICATION SYNC
  // ==========================================

  function initNotificationSync() {
    const registerDashboardNav = element => {
      if (!element) {
        return;
      }

      element.addEventListener('click', () => {
        markNavigationInProgress();
      });
    };

    registerDashboardNav(elements.dashboardLink);
    registerDashboardNav(elements.mobileDashboard);

    if (elements.notificationBtn) {
      elements.notificationBtn.addEventListener('click', () => {
        const normalizedPath =
          window.location.pathname.replace(/index\.html?$/i, '').replace(/\/$/, '') || '/';
        const isNotificationsPage =
          normalizedPath === '/notifications' || normalizedPath === '/notifications.html';
        if (!isNotificationsPage) {
          elements.notificationBtn.setAttribute('aria-pressed', 'true');
        }
      });
    }

    // Sync click handler for bottom dashboard button
    if (elements.bottomDashboard) {
      elements.bottomDashboard.addEventListener('click', e => {
        if (state.user) {
          e.preventDefault();
          markNavigationInProgress();
          const dashboardUrl =
            state.user.role === 'admin'
              ? '/admin'
              : state.user.role === 'supplier'
                ? '/dashboard/supplier'
                : '/dashboard/customer';
          window.location.href = dashboardUrl;
        }
      });
    }

    // Listen for notification updates from other components
    window.addEventListener('notifications-updated', e => {
      const count = e.detail?.count || 0;

      // Update desktop notification badge
      if (elements.notificationBadge) {
        elements.notificationBadge.textContent = count;
        elements.notificationBadge.style.display = count > 0 ? 'flex' : 'none';
      }

      // Update bottom dashboard badge
      if (elements.bottomDashboardBadge) {
        elements.bottomDashboardBadge.textContent = count;
        elements.bottomDashboardBadge.style.display = count > 0 ? 'flex' : 'none';
      }
    });
  }

  // ==========================================
  // INITIALIZATION
  // ==========================================

  function labelHomeLinks() {
    document.querySelectorAll('.ef-brand').forEach(link => {
      link.setAttribute('aria-label', 'NowTrades home');
    });
  }

  async function init() {
    if (state.isInitialized) {
      return;
    }
    state.isInitialized = true;

    try {
      // Initialize DOM references
      labelHomeLinks();
      syncBottomNavigation(null);
      initElements();
      initAccountMenu();
      initExchangePreviewNavigation();

      // Initialize features
      // NOTE: Mobile menu is now handled by burger-menu.js
      // initMobileMenu(); // DISABLED - using standalone burger-menu.js instead
      initScrollBehavior();
      initKeyboardNav();
      initNotificationSync();
      window.addEventListener('hashchange', updateBottomCurrent);
      window.addEventListener('popstate', updateBottomCurrent);
      setCurrentPage();
      window.addEventListener('pageshow', updateHeaderCurrentPage);
      window.addEventListener('hashchange', updateHeaderCurrentPage);

      // Draw the signed-in header straight away when this browser was signed in on the last page,
      // rather than showing "Log in" until the server answers. It is replaced by the real answer
      // below, and by "Log in" if the session has ended.
      const hintedRole = readAuthHint();
      if (hintedRole) {
        const hintedUser = { role: hintedRole };
        hintedUsers.add(hintedUser);
        updateAuthUI(hintedUser);
        hintTimer = window.setTimeout(giveUpHint, HINT_PATIENCE_MS);
      }

      // Fetch the CSRF token alongside the auth check rather than before it: nothing here needs it,
      // and logout() fetches it itself if a click arrives first. Waiting for it delayed the header.
      initCsrfToken();

      // Setup auth state listener
      const authState = getAuthState();
      if (authState) {
        // Wait for auth state to initialize before setting up listener
        await authState.init();

        // Setup listener - this will call updateAuthUI immediately with current state
        authState.onchange(updateAuthUI);
      } else {
        // Fallback: If auth state manager not available, assume logged out
        if (DEBUG) {
          console.warn('Event-Flow.co.uk navbar: Auth state manager not found, using fallback');
        }
        updateAuthUI(null);
      }

      // Expose logout globally
      window.__eventflow_logout = logout;
      window.addEventListener('logout-requested', logout);

      // Watch for auth changes in other tabs
      window.addEventListener('storage', async event => {
        const previewInvalidation =
          isLocalPreviewHost() &&
          ['user', AUTH_HINT_KEY, 'eventflow_logout', 'eventflow_device_data_owner', null].includes(
            event.key
          );
        if (previewInvalidation) {
          clearExchangePreview();
          if (event.key === 'eventflow_logout') {
            exchangePreviewLogout = true;
          }
          exchangePreviewSessionChecks += 1;
        }
        try {
          if ((event.key === 'user' || previewInvalidation) && authState) {
            await authState.refresh();
          }
        } finally {
          if (previewInvalidation) {
            exchangePreviewSessionChecks -= 1;
          }
        }
      });

      if (DEBUG) {
        console.log('Event-Flow.co.uk Navigation initialized');
      }
    } catch (error) {
      console.error('Event-Flow.co.uk navbar initialization failed:', error);
      // Still try to show basic navbar even if auth fails
      updateAuthUI(null);
    }
  }

  // Start initialization
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
