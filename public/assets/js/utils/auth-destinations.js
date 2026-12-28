'use strict';

// CommonJS on the server, one deferred script on the sign-in page. An
// authenticated return address never chooses an origin or bypasses page auth.
(function install(root) {
  const REDIRECT_ALLOWED_PATHS = {
    admin: [
      '/exchange',
      '/exchange-info',
      '/exchange-admin',
      '/admin/community',
      '/admin',
      '/admin.html',
      '/admin-analytics',
      '/admin-analytics.html',
      '/admin-audit',
      '/admin-audit.html',
      '/admin-community',
      '/admin-community.html',
      '/admin-content',
      '/admin-content.html',
      '/admin-debug',
      '/admin-debug.html',
      '/admin-emails',
      '/admin-emails.html',
      '/admin-exports',
      '/admin-exports.html',
      '/admin-homepage',
      '/admin-homepage.html',
      '/admin-locations',
      '/admin-locations.html',
      '/admin-marketplace',
      '/admin-marketplace.html',
      '/admin-media',
      '/admin-media.html',
      '/admin-messenger',
      '/admin-messenger.html',
      '/admin-messenger-view',
      '/admin-messenger-view.html',
      '/admin-moderation',
      '/admin-moderation.html',
      '/admin-packages',
      '/admin-packages.html',
      '/admin-partners',
      '/admin-partners.html',
      '/admin-public-calendar',
      '/admin-public-calendar.html',
      '/admin-search',
      '/admin-search.html',
      '/admin-seo',
      '/admin-seo.html',
      '/admin-settings',
      '/admin-settings.html',
      '/admin-supplier-detail',
      '/admin-supplier-detail.html',
      '/admin-suppliers',
      '/admin-suppliers.html',
      '/admin-tickets',
      '/admin-tickets.html',
      '/admin-user-detail',
      '/admin-user-detail.html',
      '/admin-users',
      '/admin-users.html',
    ],
    supplier: [
      '/support',
      '/support.html',
      '/exchange',
      '/exchange-info',
      '/dashboard/supplier',
      '/dashboard-supplier.html',
      '/dashboard',
      '/dashboard.html',
      '/settings',
      '/settings.html',
      '/plan',
      '/plan.html',
      '/pricing',
      '/pricing.html',
      '/checkout',
      '/checkout.html',
      '/supplier/subscription',
      '/supplier/subscription.html',
      '/supplier/profile-customization',
      '/supplier/profile-customization.html',
      '/my-marketplace-listings',
      '/my-marketplace-listings.html',
      '/supplier/marketplace-new-listing',
      '/supplier/marketplace-new-listing.html',
      '/marketplace',
      '/marketplace.html',
      '/suppliers',
      '/suppliers.html',
      '/supplier',
      '/supplier.html',
      '/messenger/',
      '/messages',
      '/messages.html',
      '/conversation',
      '/conversation.html',
      '/notifications',
      '/notifications.html',
      '/timeline',
      '/timeline.html',
      '/budget',
      '/budget.html',
    ],
    partner: [
      '/partner/dashboard',
      '/partner/dashboard.html',
      '/partner/media-pack',
      '/partner/terms',
    ],
    customer: [
      '/support',
      '/support.html',
      '/supplier/marketplace-new-listing',
      '/supplier/marketplace-new-listing.html',
      '/exchange',
      '/exchange-info',
      '/dashboard/customer',
      '/dashboard-customer.html',
      '/dashboard',
      '/dashboard.html',
      '/settings',
      '/settings.html',
      '/plan',
      '/plan.html',
      '/pricing',
      '/pricing.html',
      '/checkout',
      '/checkout.html',
      '/my-marketplace-listings',
      '/my-marketplace-listings.html',
      '/marketplace',
      '/marketplace.html',
      '/suppliers',
      '/suppliers.html',
      '/supplier',
      '/supplier.html',
      '/messenger/',
      '/messages',
      '/messages.html',
      '/conversation',
      '/conversation.html',
      '/notifications',
      '/notifications.html',
      '/timeline',
      '/timeline.html',
      '/budget',
      '/budget.html',
      '/guests',
      '/guests.html',
      '/start',
      '/start.html',
    ],
  };
  const commonPages = [
    '/community',
    '/community/discussions',
    '/community/new',
    '/community/search',
    '/community/saved',
    '/community/following',
    '/community/guidelines',
    '/community/help',
    '/package',
    '/package.html',
    '/public-calendar',
    '/gallery',
  ];
  const detailPages = [
    /^\/community\/category\/[a-z0-9][a-z0-9-]{0,100}$/i,
    /^\/community\/member\/[a-z0-9_][a-z0-9_-]{0,80}$/i,
    /^\/community\/discussion\/[a-z0-9][a-z0-9_-]{0,127}(?:\/[a-z0-9][a-z0-9-]{0,159})?$/i,
    /^\/package\/[a-z0-9][a-z0-9_-]{0,199}$/i,
    /^\/events\/[a-z0-9][a-z0-9_-]{0,199}$/i,
    /^\/supplier\/(?:[a-z0-9][a-z0-9-]{0,160}--[a-f0-9]{16}|hensol-castle)$/i,
  ];
  const origin = 'https://nowtrades.invalid';
  function readReturn(params) {
    return params.get('redirect') || params.get('return') || params.get('returnTo') || '';
  }
  function defaultFor(role) {
    if (role === 'admin') {
      return '/admin';
    }
    if (role === 'supplier') {
      return '/dashboard/supplier';
    }
    return role === 'partner' ? '/partner/dashboard' : '/dashboard/customer';
  }
  function relativePath(value) {
    if (typeof value !== 'string' || value.length > 2048) {
      return null;
    }
    const text = value.trim();
    if (
      !text.startsWith('/') ||
      text.startsWith('//') ||
      Array.from(text).some(ch => ch === '\\' || ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
    ) {
      return null;
    }
    try {
      const url = new URL(text, origin);
      return url.origin === origin ? url : null;
    } catch {
      return null;
    }
  }
  function safeTarget(value, role, plan) {
    if (!Object.hasOwn(REDIRECT_ALLOWED_PATHS, role)) {
      return null;
    }
    const url = relativePath(value);
    if (!url) {
      return null;
    }
    const page =
      REDIRECT_ALLOWED_PATHS[role].find(path => path === url.pathname) ||
      commonPages.find(path => path === url.pathname) ||
      (detailPages.some(pattern => pattern.test(url.pathname)) ? url.pathname : null);
    if (!page) {
      return null;
    }
    if (plan && !url.searchParams.has('plan')) {
      url.searchParams.set('plan', String(plan));
    }
    const query = url.searchParams.toString();
    return page + (query ? `?${query}` : '') + url.hash;
  }
  function destination(role, requested, plan) {
    return (
      safeTarget(requested, role, plan) ||
      safeTarget(defaultFor(role), role, plan) ||
      defaultFor(role)
    );
  }
  const api = Object.freeze({
    readReturn,
    defaultFor,
    safeTarget,
    destination,
    allowedPaths: REDIRECT_ALLOWED_PATHS,
  });
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.NowTradesAuthDestinations = api;
  }
})(globalThis);
