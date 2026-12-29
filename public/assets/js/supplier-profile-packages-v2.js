import './supplier-profile-polish.js?v=00a0a3ab93aa';

const PACKAGE_PLACEHOLDER_URL = '/assets/images/package-placeholder.webp';
const ROOT_ID = 'supplier-package-cards-root';
const requestGeneration = new WeakMap();

function getSupplierId(search = window.location.search) {
  return (
    window.EventFlowSupplierRoute?.getSupplierId() || new URLSearchParams(search).get('id') || ''
  );
}

function isDebugImages(search = window.location.search) {
  return new URLSearchParams(search).get('debugImages') === '1';
}

function endpointForSupplier(supplierId, debugImages = false, preview = false) {
  const path = `/api/supplier-profile/${encodeURIComponent(supplierId)}/package-cards`;
  const params = new URLSearchParams();
  if (debugImages) {
    params.set('debugImages', '1');
  }
  if (preview) {
    params.set('preview', 'true');
  }
  return params.size ? `${path}?${params}` : path;
}

function escapeText(value) {
  return String(value ?? '');
}

function getPackagesSection(root) {
  return root?.id === 'sp-section-packages' ? root : root?.closest?.('#sp-section-packages');
}

function setPackagesSectionVisible(root, visible) {
  const section = getPackagesSection(root);
  if (section) {
    section.style.display = visible ? '' : 'none';
  }
  root.style.display = visible ? '' : 'none';
}

function clearRoot(root) {
  root.dataset.renderer = 'v2';
  root.replaceChildren();
}

function publishState(root, state) {
  root.dataset.serviceState = state;
  root.dispatchEvent(new CustomEvent('sp:servicesState', { bubbles: true }));
}

function renderState(root, className, message, retry) {
  clearRoot(root);
  const card = document.createElement('div');
  card.className = `sp-card supplier-packages-v2 supplier-packages-v2--${className}`;
  const title = document.createElement('h2');
  title.className = 'sp-card-title';
  title.textContent = 'Services';
  const body = document.createElement('p');
  body.className = 'supplier-packages-v2__state';
  body.textContent = message;
  card.append(title, body);
  if (retry) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className =
      'ef-cta supplier-package-card-v2__action supplier-package-card-v2__action--details';
    button.textContent = 'Try again';
    button.addEventListener('click', retry);
    card.append(button);
  }
  root.append(card);
  setPackagesSectionVisible(root, true);
  publishState(root, className);
}

function createImage(item, debugImages) {
  const img = document.createElement('img');
  img.className = 'supplier-package-card-v2__image';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = escapeText(item.imageAlt || `${item.title || 'Service'} image`);
  img.src = item.imageUrl || PACKAGE_PLACEHOLDER_URL;
  img.onerror = () => {
    const currentSrc = img.getAttribute('src') || '';
    if (!currentSrc.endsWith(PACKAGE_PLACEHOLDER_URL)) {
      if (debugImages) {
        console.warn('[supplier-packages-v2] package image failed; using placeholder', {
          title: item.title,
          imageUrl: item.imageUrl,
          debug: item.debug,
        });
      }
      img.src = PACKAGE_PLACEHOLDER_URL;
    }
  };
  return img;
}

function addPackageToPlan(item, supplierId) {
  if (!item.id) {
    return;
  }
  const query = new URLSearchParams({ packageId: item.id });
  if (supplierId) {
    query.set('supplierId', supplierId);
  }
  window.location.href = `/start?${query.toString()}`;
}

function hideOwnPlanActions(root) {
  const user = window.AuthStateManager?.getUser?.() || window.__authState?.user;
  const own = user?.id && user.id === window.__supplierData?.ownerUserId;
  root.querySelectorAll('.btn-add-to-plan').forEach(button => {
    const disabled = own || button.dataset.preview === 'true' || !button.dataset.packageId;
    button.hidden = Boolean(disabled);
    button.disabled = Boolean(disabled);
  });
}

function createPackageCard(item, debugImages, fallbackSupplierId, preview = false) {
  const article = document.createElement('article');
  article.className = 'supplier-package-card-v2 sp-package-card';
  article.dataset.packageId = item.id || '';
  article.dataset.packageSlug = item.slug || '';

  const detailUrl = preview
    ? `/package?id=${encodeURIComponent(item.id || '')}&preview=true`
    : item.detailUrl ||
      (item.slug
        ? `/package/${encodeURIComponent(item.slug)}`
        : `/package?id=${encodeURIComponent(item.id || '')}`);
  const titleText = escapeText(item.title || 'Untitled service');
  const supplierId = escapeText(item.supplierId || fallbackSupplierId || '');

  const mediaLink = document.createElement('a');
  mediaLink.className = 'supplier-package-card-v2__media-link';
  mediaLink.href = detailUrl;
  mediaLink.setAttribute('aria-label', `View details for ${titleText}`);

  const media = document.createElement('div');
  media.className = 'supplier-package-card-v2__media sp-package-card__image';
  media.append(createImage(item, debugImages));
  mediaLink.append(media);

  const body = document.createElement('div');
  body.className = 'supplier-package-card-v2__body sp-package-card__body';

  const title = document.createElement('h3');
  title.className = 'supplier-package-card-v2__title sp-package-card__title';
  const titleLink = document.createElement('a');
  titleLink.className = 'supplier-package-card-v2__link';
  titleLink.href = detailUrl;
  titleLink.textContent = titleText;
  title.append(titleLink);

  const description = document.createElement('p');
  description.className = 'supplier-package-card-v2__description sp-package-card__description';
  description.textContent = escapeText(item.description || '');
  if (!description.textContent) {
    description.hidden = true;
  }

  const footer = document.createElement('div');
  footer.className = 'supplier-package-card-v2__footer sp-package-card__footer';

  const price = document.createElement('span');
  price.className = 'supplier-package-card-v2__price sp-package-card__price';
  price.textContent = escapeText(item.priceDisplay || 'Price on request');

  const actions = document.createElement('div');
  actions.className = 'supplier-package-card-v2__actions';

  const planButton = document.createElement('button');
  planButton.type = 'button';
  planButton.className =
    'ef-cta supplier-package-card-v2__action supplier-package-card-v2__action--plan btn-add-to-plan';
  planButton.textContent = 'Add to project';
  planButton.dataset.preview = String(preview);
  planButton.dataset.packageId = escapeText(item.id || '');
  planButton.dataset.supplierId = supplierId;
  planButton.setAttribute('aria-label', `Add ${titleText} to your project`);
  if (preview || !item.id) {
    planButton.hidden = true;
    planButton.disabled = true;
  }
  planButton.addEventListener('click', () => addPackageToPlan(item, supplierId));

  const detailsLink = document.createElement('a');
  detailsLink.className =
    'supplier-package-card-v2__action supplier-package-card-v2__action--details';
  detailsLink.href = detailUrl;
  detailsLink.textContent = 'View details';
  detailsLink.setAttribute('aria-label', `View details for ${titleText}`);

  if (!preview) {
    actions.append(planButton);
  }
  actions.append(detailsLink);
  footer.append(price, actions);
  body.append(title, description, footer);
  article.append(mediaLink, body);

  // Whole-card click-through: description and price have no link of their
  // own. The media/title links, "View details" and "Add to plan" keep their
  // own click behavior (excluded below).
  article.addEventListener('click', e => {
    if (e.target.closest('a, button')) {
      return;
    }
    window.location.href = detailUrl;
  });

  return article;
}

function logDebug(items) {
  if (!Array.isArray(items)) {
    return;
  }
  console.table(
    items.map(({ title, imageUrl, debug }) => ({
      title,
      imageUrl,
      imageSource: debug?.imageSource,
      candidateCount: debug?.candidateCount,
      duplicateTitleCount: debug?.duplicateTitleCount,
    }))
  );
  console.debug(
    '[supplier-packages-v2] image decisions',
    items.map(item => ({ title: item.title, imageUrl: item.imageUrl, debug: item.debug }))
  );
}

function renderPackages(root, items, options = {}) {
  clearRoot(root);
  if (!items || items.length === 0) {
    setPackagesSectionVisible(root, false);
    publishState(root, 'empty');
    return;
  }

  const supplierId = options.supplierId || getSupplierId(options.search);
  const card = document.createElement('div');
  card.className = 'sp-card sp-fade-in supplier-packages-v2';

  const title = document.createElement('h2');
  title.className = 'sp-card-title';
  title.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z"/><polyline points="16 3 12 7 8 3"/></svg> Services';

  const grid = document.createElement('div');
  grid.className = 'supplier-packages-v2__grid sp-packages-grid';
  grid.dataset.packageCount = String(items.length);
  items.forEach(item =>
    grid.append(createPackageCard(item, Boolean(options.debugImages), supplierId, options.preview))
  );

  card.append(title, grid);
  root.append(card);
  setPackagesSectionVisible(root, true);
  hideOwnPlanActions(root);
  publishState(root, 'ready');

  if (options.debugImages) {
    logDebug(items);
  }
}

async function loadSupplierPackagesV2(options = {}) {
  const root =
    options.root ||
    document.getElementById(ROOT_ID) ||
    document.getElementById('sp-section-packages');
  if (!root) {
    return null;
  }
  const generation = (requestGeneration.get(root) || 0) + 1;
  requestGeneration.set(root, generation);
  const current = () => requestGeneration.get(root) === generation;
  const supplierId = options.supplierId || getSupplierId(options.search);
  const debugImages = options.debugImages ?? isDebugImages(options.search);
  const preview =
    new URLSearchParams(options.search ?? window.location.search).get('preview') === 'true';
  if (!supplierId) {
    renderState(root, 'error', 'No trade business selected.');
    return null;
  }

  renderState(root, 'loading', 'Loading services…');
  try {
    const fetchImpl = options.fetch || window.fetch.bind(window);
    const response = await fetchImpl(endpointForSupplier(supplierId, debugImages, preview), {
      credentials: 'include',
    });
    if (!response.ok) {
      throw new Error(`Package cards request failed with ${response.status}`);
    }
    const payload = await response.json();
    if (!current()) {
      return null;
    }
    if (!Array.isArray(payload.items)) {
      throw new Error('Invalid service list response');
    }
    renderPackages(root, payload.items, { debugImages, supplierId, preview });
    return payload;
  } catch (error) {
    if (!current()) {
      return null;
    }
    if (debugImages) {
      console.error('[supplier-packages-v2] failed to load package cards', error);
    }
    renderState(root, 'error', 'Services could not be loaded. Please try again.', () =>
      loadSupplierPackagesV2(options)
    );
    return null;
  }
}

for (const name of ['sp:dataReady', '__auth-state-updated']) {
  window.addEventListener(name, () => {
    const root = document.getElementById(ROOT_ID);
    if (root) {
      hideOwnPlanActions(root);
    }
  });
}

window.EVENTFLOW_USE_SUPPLIER_PACKAGES_V2 = true;
window.SupplierProfilePackagesV2 = {
  PACKAGE_PLACEHOLDER_URL,
  endpointForSupplier,
  loadSupplierPackagesV2,
  renderPackages,
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => loadSupplierPackagesV2());
} else {
  loadSupplierPackagesV2();
}

export { PACKAGE_PLACEHOLDER_URL, endpointForSupplier, loadSupplierPackagesV2, renderPackages };
