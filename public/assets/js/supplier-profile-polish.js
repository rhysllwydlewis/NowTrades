import './supplier-profile-theme-owner.js?v=2815f7f77cf3';
export * from './supplier-profile-polish-base.js?v=4a7a4e08f59e';

const PROFILE_THEME_STYLESHEET_ID = 'supplier-profile-theme-styles';
const PROFILE_THEME_STYLESHEET_HREF = '/assets/css/supplier-profile-theme.css?v=4b284156a91b';

// Preset, category and mode definitions and the effective-theme resolver are
// shared with the server and the other editors (shared/supplier-theme-core.js,
// loaded as a classic script before this module).
const sharedTheme = globalThis.EFSupplierTheme;

const DETAIL_ICONS = Object.freeze({
  category:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><circle cx="8" cy="8" r="1.2"/></svg>',
  location:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 5.5-8 11-8 11S4 15.5 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  rating:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9L12 3Z"/></svg>',
  'price range':
    '<svg viewBox="0 0 24 24" aria-hidden="true"><text x="12" y="18" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="17" font-weight="600" fill="currentColor">£</text></svg>',
  since:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>',
});

function ensureStylesheet(id, href) {
  let link = document.getElementById(id);
  if (!link) {
    link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    document.head.appendChild(link);
  }
  if (link.getAttribute('href') !== href) {
    link.href = href;
  }
  return link;
}

function ensureCurrentProfileStylesheets() {
  // The polish stylesheet itself is owned by supplier-profile-polish-base.js's
  // loadProfilePolishStylesheet(), which this module re-exports and which
  // always runs first (ES module evaluation order: the static
  // `export * from './supplier-profile-polish-base.js?v=4a7a4e08f59e'` above finishes
  // executing before this file's own top-level code does). A second,
  // independently-versioned href here previously fought that one and reset
  // the browser back onto the old cached stylesheet URL on every theme
  // apply — see the regression this replaced.
  ensureStylesheet(PROFILE_THEME_STYLESHEET_ID, PROFILE_THEME_STYLESHEET_HREF);
}

function normaliseHex(value) {
  const candidate = String(value || '')
    .trim()
    .toLowerCase();
  return /^#[0-9a-f]{6}$/.test(candidate) ? candidate : null;
}

const normaliseThemeMode = sharedTheme.normaliseThemeMode;

// Lower-case accent, matching how this module has always emitted colours.
function resolveSupplierTheme(supplier = {}) {
  const theme = sharedTheme.resolveSupplierTheme(supplier);
  return { accent: theme.accent.toLowerCase(), source: theme.source };
}

function setThemeVariables(root, palette) {
  Object.entries(sharedTheme.ACCENT_PALETTE_VARIABLES).forEach(([name, key]) =>
    root.style.setProperty(name, palette[key])
  );
}

function applyAvatarTheme(accent) {
  const avatar = document.getElementById('hero-avatar');
  if (!avatar || avatar.classList.contains('has-profile-photo')) {
    return;
  }
  avatar.style.background = `linear-gradient(135deg, ${accent} 0%, ${sharedTheme.createAccentPalette(accent).avatarEnd} 100%)`;
}

const HERO_MODE_BY_VISUAL_KIND = Object.freeze({
  preset: 'preset',
  color: 'theme',
  category: 'category',
  default: 'theme',
});

function resolveHeroMode(supplier = {}) {
  if (supplier.bannerUrl || supplier.coverImage) {
    return 'image';
  }
  return HERO_MODE_BY_VISUAL_KIND[sharedTheme.resolveHeroVisual(supplier).kind];
}

function updateHeroThemeState(supplier, theme) {
  const root = document.documentElement;
  const heroMedia = document.querySelector('#supplier-hero .hero-media');
  const heroMode = resolveHeroMode(supplier);
  root.dataset.spHeroMode = heroMode;
  root.dataset.spThemeSource = theme.source;
  heroMedia?.classList.toggle('sp-hero-use-accent', heroMode === 'theme');
}

function polishSidebarDetails() {
  document.querySelectorAll('.sp-detail-row').forEach(row => {
    const label = String(row.querySelector('.sp-detail-row__label')?.textContent || '')
      .trim()
      .toLowerCase();
    const icon = row.querySelector('.sp-detail-row__icon');
    if (icon && DETAIL_ICONS[label]) {
      icon.innerHTML = DETAIL_ICONS[label];
      icon.dataset.spIcon = label.replace(/\s+/g, '-');
    }
  });
}

const CONTACT_ICONS = Object.freeze({
  location:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 5.5-8 11-8 11S4 15.5 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  price:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><text x="12" y="18" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="17" font-weight="600" fill="currentColor">£</text></svg>',
});

function moveHeroBadgesIntoIdentity() {
  const badges = document.getElementById('hero-badges');
  const identity = document.querySelector('.hero-identity');
  if (!badges || !identity) {
    return;
  }
  if (badges.parentElement !== identity) {
    identity.appendChild(badges);
  }
  badges.classList.add('hero-badges--identity');
}

function formatStartingPrice(supplier = {}) {
  const numeric = [
    supplier.startingPrice,
    supplier.priceFrom,
    supplier.minimumPrice,
    supplier.minPrice,
  ]
    .map(value => Number(value))
    .find(value => Number.isFinite(value) && value > 0);
  if (numeric) {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: 'GBP',
      maximumFractionDigits: 0,
    }).format(numeric);
  }
  return String(supplier.priceRange || '').trim() || null;
}

function createContactSummaryRow(label, value, iconName) {
  const row = document.createElement('div');
  row.className = 'sp-contact-summary__row';
  const icon = document.createElement('span');
  icon.className = 'sp-contact-summary__icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = CONTACT_ICONS[iconName];
  const copy = document.createElement('span');
  const labelNode = document.createElement('span');
  labelNode.className = 'sp-contact-summary__label';
  labelNode.textContent = label;
  const valueNode = document.createElement('span');
  valueNode.className = 'sp-contact-summary__value';
  valueNode.textContent = value;
  copy.append(labelNode, valueNode);
  row.append(icon, copy);
  return row;
}

function polishContactHierarchy(supplier = {}) {
  document.body?.classList.add('sp-profile-page');
  moveHeroBadgesIntoIdentity();
  const card = document.querySelector('.sp-cta-card');
  if (!card) {
    return;
  }
  card.classList.add('sp-contact-card');
  const eyebrow = card.querySelector('.sp-cta-card__name');
  if (eyebrow) {
    eyebrow.textContent = 'Contact & availability';
  }
  const title = card.querySelector('.sp-cta-card__title');
  if (title) {
    title.textContent = supplier.name ? `Plan with ${supplier.name}` : 'Plan your enquiry';
  }
  // There is no provenance for the legacy public response metric. Keep the
  // genuine location and price facts without inventing a response-time promise.
  const rows = [];
  if (supplier.location) {
    rows.push(createContactSummaryRow('Location', String(supplier.location), 'location'));
  }
  const startingPrice = formatStartingPrice(supplier);
  if (startingPrice) {
    rows.push(createContactSummaryRow('Starting from', startingPrice, 'price'));
  }
  let summary = card.querySelector('.sp-contact-summary');
  if (rows.length) {
    if (!summary) {
      summary = document.createElement('div');
      summary.className = 'sp-contact-summary';
      card.querySelector('.sp-cta-card__actions')?.before(summary);
    }
    summary.replaceChildren(...rows);
  } else {
    summary?.remove();
  }
  const button = card.querySelector('#sidebar-btn-enquiry');
  if (button) {
    button.innerHTML =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><span>Send a message</span>';
  }
  card.querySelector('.sp-cta-card__note')?.remove();
}

function applySupplierProfileTheme(supplier = window.__supplierData) {
  ensureCurrentProfileStylesheets();
  if (!supplier) {
    return null;
  }
  const theme = resolveSupplierTheme(supplier);
  const palette = sharedTheme.createAccentPalette(theme.accent);
  setThemeVariables(document.documentElement, palette);
  applyAvatarTheme(theme.accent);
  updateHeroThemeState(supplier, theme);
  polishSidebarDetails();
  polishContactHierarchy(supplier);
  document.documentElement.dataset.spThemeReady = 'true';
  return { ...theme, palette, heroMode: resolveHeroMode(supplier) };
}

function initSupplierProfileTheme() {
  ensureCurrentProfileStylesheets();
  applySupplierProfileTheme();
  window.addEventListener('sp:dataReady', event => {
    requestAnimationFrame(() => applySupplierProfileTheme(event.detail?.supplier));
  });
}

window.SupplierProfileTheme = {
  applySupplierProfileTheme,
  normaliseHex,
  normaliseThemeMode,
  resolveHeroMode,
  resolveSupplierTheme,
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSupplierProfileTheme, { once: true });
} else {
  initSupplierProfileTheme();
}

export {
  applySupplierProfileTheme,
  normaliseHex,
  normaliseThemeMode,
  resolveHeroMode,
  resolveSupplierTheme,
};
