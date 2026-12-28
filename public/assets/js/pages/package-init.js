window.__EF_PAGE__ = 'package';

document.addEventListener('DOMContentLoaded', () => {
  const urlParams = new URLSearchParams(window.location.search);
  const slug = urlParams.get('slug');
  const id = urlParams.get('id') || urlParams.get('packageId');
  const pathMatch = window.location.pathname.match(/^\/package\/([^/?#]+)\/?$/);
  let pathSlug = '';
  try {
    pathSlug = pathMatch ? decodeURIComponent(pathMatch[1]) : '';
  } catch {
    /* Invalid URL. */
  }
  const previewRequested = urlParams.get('preview') === 'true';

  if (!slug && !id && !pathSlug) {
    document.getElementById('package-loading').style.display = 'none';
    document.getElementById('package-error').style.display = 'block';
    return;
  }

  // Prefer clean path/slug for SEO-friendly URLs; fall back to id-based lookup.
  const slugOrId = encodeURIComponent(pathSlug || slug || id);
  const apiPath = `/api/packages/${slugOrId}${previewRequested ? '?preview=true' : ''}`;

  // Fetch package data and current user in parallel
  Promise.all([
    fetch(apiPath, { credentials: 'same-origin', cache: 'no-store' }).then(res => {
      if (!res.ok) {
        const error = new Error('Service unavailable');
        error.status = res.status;
        throw error;
      }
      return res.json();
    }),
    fetch('/api/v1/auth/me', { credentials: 'include' })
      .then(res => (res.ok ? res.json() : { user: null }))
      .catch(() => ({ user: null })),
  ])
    .then(([data, authData]) => {
      const { package: pkg, supplier, categories } = data;
      const currentUser = authData?.user || null;
      const preview = previewRequested && data.preview === true;
      if (previewRequested && !preview) {
        const error = new Error('Service not found');
        error.status = 404;
        throw error;
      }
      if (!pkg?.id) {
        throw new Error('Invalid service response');
      }
      document.getElementById('package-preview-banner').hidden = !preview;

      document.getElementById('package-loading').style.display = 'none';
      document.getElementById('package-content').style.display = 'block';

      document.title = `${pkg.title} — NowTrades`;

      // Breadcrumb
      if (categories && categories.length > 0) {
        renderTradeCategories('breadcrumb-category', categories, true);
        // Show the category segment (hidden by default to avoid 'Home › › Package')
        const catGroup = document.getElementById('breadcrumb-category-group');
        if (catGroup) {
          catGroup.style.display = '';
        }
      }
      document.getElementById('breadcrumb-package').textContent = pkg.title;

      renderPackageGallery(pkg);

      // Title + badges
      document.getElementById('package-title').textContent = pkg.title;
      if (pkg.featured || pkg.isFeatured) {
        document.getElementById('package-featured-badge').style.display = 'inline-flex';
      }
      if (pkg.isTest) {
        document.getElementById('package-test-badge').style.display = 'inline-flex';
      }

      // Categories
      if (categories && categories.length > 0) {
        renderTradeCategories('package-categories', categories, false);
      }

      renderPackagePriceAndLocation(pkg);

      // Description
      document.getElementById('package-description').textContent =
        pkg.description || 'No description available.';

      // Tags
      if (Array.isArray(pkg.tags)) {
        const tags = document.getElementById('package-tags');
        tags.replaceChildren();
        for (const tag of pkg.tags) {
          const badge = document.createElement('span');
          badge.className = 'pkg-tag';
          badge.textContent = `#${tag}`;
          tags.append(badge);
        }
      }

      // Match the trade dashboard's supported project types. Never reinterpret
      // a retired occasion as a job the business has offered to take on.
      const projectTypes = new Map([
        ['repair', 'Repairs'],
        ['maintenance', 'Maintenance'],
        ['installation', 'Installation'],
        ['renovation', 'Renovation'],
        ['extension', 'Extensions'],
        ['new-build', 'New builds'],
        ['inspection', 'Inspections'],
        ['other', 'Other'],
      ]);
      const badges = document.getElementById('package-event-types');
      const section = document.getElementById('package-event-types-section');
      if (section && badges) {
        badges.replaceChildren();
        const types = Array.isArray(pkg.eventTypes) ? pkg.eventTypes : [];
        for (const type of new Set(types.map(value => String(value).toLowerCase()))) {
          if (!projectTypes.has(type)) {
            continue;
          }
          const badge = document.createElement('span');
          badge.className = 'pkg-event-type-pill';
          badge.textContent = projectTypes.get(type);
          badges.append(badge);
        }
        section.style.display = badges.childElementCount ? 'block' : 'none';
      }

      // ── Supplier sidebar widget ──────────────────────────────
      buildSupplierSidebar(supplier, pkg, currentUser, preview);

      // ── Package action buttons ───────────────────────────────
      wirePackageActions(pkg, supplier, currentUser, preview);
    })
    .catch(err => {
      if (window.DEBUG) {
        console.warn('Package details unavailable:', err.message);
      }
      document.getElementById('package-loading').style.display = 'none';
      document.getElementById('package-content').style.display = 'none';
      document.getElementById('package-error').style.display = 'block';
      if (err.status !== 404 && err.status !== 401 && err.status !== 403) {
        document.getElementById('package-error-title').textContent = 'Unable to load this service';
        document.getElementById('package-error-copy').textContent =
          'Check your connection and try again.';
        const retry = document.getElementById('package-retry');
        retry.hidden = false;
        retry.addEventListener('click', () => window.location.reload(), { once: true });
      }
    });
});

function isUsableSupplierProfileImageUrl(value) {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const url = value.trim();
  return /^(https?:\/\/[^\s]+|\/[^/\\:][^:]*)$/i.test(url);
}

function getSupplierProfileImage(supplier) {
  const candidates = [
    supplier?.profilePhotoUrl,
    supplier?.displayAvatarUrl,
    supplier?.avatarUrl,
    supplier?.profileImage,
    supplier?.logo,
  ];
  const imageUrl = candidates.find(isUsableSupplierProfileImageUrl);
  return typeof imageUrl === 'string' ? imageUrl.trim() : '';
}

/** Fill the sidebar avatar: the supplier's profile photo, or their initial on a colour. */
function renderSupplierAvatar(supplier) {
  // Avatar — shared initials/color logic, see
  // public/assets/js/utils/supplier-avatar.js.
  const avatarEl = document.getElementById('pkg-sup-avatar');
  const initial = window.EFSupplierAvatar.getSupplierInitials(supplier.name);
  const avatarGradient = window.EFSupplierAvatar.getSupplierAvatarGradient(supplier);

  function showAvatarInitial() {
    avatarEl.innerHTML = '';
    avatarEl.style.background = avatarGradient;
    avatarEl.textContent = initial;
  }

  const supplierProfileImage = getSupplierProfileImage(supplier);

  if (supplierProfileImage) {
    const img = document.createElement('img');
    img.src = supplierProfileImage;
    img.alt = `${supplier.name} profile photo`;
    img.addEventListener('error', showAvatarInitial);
    avatarEl.appendChild(img);
  } else {
    showAvatarInitial();
  }
}

/** Fill the category and location lines of the sidebar. */
function renderSupplierMeta(supplier) {
  // Meta (category + location)
  const metaEl = document.getElementById('pkg-sup-meta');
  // Built from text nodes: category and location are typed by the supplier, so they are never markup.
  const metaItems = [
    ['📂', supplier.category],
    ['📍', supplier.location],
  ].filter(([, value]) => value);
  metaEl.textContent = '';
  metaItems.forEach(([icon, value]) => {
    const item = document.createElement('div');
    item.className = 'pkg-sup-meta-item';
    const iconEl = document.createElement('span');
    iconEl.textContent = icon;
    item.append(iconEl, ` ${value}`);
    metaEl.appendChild(item);
  });
  if (!metaItems.length) {
    metaEl.style.display = 'none';
  }
}

/** Show the supplier's subscription tier as a badge, when they have one. */
function renderSupplierTier(supplier) {
  // Tier badge
  const tierEl = document.getElementById('pkg-sup-tier');
  const tier = supplier.subscriptionTier || supplier.subscription?.tier;
  if (tier) {
    const tierMap = {
      pro_plus: { label: 'Professional Plus', bg: '#7c3aed', icon: '💎' },
      pro: { label: 'Professional', bg: '#d97706', icon: '⭐' },
      featured: { label: 'Featured', bg: '#10283a', icon: '✨' },
    };
    const badge = tierMap[tier] || { label: tier, bg: '#6b7280', icon: '' };
    tierEl.innerHTML = `<span style="display:inline-flex;align-items:center;gap:4px;
                      background:${badge.bg};color:#fff;padding:2px 10px;
                      border-radius:20px;font-size:0.75rem;font-weight:700;">
           ${badge.icon} ${badge.label}
         </span>`;
  }
}

/** Bind one confirmed server-backed save control for a service or trade business. */
function bindShortlistToggle(btn, item, presentation, statusId) {
  const status = document.getElementById(statusId);
  const manager = window.shortlistManager;
  const showStatus = message => {
    if (status) {
      status.textContent = message;
      status.hidden = !message;
    }
  };
  const sync = () => {
    const active = manager?.hasItem(item.type, item.id) === true;
    btn.classList.toggle(presentation.activeClass, active);
    if (presentation.inactiveClass) {
      btn.classList.toggle(presentation.inactiveClass, !active);
    }
    btn.textContent = active ? '❤️ Saved' : presentation.label;
    btn.setAttribute('aria-label', active ? presentation.removeLabel : presentation.saveLabel);
    btn.setAttribute('aria-pressed', String(active));
  };
  manager?.onChange(sync);
  sync();
  btn.addEventListener('click', async () => {
    if (btn.disabled) {
      return;
    }
    btn.disabled = true;
    showStatus('');
    try {
      await manager?.ready;
      if (!manager?.isAuthenticated) {
        const returnTo = window.location.pathname + window.location.search;
        window.location.href = `/auth?redirect=${encodeURIComponent(returnTo)}&intent=save`;
        return;
      }
      const result = manager.hasItem(item.type, item.id)
        ? await manager.removeItem(item.type, item.id)
        : await manager.addItem(item);
      if (!result.success) {
        showStatus(
          result.requiresAuth
            ? 'Your session changed. Please log in and try again.'
            : 'Could not update your shortlist. Please try again.'
        );
        return;
      }
      sync();
    } finally {
      btn.disabled = false;
    }
  });
}

function wireSaveClick(saveBtn, supplier, supplierProfileImage, supplierProfileHref) {
  bindShortlistToggle(
    saveBtn,
    {
      type: 'supplier',
      id: supplier.id,
      name: supplier.name,
      category: supplier.category || '',
      location: supplier.location || '',
      imageUrl: supplierProfileImage,
      href: supplierProfileHref,
    },
    {
      activeClass: 'sp-btn--shortlist-active',
      inactiveClass: 'sp-btn--shortlist',
      label: '♡ Save business',
      saveLabel: 'Save business to shortlist',
      removeLabel: 'Remove from shortlist',
    },
    'pkg-business-status'
  );
}

/** Set up the message button: unavailable, own listing, or a quick-compose to the supplier. */
function wireMessageButton(supplier, pkg, currentUser, isSupplierFallback, supplierProfileImage) {
  // Message button — wire up QuickComposeV4
  const msgBtn = document.getElementById('pkg-message-btn');
  const isOwnSupplier =
    currentUser && supplier.ownerUserId && currentUser.id === supplier.ownerUserId;

  if (isSupplierFallback) {
    msgBtn.disabled = true;
    msgBtn.setAttribute('aria-label', 'Supplier contact is currently unavailable');
    msgBtn.style.opacity = '0.45';
    msgBtn.style.cursor = 'not-allowed';
    msgBtn.textContent = 'Contact unavailable';
  } else if (isOwnSupplier) {
    // Supplier viewing their own package — disable message button
    msgBtn.disabled = true;
    msgBtn.setAttribute('aria-label', 'This is your own listing');
    msgBtn.style.opacity = '0.45';
    msgBtn.style.cursor = 'not-allowed';
    msgBtn.textContent = '✉️ Your listing';
  } else {
    if (supplier.ownerUserId) {
      msgBtn.dataset.recipientId = supplier.ownerUserId;
    }
    msgBtn.dataset.contextType = 'package';
    msgBtn.dataset.contextId = pkg.id || '';
    msgBtn.dataset.contextTitle = pkg.title || '';
    if (supplierProfileImage) {
      msgBtn.dataset.contextImage = supplierProfileImage;
    }

    // Auth gate for message button (before QuickComposeV4 fires)
    msgBtn.addEventListener('click', e => {
      const mgr = window.shortlistManager;
      if (!mgr || !mgr.isAuthenticated) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const returnTo = window.location.pathname + window.location.search;
        window.location.href = `/auth?redirect=${encodeURIComponent(returnTo)}&intent=message`;
      }
    });
  }
}

/**
 * Populate and wire the supplier sidebar widget.
 * Mirrors the Save / View Profile / Message pattern from the suppliers page.
 */
function buildSupplierSidebar(supplier, pkg, currentUser, preview = false) {
  const sidebar = document.getElementById('pkg-supplier-sidebar');
  if (!sidebar || !supplier) {
    return;
  }

  renderSupplierAvatar(supplier);
  const supplierProfileImage = getSupplierProfileImage(supplier);

  // Name
  document.getElementById('pkg-sup-name').textContent = supplier.name || 'Supplier';

  // Blurb
  const blurbEl = document.getElementById('pkg-sup-blurb');
  const blurb = supplier.blurb || supplier.description_short || '';
  if (blurb) {
    blurbEl.textContent = blurb;
  } else {
    blurbEl.style.display = 'none';
  }

  renderSupplierTier(supplier);

  renderSupplierMeta(supplier);

  if (preview) {
    sidebar.querySelector('.pkg-sup-actions').hidden = true;
    sidebar.style.display = '';
    return;
  }

  // View Profile link
  const viewBtn = document.getElementById('pkg-view-profile-btn');
  const isSupplierFallback = supplier.isPackageSupplierFallback === true;
  let supplierProfileHref = '/suppliers';
  if (isSupplierFallback) {
    viewBtn.href = '/suppliers';
    viewBtn.textContent = 'Browse tradespeople';
    viewBtn.setAttribute('aria-label', 'Browse available tradespeople');
    if (!blurb) {
      blurbEl.textContent =
        'Supplier profile details are currently unavailable, but this service information is still available.';
      blurbEl.style.display = '';
    }
  } else if (supplier.id) {
    supplierProfileHref = window.EventFlowSupplierLink
      ? window.EventFlowSupplierLink.supplierProfileHref(supplier)
      : supplier.publicProfilePath || '/suppliers';
    viewBtn.href = supplierProfileHref;
  }

  // Save / shortlist button
  const saveBtn = document.getElementById('pkg-save-btn');
  saveBtn.dataset.supplierId = supplier.id || '';
  saveBtn.dataset.supplierName = supplier.name || '';
  saveBtn.dataset.supplierCategory = supplier.category || '';
  saveBtn.dataset.supplierLocation = supplier.location || '';
  saveBtn.dataset.supplierImage = supplierProfileImage;

  if (isSupplierFallback) {
    saveBtn.disabled = true;
    saveBtn.style.opacity = '0.45';
    saveBtn.style.cursor = 'not-allowed';
    saveBtn.textContent = 'Supplier unavailable';
    saveBtn.setAttribute('aria-label', 'Supplier profile is currently unavailable');
  }

  if (!isSupplierFallback) {
    wireSaveClick(saveBtn, supplier, supplierProfileImage, supplierProfileHref);
  }

  wireMessageButton(supplier, pkg, currentUser, isSupplierFallback, supplierProfileImage);

  // Show the sidebar
  sidebar.style.display = '';

  // Attach QuickComposeV4 if loaded
  if (window.QuickComposeV4) {
    window.QuickComposeV4.attachAll();
  }
}

/**
 * Wire the "Save Package" and "Add to Plan" buttons.
 * Save Package uses shortlistManager (type='package').
 * Add to Plan navigates to /start with packageId + supplierId context.
 * Both gate behind auth when not logged in.
 * When the current user owns this package's supplier, both buttons are disabled.
 */
function wirePackageActions(pkg, supplier, currentUser, preview = false) {
  const savePkgBtn = document.getElementById('pkg-save-package-btn');
  const addPlanBtn = document.getElementById('pkg-add-to-plan-btn');
  if (!savePkgBtn || !addPlanBtn) {
    return;
  }

  if (preview) {
    savePkgBtn.closest('.pkg-action-row').hidden = true;
    return;
  }
  const isOwnSupplier =
    currentUser && supplier && supplier.ownerUserId && currentUser.id === supplier.ownerUserId;

  if (isOwnSupplier) {
    // Supplier viewing their own package — disable plan/save actions
    [savePkgBtn, addPlanBtn].forEach(btn => {
      btn.disabled = true;
      btn.style.opacity = '0.45';
      btn.style.cursor = 'not-allowed';
    });
    addPlanBtn.textContent = 'Your listing';
    savePkgBtn.textContent = 'Your listing';
    return;
  }

  const rawPrice = pkg.price_display ?? pkg.price;
  bindShortlistToggle(
    savePkgBtn,
    {
      type: 'package',
      id: pkg.id,
      name: pkg.title,
      category: supplier?.category || '',
      location: pkg.location || '',
      priceHint: rawPrice === undefined || rawPrice === null ? '' : String(rawPrice),
      href: `/package/${encodeURIComponent(pkg.slug || pkg.id)}`,
    },
    {
      activeClass: 'pkg-btn--save-active',
      label: '♡ Save service',
      saveLabel: 'Save this service',
      removeLabel: 'Remove this service from saved',
    },
    'pkg-action-status'
  );

  // Add to Plan handler
  addPlanBtn.addEventListener('click', () => {
    const query = new URLSearchParams();
    if (pkg.id) {
      query.set('packageId', pkg.id);
    }
    if (supplier?.id) {
      query.set('supplierId', supplier.id);
    }
    window.location.href = `/start?${query.toString()}`;
  });
}

/** Render trade names as text, preserving the category registry's link policy. */
function renderTradeCategories(id, categories, breadcrumb) {
  const target = document.getElementById(id);
  target.replaceChildren();
  for (const category of categories) {
    const link = document.createElement('a');
    link.href = window.EventFlowCategoryLink
      ? window.EventFlowCategoryLink.categoryHref(category)
      : `/suppliers?category=${encodeURIComponent(category.name || category.slug || '')}`;
    if (breadcrumb) {
      if (target.childElementCount) {
        target.append(' · ');
      }
      link.style.textDecoration = 'none';
      link.style.color = 'inherit';
    } else {
      link.className = 'pkg-category-pill';
    }
    link.textContent = [!breadcrumb && category.icon, category.name].filter(Boolean).join(' ');
    target.append(link);
  }
}

/** Render gallery images, excluding old placeholder photos. */
function renderPackageGallery(pkg) {
  // Gallery — prefer resolvedGallery (pre-normalised by API, each item has a
  // guaranteed `url` field and placeholder entries removed) over the raw gallery.
  // When resolvedGallery is absent (older API or cached response) fall back to
  // the raw gallery with our own filtering.
  const rawGallery = pkg.resolvedGallery || pkg.gallery || [];
  const PLACEHOLDER_PATH = '/assets/images/placeholders/';
  const validGalleryImages = rawGallery.filter(img => {
    if (!img) {
      return false;
    }
    const url =
      typeof img === 'string'
        ? img
        : img.url || img.src || img.path || img.image || img.originalUrl || img.thumbnail || '';
    return url && !url.includes(PLACEHOLDER_PATH);
  });
  // Use filtered gallery; if empty, fall back to pkg.image (already normalised by API).
  const galleryImages =
    validGalleryImages.length > 0
      ? validGalleryImages
      : pkg.image && !pkg.image.includes(PLACEHOLDER_PATH)
        ? [{ url: pkg.image }]
        : [];
  if (galleryImages.length > 0 && typeof window.PackageGallery?.mount === 'function') {
    window.PackageGallery.mount('package-gallery-container', galleryImages);
  }
}

/** Render the advertised price and public location. */
function renderPackagePriceAndLocation(pkg) {
  // Price + location
  const rawPrice = pkg.price_display || pkg.price;
  const formatted = rawPrice
    ? /^\d+(\.\d+)?$/.test(String(rawPrice))
      ? `£${rawPrice}`
      : rawPrice
    : null;
  const priceEl = document.getElementById('package-price');
  if (priceEl) {
    if (formatted) {
      priceEl.textContent = formatted;
      priceEl.classList.remove('price-not-set');
    } else {
      priceEl.textContent = 'Price not set';
      priceEl.classList.add('price-not-set');
    }
  }
  if (pkg.location) {
    document.getElementById('package-location').textContent = `📍 ${pkg.location}`;
  }
}
