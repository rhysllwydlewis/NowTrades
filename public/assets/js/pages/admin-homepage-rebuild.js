(async function () {
  'use strict';

  const VERSION_ORDER = ['v1', 'v2', 'v3'];
  const VERSION_FALLBACKS = {
    v1: {
      name: 'Homepage 1',
      kind: 'Original homepage',
      description: 'Original homepage layout.',
      previewPath: '/home-v1-preview',
    },
    v2: {
      name: 'Homepage 2',
      kind: 'Photo-led homepage',
      description: 'Alternate homepage layout.',
      previewPath: '/home-v2-preview',
    },
    v3: {
      name: 'Homepage 3',
      kind: 'Video-led homepage',
      description: 'Video-led homepage layout.',
      previewPath: '/home-v3-preview',
    },
  };
  const MODE_LABELS = {
    auto_pexels_photos: 'Saved Pexels photos',
    auto_pexels_videos: 'Saved Pexels videos',
    auto_pexels_mixed: 'Saved Pexels photos and videos',
    selected_pexels: 'Selected Pexels only',
    selected_with_fallback: 'Selected Pexels and uploads',
    uploads: 'Uploaded media only',
  };
  let manager = null;
  let mediaLibraries = {};
  let categories = [];
  let selectedVersion = 'v1';
  let reviewedHeroSettings = null;
  let editingCategoryId = null;
  let categorySession = null;

  function releaseCategoryForm(session) {
    if (categorySession !== session || !session) {return;}
    session.controls?.forEach(control => { control.disabled = false; });
    session.controls = null;
  }


  const selectOne = selector => document.querySelector(selector);
  const $$ = selector => Array.from(document.querySelectorAll(selector));

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value || {}));
  }

  function toast(message, type = 'success') {
    if (window.AdminShared?.showToast) {
      window.AdminShared.showToast(message, type);
      return;
    }
    showStatus(message, type === 'error');
  }

  function confirmAction(options = {}) {
    if (window.AdminShared?.showConfirmModal) {
      return window.AdminShared.showConfirmModal(options);
    }
    showStatus(options.message || options.title || 'Confirmation is unavailable.', true);
    return false;
  }

  function showStatus(message, isError = false) {
    const status = selectOne('#homepageStatus');
    status.textContent = message;
    status.hidden = false;
    status.classList.toggle('is-error', isError);
    window.clearTimeout(showStatus.timer);
    showStatus.timer = window.setTimeout(() => {
      status.hidden = true;
    }, isError ? 7000 : 4200);
  }

  async function fetchJson(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'include',
      ...options,
      headers: {
        ...(options.headers || {}),
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || data.message || 'Request failed.');
    }
    return data;
  }

  async function fetchCsrfToken() {
    const data = await fetchJson('/api/v1/csrf-token');
    return data.csrfToken;
  }

  async function verifyAdmin() {
    try {
      const data = await fetchJson('/api/v1/auth/me');
      if (!data.user || data.user.role !== 'admin') {
        window.location.href = '/auth';
      }
    } catch {
      window.location.href = '/auth';
    }
  }

  function versionConfig(version) {
    return manager?.versions?.[version] || {};
  }

  function versionName(version) {
    const savedName = versionConfig(version).tabName;
    const legacyNames = ['V1 Classic', 'V2 Modern', 'V3 Premium Video'];
    return savedName && !legacyNames.includes(savedName)
      ? savedName
      : VERSION_FALLBACKS[version]?.name || version.toUpperCase();
  }

  function versionDescription(version) {
    return versionConfig(version).description || VERSION_FALLBACKS[version]?.description || '';
  }

  function versionPreviewPath(version) {
    return VERSION_FALLBACKS[version].previewPath;
  }

  function selectedLibrary(version = selectedVersion) {
    return mediaLibraries[version] || versionConfig(version).settings?.mediaLibrary || {};
  }

  function selectedSettings(version = selectedVersion) {
    return clone(versionConfig(version).settings || {});
  }

  function selectedItems(library = selectedLibrary()) {
    const items = [...(library.selectedPexels || []), ...(library.selectedUploads || [])];
    const order = Array.isArray(library.hero?.order) ? library.hero.order.map(String) : [];
    if (!order.length) {
      return items;
    }
    const orderIndex = new Map(order.map((id, index) => [id, index]));
    return items.sort((a, b) => {
      const aIndex = orderIndex.has(String(a.id)) ? orderIndex.get(String(a.id)) : Number.MAX_SAFE_INTEGER;
      const bIndex = orderIndex.has(String(b.id)) ? orderIndex.get(String(b.id)) : Number.MAX_SAFE_INTEGER;
      return aIndex - bIndex;
    });
  }

  function mediaSummary(version) {
    const library = selectedLibrary(version);
    const items = selectedItems(library);
    const heroCount = items.filter(item => (item.assignedTargets || []).includes('hero')).length;
    const videoCount = items.filter(item => item.type === 'video').length;
    return {
      total: items.length,
      heroCount,
      videoCount,
      mode: library.mode || 'auto_pexels_mixed',
      hasPrimary: Boolean(library.hero?.selectedMediaId),
    };
  }

  function homepageStatusText(version) {
    return version === manager?.activeVersion ? 'Live' : 'Preview';
  }

  function renderVersionCards() {
    const container = selectOne('#homepageVersionCards');
    container.innerHTML = VERSION_ORDER.map(version => {
      const summary = mediaSummary(version);
      const isLive = version === manager.activeVersion;
      return `
        <article class="homepage-version-card ${isLive ? 'is-live' : ''}">
          <h3>${escapeHtml(versionName(version))}</h3>
          <p>${escapeHtml(VERSION_FALLBACKS[version].kind)}</p>
          <div class="homepage-card-meta">
            <span class="homepage-pill ${isLive ? 'is-live' : ''}">${homepageStatusText(version)}</span>
            <span class="homepage-pill">${escapeHtml(MODE_LABELS[summary.mode] || summary.mode)}</span>
            <span class="homepage-pill">${summary.total} selected</span>
            <span class="homepage-pill ${summary.videoCount ? 'is-video' : ''}">${summary.videoCount} videos</span>
            ${summary.hasPrimary ? '<span class="homepage-pill is-hero">Primary hero set</span>' : ''}
          </div>
          <p>${escapeHtml(versionDescription(version))}</p>
          <div class="homepage-card-actions">
            <button class="ef-cta btn btn-secondary" type="button" data-edit-version="${version}">Manage</button>
            <a class="ef-cta btn btn-secondary" href="${escapeHtml(isLive ? '/' : versionPreviewPath(version))}" target="_blank" rel="noopener">${isLive ? 'Open live' : 'Preview'}</a>
            <button class="ef-cta btn btn-primary" type="button" data-publish-version="${version}" ${isLive ? 'disabled' : ''}>Set live</button>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderVersionTabs() {
    const tabs = selectOne('#heroVersionTabs');
    tabs.innerHTML = VERSION_ORDER.map(version => {
      const summary = mediaSummary(version);
      const isActive = version === selectedVersion;
      const isLive = version === manager.activeVersion;
      return `
        <button class="homepage-version-tab ${isActive ? 'is-active' : ''}" type="button" data-select-version="${version}">
          <strong>${escapeHtml(versionName(version))}</strong>
          <span>${isLive ? 'Live homepage' : 'Preview only'} · ${summary.total} selected media</span>
        </button>
      `;
    }).join('');
  }

  function setFormValue(id, value) {
    const element = document.getElementById(id);
    if (element) {
      element.value = value ?? '';
    }
  }

  function setChecked(id, value) {
    const element = document.getElementById(id);
    if (element) {
      element.checked = Boolean(value);
    }
  }

  function fillHeroForm() {
    const settings = selectedSettings();
    reviewedHeroSettings = settings;
    const library = selectedLibrary();
    const collage = settings.collageWidget || {};
    const mediaTypes = library.mediaTypes || collage.mediaTypes || {};
    const hero = library.hero || {};
    selectOne('#selectedHomepageTitle').textContent = versionName(selectedVersion);
    selectOne('#selectedHomepageDescription').textContent = versionDescription(selectedVersion);
    selectOne('#selectedHomepagePreview').href =
      versionPreviewPath(selectedVersion);
    selectOne('#publishSelectedHomepage').disabled = selectedVersion === manager.activeVersion;
    selectOne('#heroManagerContext').textContent = 'The primary eligible item is shown first. If none is assigned, the built-in artwork is shown.';
    selectOne('#heroEnabledLabel').textContent = 'Use selected hero media';

    setFormValue('heroSourceMode', library.mode || 'auto_pexels_mixed');
    setChecked('heroMediaPhotos', mediaTypes.photos !== false);
    setChecked('heroMediaVideos', mediaTypes.videos === true);
    setChecked('heroEnabled', collage.enabled !== false);
    setChecked('heroAutoplay', hero.autoplay === true);
    setChecked('heroMuted', hero.muted !== false);
    setChecked('heroLoop', hero.loop !== false);

    renderHeroQueue();
  }

  function renderHeroQueue() {
    const container = selectOne('#heroMediaQueue');
    const library = selectedLibrary();
    const items = selectedItems(library);
    const primaryId = library.hero?.selectedMediaId;

    if (!items.length) {
      container.innerHTML = `
        <div class="homepage-empty-state homepage-empty-state--action">
          <strong>No hero media assigned to ${escapeHtml(versionName(selectedVersion))} yet.</strong>
          <span>Use Admin Media to add Pexels photos, videos or uploaded media, then arrange the queue here.</span>
          <a class="ef-cta btn btn-secondary" href="/admin-media">Open Admin Media</a>
        </div>
      `;
      return;
    }

    container.innerHTML = items.map((item, index) => {
      const targets = item.assignedTargets || [];
      const isHero = targets.includes('hero') || item.id === primaryId;
      const isPrimary = item.id === primaryId;
      const thumb = item.thumbnailUrl || item.url || '';
      const providerLabel = item.provider === 'upload' ? 'uploaded media' : 'Pexels media';
      return `
        <article class="homepage-media-item">
          <div class="homepage-media-thumb">
            ${item.type === 'video'
              ? `<video src="${escapeHtml(item.url)}" poster="${escapeHtml(thumb)}" muted playsinline preload="metadata"></video>`
              : `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(item.alt || '')}">`}
          </div>
          <div class="homepage-media-copy">
            <strong>${escapeHtml(item.alt || item.type || 'Homepage media')}</strong>
            <p>${escapeHtml(item.photographer || providerLabel)}</p>
            <div class="homepage-card-meta">
              <span class="homepage-pill ${item.type === 'video' ? 'is-video' : ''}">${escapeHtml(item.type || 'media')}</span>
              <span class="homepage-pill ${isHero ? 'is-hero' : ''}">${isHero ? 'In hero queue' : 'Saved, not in hero'}</span>
              ${isPrimary ? '<span class="homepage-pill is-live">Primary hero</span>' : ''}
              ${targets.includes('collage') ? '<span class="homepage-pill">Collage</span>' : ''}
              ${item.provider === 'upload' ? '<span class="homepage-pill is-warning">Upload</span>' : ''}
            </div>
          </div>
          <div class="homepage-media-actions">
            <button class="ef-cta btn btn-secondary" type="button" data-hero-use="${escapeHtml(item.id)}">${isHero ? 'Keep in hero' : 'Use in hero'}</button>
            <button class="ef-cta btn btn-secondary" type="button" data-hero-primary="${escapeHtml(item.id)}" ${isPrimary ? 'disabled' : ''}>Set primary</button>
            <button class="ef-cta btn btn-secondary" type="button" data-hero-move="${escapeHtml(item.id)}" data-hero-direction="up" ${index === 0 ? 'disabled' : ''}>Move up</button>
            <button class="ef-cta btn btn-secondary" type="button" data-hero-move="${escapeHtml(item.id)}" data-hero-direction="down" ${index === items.length - 1 ? 'disabled' : ''}>Move down</button>
            <button class="ef-cta btn btn-secondary" type="button" data-hero-remove-target="${escapeHtml(item.id)}" ${isHero ? '' : 'disabled'}>Remove from hero</button>
            <button class="ef-cta btn danger" type="button" data-hero-delete="${escapeHtml(item.id)}">Remove from homepage</button>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderSelectedHomepage() {
    renderVersionCards();
    renderVersionTabs();
    fillHeroForm();
    renderTileVisibility();
  }

  function readHeroSettingsPatch() {
    const settings = reviewedHeroSettings || selectedSettings();
    const mediaTypes = {
      photos: selectOne('#heroMediaPhotos').checked,
      videos: selectOne('#heroMediaVideos').checked,
    };
    const mode = selectOne('#heroSourceMode').value;
    if (!mediaTypes.photos && !mediaTypes.videos) {
      throw new Error('Choose at least one media type.');
    }
    const currentLibrary = settings.mediaLibrary || {};
    const currentCollage = settings.collageWidget || {};
    const nextLibrary = {
      ...currentLibrary,
      mode,
      mediaTypes,
      hero: {
        ...(currentLibrary.hero || {}),
        autoplay: selectOne('#heroAutoplay').checked,
        muted: selectOne('#heroMuted').checked,
        loop: selectOne('#heroLoop').checked,
      },
    };
    const nextCollage = {
      ...currentCollage,
      enabled: selectOne('#heroEnabled').checked,
      source: mode === 'uploads' ? 'uploads' : 'pexels',
      mediaTypes,
      heroVideo: {
        ...(currentCollage.heroVideo || {}),
        enabled: selectOne('#heroEnabled').checked,
        autoplay: selectOne('#heroAutoplay').checked,
        muted: selectOne('#heroMuted').checked,
        loop: selectOne('#heroLoop').checked,
      },
    };

    return {
      settings: {
        mediaLibrary: nextLibrary,
        collageWidget: nextCollage,
      },
    };
  }

  function confirmSlot(data, version) {
    if (data?.success !== true || data?.version?.id !== version ||
        !data.version.settings?.mediaLibrary || data.manager?.versions?.[version]?.id !== version) {
      throw new Error('The homepage save could not be confirmed. Your draft is still here.');
    }
    return data.version;
  }

  // Tile receipts belong to a different operation. A late hero response can
  // contain older tile settings and must not roll back the newer checkbox.
  function mergeHeroReceipt(version, saved) {
    const slot = manager.versions[version];
    slot.settings = { ...slot.settings, mediaLibrary: saved.settings.mediaLibrary, collageWidget: saved.settings.collageWidget };
    mediaLibraries[version] = saved.settings.mediaLibrary;
  }

  async function saveHeroSettings(event) {
    event.preventDefault();
    const version = selectedVersion;
    try {
      const payload = readHeroSettingsPatch();
      const reviewedSettings = reviewedHeroSettings;
      const csrfToken = await fetchCsrfToken();
      const data = await fetchJson(`/api/v1/admin/homepage/manager/version/${version}`, {
        method:'PUT', headers: {'Content-Type':'application/json','X-CSRF-Token':csrfToken},
        body:JSON.stringify({ ...payload, reviewedSettings }),
      });
      const saved = confirmSlot(data, version);
      // Input may have changed or the tab may have moved while awaiting the receipt.
      let unchanged = false;
      if (selectedVersion === version) {
        try { unchanged = JSON.stringify(readHeroSettingsPatch()) === JSON.stringify(payload); } catch { /* new unfinished draft */ }
      }
      mergeHeroReceipt(version, saved);
      if (unchanged) {
        document.dispatchEvent(new Event('nowtrades:hero-save-confirmed'));
        renderSelectedHomepage();
      }
      toast(`${versionName(version)} hero settings saved.`, 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function publishVersion(version) {
    if (version === manager.activeVersion) {
      return;
    }
    const confirmed = await confirmAction({
      title: 'Set live homepage',
      message: `Make ${versionName(version)} the live homepage?`,
      confirmText: 'Set live',
    });
    if (!confirmed) {
      return;
    }
    try {
      const csrfToken = await fetchCsrfToken();
      const data = await fetchJson(`/api/v1/admin/homepage/manager/publish/${version}`, {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrfToken },
      });
      if (data.success !== true || data.manager?.activeVersion !== version) {
        throw new Error('The live homepage change could not be confirmed.');
      }
      manager = data.manager;
      await loadMediaLibraries();
      selectedVersion = version;
      renderSelectedHomepage();
      toast(`${versionName(version)} is now live.`, 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  function updateMediaItem(itemId, updater) {
    const settings = selectedSettings();
    const library = settings.mediaLibrary || {};
    const updateList = list => (list || []).map(item =>
      item.id === itemId ? updater({ ...item }) : item
    );
    library.selectedPexels = updateList(library.selectedPexels);
    library.selectedUploads = updateList(library.selectedUploads);
    settings.mediaLibrary = library;
    return settings;
  }

  async function saveVersionSettings(settings, successMessage) {
    const version = selectedVersion;
    const reviewedSettings = selectedSettings(version);
    const csrfToken = await fetchCsrfToken();
    const data = await fetchJson(`/api/v1/admin/homepage/manager/version/${version}`, {
      method:'PUT', headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
      body: JSON.stringify({ reviewedSettings, settings: { mediaLibrary: settings.mediaLibrary, collageWidget: settings.collageWidget } }),
    });
    const saved = confirmSlot(data, version);
    mergeHeroReceipt(version, saved);
    if (selectedVersion === version && !document.body.classList.contains('is-dirty')) {renderSelectedHomepage();}
    toast(successMessage, 'success');
  }

  async function useInHero(itemId, setPrimary = false) {
    try {
      const settings = updateMediaItem(itemId, item => {
        item.assignedTargets = Array.from(new Set([...(item.assignedTargets || []), 'hero']));
        return item;
      });
      settings.mediaLibrary.hero = {
        ...(settings.mediaLibrary.hero || {}),
        mode: 'selected_pexels',
        selectedMediaId: setPrimary ? itemId : settings.mediaLibrary.hero?.selectedMediaId || itemId,
      };
      if (['auto_pexels_photos', 'auto_pexels_videos', 'auto_pexels_mixed'].includes(settings.mediaLibrary.mode)) {
        settings.mediaLibrary.mode = 'selected_with_fallback';
      }
      await saveVersionSettings(settings, 'Hero queue updated.');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function moveHeroMedia(itemId, direction) {
    try {
      const settings = selectedSettings();
      const library = settings.mediaLibrary || {};
      const orderedItems = selectedItems(library);
      const currentIndex = orderedItems.findIndex(item => item.id === itemId);
      const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
      if (currentIndex === -1 || targetIndex < 0 || targetIndex >= orderedItems.length) {
        return;
      }
      const [movedItem] = orderedItems.splice(currentIndex, 1);
      orderedItems.splice(targetIndex, 0, movedItem);
      library.hero = {
        ...(library.hero || {}),
        order: orderedItems.map(item => item.id),
      };
      settings.mediaLibrary = library;
      await saveVersionSettings(settings, 'Hero media order updated.');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function removeFromHero(itemId) {
    try {
      const settings = updateMediaItem(itemId, item => {
        item.assignedTargets = (item.assignedTargets || []).filter(target => target !== 'hero');
        if (!item.assignedTargets.length) {
          item.assignedTargets = ['general'];
        }
        return item;
      });
      if (settings.mediaLibrary.hero?.selectedMediaId === itemId) {
        settings.mediaLibrary.hero = {
          ...(settings.mediaLibrary.hero || {}),
          mode: 'auto',
          selectedMediaId: null,
        };
      }
      await saveVersionSettings(settings, 'Media removed from the hero queue.');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function deleteSelectedMedia(itemId) {
    const version = selectedVersion;
    const library = selectedLibrary();
    const uploadItem = (library.selectedUploads || []).find(item => item.id === itemId);
    const confirmed = await confirmAction({
      title: 'Remove homepage media',
      message: 'Remove this media from the selected homepage? It can be added again from Admin Media.',
      confirmText: 'Remove',
    });
    if (!confirmed || selectedVersion !== version) {
      return;
    }
    try {
      if (uploadItem) {
        const settings = selectedSettings();
        settings.mediaLibrary = {
          ...(settings.mediaLibrary || {}),
          selectedUploads: (settings.mediaLibrary?.selectedUploads || []).filter(item => item.id !== itemId),
          hero: {
            ...(settings.mediaLibrary?.hero || {}),
            selectedMediaId:
              settings.mediaLibrary?.hero?.selectedMediaId === itemId
                ? null
                : settings.mediaLibrary?.hero?.selectedMediaId || null,
            order: (settings.mediaLibrary?.hero?.order || []).filter(id => String(id) !== String(itemId)),
          },
        };
        // A retained legacy gallery URL otherwise recreates the upload on the next read.
        const assetKey = value => {
          try {
            const url = new URL(value, window.location.origin);
            return url.origin + decodeURIComponent(url.pathname);
          } catch { return value; }
        };
        if (Array.isArray(settings.collageWidget?.uploadGallery)) {
          settings.collageWidget.uploadGallery = settings.collageWidget.uploadGallery.filter(url =>
            assetKey(url) !== assetKey(uploadItem.url)
          );
        }
        await saveVersionSettings(settings, 'Uploaded media removed from this homepage.');
        return;
      }

      const csrfToken = await fetchCsrfToken();
      const data = await fetchJson(
        `/api/v1/admin/homepage/manager/media-library/${selectedVersion}/pexels/${encodeURIComponent(itemId)}`,
        {
          method: 'DELETE',
          headers: { 'X-CSRF-Token': csrfToken },
        }
      );
      mediaLibraries[selectedVersion] = data.mediaLibrary;
      await loadManager();
      renderSelectedHomepage();
      toast('Selected media removed.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function loadManager() {
    const data = await fetchJson('/api/v1/admin/homepage/manager');
    manager = data.manager;
    if (!manager || typeof manager !== 'object') {
      manager = null;
      throw new Error(
        'The homepage manager returned no data. Please refresh the page or check the homepage API.'
      );
    }
    selectedVersion = VERSION_ORDER.includes(selectedVersion)
      ? selectedVersion
      : manager.activeVersion || 'v1';
  }

  async function loadMediaLibraries() {
    const data = await fetchJson('/api/v1/admin/homepage/manager/media-library');
    mediaLibraries = data.versions || {};
  }

  async function loadCategories() {
    const data = await fetchJson('/api/v1/categories');
    categories = data.items || [];
  }

  function categoryImageHtml(category) {
    if (category.heroImage) {
      return `<img src="${escapeHtml(category.heroImage)}" alt="${escapeHtml(category.name)}">`;
    }
    return '<div class="homepage-empty-state">No image selected</div>';
  }

  function renderCategoryCards() {
    const container = selectOne('#categoryCardsGrid');
    if (!categories.length) {
      container.innerHTML = '<div class="homepage-empty-state">No categories yet. Add one to build the homepage grid.</div>';
      return;
    }
    container.innerHTML = categories.map(category => `
      <article class="homepage-category-card">
        <div class="homepage-category-card__media">${categoryImageHtml(category)}</div>
        <div class="homepage-category-card__body">
          <h4>${escapeHtml(category.name)}</h4>
          <p>${escapeHtml(category.description || 'No description set.')}</p>
          <span class="homepage-pill">/${escapeHtml(category.slug || '')}</span>
          ${category.visible === false ? '<span class="homepage-pill">Hidden</span>' : ''}
          <div class="homepage-category-card__actions">
            <button class="ef-cta btn btn-secondary" type="button" data-edit-category="${escapeHtml(category.id)}">Edit</button>
            <button class="ef-cta btn ${category.visible === false ? 'btn-secondary' : 'danger'}" type="button" data-category-visibility="${escapeHtml(category.id)}" data-visible="${category.visible === false}">${category.visible === false ? 'Show' : 'Hide'}</button>
          </div>
        </div>
      </article>
    `).join('');
  }

  function renderHeroImageCards() {
    const container = selectOne('#categoryList');
    if (!categories.length) {
      container.innerHTML = '<div class="homepage-empty-state">No category hero images to manage yet.</div>';
      return;
    }
    container.innerHTML = categories.map(category => `
      <article class="homepage-hero-image-card">
        <div class="homepage-hero-image-card__media">${categoryImageHtml(category)}</div>
        <div class="homepage-hero-image-card__body">
          <h4>${escapeHtml(category.name)}</h4>
          <p>${category.heroImage ? 'Hero image set.' : 'No hero image set.'}</p>
          <div class="homepage-hero-upload">
            <input type="file" accept="image/*" aria-label="Upload a hero image for ${escapeHtml(category.name)}" data-hero-upload="${escapeHtml(category.id)}">
            ${category.heroImage ? `<button class="ef-cta btn btn-secondary" type="button" data-remove-hero-image="${escapeHtml(category.id)}">Remove image</button>` : ''}
          </div>
        </div>
      </article>
    `).join('');
  }

  function renderCategories() {
    renderCategoryCards();
    renderHeroImageCards();
  }

  function openCategoryModal(categoryId = null) {
    releaseCategoryForm(categorySession);
    categorySession = { controls: null };
    editingCategoryId = categoryId;
    const category = categories.find(item => item.id === categoryId) || {};
    selectOne('#categoryModalTitle').textContent = categoryId ? 'Edit category' : 'Add category';
    selectOne('#categoryId').value = category.id || '';
    selectOne('#categoryName').value = category.name || '';
    selectOne('#categorySlug').value = category.slug || '';
    selectOne('#categorySlug').readOnly = Boolean(categoryId);
    selectOne('#categoryDescription').value = category.description || '';
    selectOne('#categoryIcon').value = category.icon || '';
    selectOne('#categoryHeroImage').value = category.heroImage || '';
    selectOne('#categoryPexelsAttribution').value = category.pexelsAttribution || '';
    selectOne('#categoryVisible').checked = category.visible !== false;
    selectOne('#pexelsSearchQuery').value = '';
    selectOne('#pexelsResults').hidden = true;
    selectOne('#pexelsResultsGrid').innerHTML = '';
    selectOne('#categoryCustomImage').value = '';
    selectOne('#customImagePreviewWrap').hidden = true;
    selectOne('#selectedImagePreview').hidden = !category.heroImage;
    selectOne('#selectedImageThumbnail').src = category.heroImage || '';
    selectOne('#selectedImageThumbnail').alt = category.name || '';
    selectOne('#selectedImageCredit').textContent = category.pexelsAttribution || '';
    setImageTab('pexels');
    selectOne('#categoryModal').hidden = false;
  }

  function closeCategoryModal() {
    releaseCategoryForm(categorySession);
    categorySession = null;
    selectOne('#categoryModal').hidden = true;
    editingCategoryId = null;
  }

  function setImageTab(tab) {
    const usePexels = tab === 'pexels';
    selectOne('#pexelsPanel').hidden = !usePexels;
    selectOne('#uploadPanel').hidden = usePexels;
    selectOne('#imgTabPexels').className = `ef-cta btn ${usePexels ? 'btn-primary' : 'btn-secondary'}`;
    selectOne('#imgTabUpload').className = `ef-cta btn ${usePexels ? 'btn-secondary' : 'btn-primary'}`;
  }

  function slugFromName(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  }

  function validateCategoryPhoto(file) {
    const types = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/heic'];
    if (!types.includes(file.type) || file.size === 0) {
      throw new Error('Choose a JPEG, PNG, GIF, WebP, AVIF or HEIC image.');
    }
    if (file.size > 5 * 1024 * 1024) {throw new Error('Choose an image no larger than 5 MB.');}
  }

  async function saveCategory() {
    const session = categorySession;
    if (!session || session.controls) {return;}
    const id = editingCategoryId;
    const customFile = selectOne('#categoryCustomImage').files[0];
    const payload = {
      name: selectOne('#categoryName').value.trim(),
      slug: selectOne('#categorySlug').value.trim(),
      description: selectOne('#categoryDescription').value.trim(),
      icon: selectOne('#categoryIcon').value.trim(),
      visible: selectOne('#categoryVisible').checked,
    };
    if (!payload.name || !payload.slug) {
      toast('Enter a category name and slug.', 'error');
      return;
    }
    if (!customFile) {
      payload.heroImage = selectOne('#categoryHeroImage').value.trim();
      payload.pexelsAttribution = selectOne('#categoryPexelsAttribution').value.trim();
    }
    let receipt = null;
    let imageSaved = false;
    try {
      if (customFile) {validateCategoryPhoto(customFile);}
      session.controls = $$('#categoryForm input:not(:disabled), #categoryForm textarea:not(:disabled), #categoryForm button:not(:disabled), #saveCategoryBtn');
      session.controls.forEach(control => { control.disabled = true; });
      const csrfToken = await fetchCsrfToken();
      // Closing this editor before dispatch cancels the unsent request.
      if (session !== categorySession) {return;}
      const data = await fetchJson(id ? `/api/v1/admin/categories/${encodeURIComponent(id)}` : '/api/v1/admin/categories', {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify(payload),
      });
      if (!data.ok || !data.category?.id || (id && data.category.id !== id)) {
        throw new Error('Category save could not be confirmed. Check the category list before retrying.');
      }
      receipt = data.category;
      if (session === categorySession) {
        // A later image retry edits the newly created record, never POSTs another one.
        editingCategoryId = receipt.id;
        selectOne('#categoryId').value = receipt.id;
        selectOne('#categorySlug').readOnly = true;
        selectOne('#categoryModalTitle').textContent = 'Edit category';
      }
      if (customFile) {
        await uploadHeroImage(receipt.id, customFile, false);
        imageSaved = true;
      }
      if (session === categorySession) {closeCategoryModal();}
      await loadCategories();
      renderCategories();
      toast(`${receipt.name || payload.name} saved.`, 'success');
    } catch (error) {
      const message = !receipt ? error.message : customFile && !imageSaved
        ? `${receipt.name || payload.name} saved. Image replacement not confirmed: ${error.message}`
        : `${receipt.name || payload.name} saved. The list could not be refreshed.`;
      toast(message, 'error');
    } finally {
      releaseCategoryForm(session);
    }
  }

  async function setCategoryVisibility(categoryId, visible, button) {
    if (button.disabled) { return; }
    const category = categories.find(item => item.id === categoryId);
    if (!category) { return; }
    button.disabled = true;
    try {
      if (!visible && !(await confirmAction({
        title: 'Hide category card',
        message: `Hide ${category.name} from category cards? Existing links, listings and images are kept.`,
        confirmText: 'Hide',
      }))) { return; }
      const csrfToken = await fetchCsrfToken();
      const receipt = await fetchJson(`/api/v1/admin/categories/${encodeURIComponent(categoryId)}/visibility`, {
        method: 'PUT',
        headers: {'Content-Type':'application/json', 'X-CSRF-Token': csrfToken},
        body: JSON.stringify({ visible }),
      });
      if (!receipt.ok || receipt.category?.id !== categoryId || receipt.category.visible !== visible) {
        throw new Error('Category visibility could not be confirmed.');
      }
      await loadCategories();
      renderCategories();
      toast(visible ? 'Category card shown.' : 'Category card hidden. Existing links are unchanged.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  let savingTile = false;
  function renderTileVisibility() {
    const hidden = new Set(versionConfig(selectedVersion).settings?.hiddenCategorySlugs || []);
    selectOne('#tileVersionName').textContent = versionName(selectedVersion);
    selectOne('#popularTradeTiles').disabled = savingTile;
    $$('[data-tile-slug]').forEach(input => { input.checked = !hidden.has(input.dataset.tileSlug); });
  }

  async function toggleTile(slug, visible) {
    if (savingTile) {return;}
    const version = selectedVersion;
    savingTile = true;
    selectOne('#popularTradeTiles').disabled = true;
    try {
      const csrfToken = await fetchCsrfToken();
      const receipt = await fetchJson(`/api/v1/admin/homepage/manager/version/${version}/category/${slug}`, {
        method:'PUT', headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
        body:JSON.stringify({visible}),
      });
      if (receipt.success !== true || receipt.version !== version || receipt.slug !== slug || receipt.visible !== visible) {
        throw new Error('Tile visibility was not confirmed.');
      }
      const slot = manager.versions[version].settings;
      const hidden = new Set(slot.hiddenCategorySlugs || []);
      if (visible) {hidden.delete(slug);} else {hidden.add(slug);}
      slot.hiddenCategorySlugs = [...hidden];
      toast(`${versionName(version)} tiles saved.`, 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      savingTile = false;
      renderTileVisibility();
    }
  }

  async function uploadHeroImage(categoryId, file, rerender = true) {
    validateCategoryPhoto(file);
    const csrfToken = await fetchCsrfToken();
    const formData = new FormData();
    formData.append('image', file);
    const data = await fetchJson(`/api/v1/admin/categories/${encodeURIComponent(categoryId)}/hero-image`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfToken },
      body: formData,
    });
    if (!data.ok || data.category?.id !== categoryId || !data.imageUrl) {
      throw new Error('Image replacement could not be confirmed.');
    }
    if (rerender) {
      await loadCategories();
      renderCategories();
      toast('Hero image uploaded.', 'success');
    }
  }

  async function removeHeroImage(categoryId) {
    const confirmed = await confirmAction({
      title: 'Remove image',
      message: 'Remove this category hero image?',
      confirmText: 'Remove',
    });
    if (!confirmed) {
      return;
    }
    try {
      const csrfToken = await fetchCsrfToken();
      await fetchJson(`/api/v1/admin/categories/${categoryId}/hero-image`, {
        method: 'DELETE',
        headers: { 'X-CSRF-Token': csrfToken },
      });
      await loadCategories();
      renderCategories();
      toast('Hero image removed.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  async function searchPexels() {
    const query = selectOne('#pexelsSearchQuery').value.trim();
    if (!query) {
      toast('Enter a Pexels search term.', 'error');
      return;
    }
    const button = selectOne('#searchPexelsBtn');
    button.disabled = true;
    button.textContent = 'Searching...';
    try {
      const data = await fetchJson(`/api/v1/pexels/search?q=${encodeURIComponent(query)}&perPage=12`);
      const photos = data.photos || [];
      selectOne('#pexelsResults').hidden = false;
      selectOne('#pexelsResultsGrid').innerHTML = photos.length
        ? photos.map(photo => `
          <button class="homepage-pexels-option" type="button" data-pexels-photo="${escapeHtml(photo.id)}">
            <img src="${escapeHtml(photo.src?.medium || photo.src?.small || '')}" alt="${escapeHtml(photo.alt || '')}">
            <span>${escapeHtml(photo.photographer || 'Pexels')}</span>
          </button>
        `).join('')
        : '<div class="homepage-empty-state">No photos found.</div>';
      selectOne('#pexelsResultsGrid').dataset.photos = JSON.stringify(photos);
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
      button.textContent = 'Search';
    }
  }

  function selectPexelsPhoto(photoId) {
    const photos = JSON.parse(selectOne('#pexelsResultsGrid').dataset.photos || '[]');
    const photo = photos.find(item => String(item.id) === String(photoId));
    if (!photo) {
      return;
    }
    $$('.homepage-pexels-option').forEach(option => option.classList.remove('is-selected'));
    const selectedOption = $$('.homepage-pexels-option')
      .find(option => option.dataset.pexelsPhoto === String(photoId));
    selectedOption?.classList.add('is-selected');
    selectOne('#categoryHeroImage').value = photo.src?.large || photo.src?.original || photo.src?.medium || '';
    selectOne('#categoryPexelsAttribution').value = `Photo by ${photo.photographer || 'Pexels'} on Pexels`;
    selectOne('#selectedImageThumbnail').src = photo.src?.medium || '';
    selectOne('#selectedImageThumbnail').alt = photo.alt || '';
    selectOne('#selectedImageCredit').textContent = `Photo by ${photo.photographer || 'Pexels'} on Pexels`;
    selectOne('#selectedImagePreview').hidden = false;
    selectOne('#categoryCustomImage').value = '';
    selectOne('#customImagePreviewWrap').hidden = true;
  }

  function bindEvents() {
    document.addEventListener('click', event => {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (!target) {
        return;
      }

      const editVersion = target.closest('[data-edit-version]')?.dataset.editVersion;
      const selectVersion = target.closest('[data-select-version]')?.dataset.selectVersion;
      const publish = target.closest('[data-publish-version]')?.dataset.publishVersion;
      const heroUse = target.closest('[data-hero-use]')?.dataset.heroUse;
      const heroPrimary = target.closest('[data-hero-primary]')?.dataset.heroPrimary;
      const heroMove = target.closest('[data-hero-move]');
      const heroRemoveTarget = target.closest('[data-hero-remove-target]')?.dataset.heroRemoveTarget;
      const heroDelete = target.closest('[data-hero-delete]')?.dataset.heroDelete;
      const editCategory = target.closest('[data-edit-category]')?.dataset.editCategory;
      const categoryVisibility = target.closest('[data-category-visibility]');
      const removeHero = target.closest('[data-remove-hero-image]')?.dataset.removeHeroImage;
      const pexelsPhoto = target.closest('[data-pexels-photo]')?.dataset.pexelsPhoto;

      if (editVersion || selectVersion) {
        selectedVersion = editVersion || selectVersion;
        renderSelectedHomepage();
      } else if (publish) {
        publishVersion(publish);
      } else if (heroUse) {
        useInHero(heroUse, false);
      } else if (heroPrimary) {
        useInHero(heroPrimary, true);
      } else if (heroMove) {
        moveHeroMedia(heroMove.dataset.heroMove, heroMove.dataset.heroDirection);
      } else if (heroRemoveTarget) {
        removeFromHero(heroRemoveTarget);
      } else if (heroDelete) {
        deleteSelectedMedia(heroDelete);
      } else if (editCategory) {
        openCategoryModal(editCategory);
      } else if (categoryVisibility) {
        setCategoryVisibility(categoryVisibility.dataset.categoryVisibility, categoryVisibility.dataset.visible === 'true', categoryVisibility);
      } else if (removeHero) {
        removeHeroImage(removeHero);
      } else if (pexelsPhoto) {
        selectPexelsPhoto(pexelsPhoto);
      }
    });

    document.addEventListener('change', event => {
      const visibilityId = event.target.dataset.tileSlug;
      const uploadId = event.target.dataset.heroUpload;
      if (visibilityId) {
        toggleTile(visibilityId, event.target.checked);
      } else if (uploadId && event.target.files[0]) {
        uploadHeroImage(uploadId, event.target.files[0]).catch(error => toast(error.message, 'error'));
        event.target.value = '';
      }
    });

    selectOne('#heroSettingsForm').addEventListener('submit', saveHeroSettings);
    selectOne('#resetHeroSettings').addEventListener('click', fillHeroForm);
    selectOne('#publishSelectedHomepage').addEventListener('click', () => publishVersion(selectedVersion));
    selectOne('#refreshBtn').addEventListener('click', initialise);
    selectOne('#backToDashboard').addEventListener('click', () => {
      window.location.href = '/admin';
    });
    selectOne('#addCategoryBtn').addEventListener('click', () => openCategoryModal());
    selectOne('#closeCategoryModal').addEventListener('click', closeCategoryModal);
    selectOne('#cancelCategoryBtn').addEventListener('click', closeCategoryModal);
    selectOne('#saveCategoryBtn').addEventListener('click', saveCategory);
    selectOne('#searchPexelsBtn').addEventListener('click', searchPexels);
    selectOne('#imgTabPexels').addEventListener('click', () => setImageTab('pexels'));
    selectOne('#imgTabUpload').addEventListener('click', () => setImageTab('upload'));
    selectOne('#clearSelectedImage').addEventListener('click', () => {
      selectOne('#categoryHeroImage').value = '';
      selectOne('#categoryPexelsAttribution').value = '';
      selectOne('#selectedImagePreview').hidden = true;
      selectOne('#categoryCustomImage').value = '';
      selectOne('#customImagePreviewWrap').hidden = true;
    });
    selectOne('#categoryName').addEventListener('input', event => {
      const slugInput = selectOne('#categorySlug');
      if (!editingCategoryId || !slugInput.value) {
        slugInput.value = slugFromName(event.target.value);
      }
    });
    selectOne('#categoryCustomImage').addEventListener('change', event => {
      const file = event.target.files[0];
      if (!file) {
        return;
      }
      const session = categorySession;
      try { validateCategoryPhoto(file); } catch (error) {
        selectOne('#customImagePreviewWrap').hidden = true;
        toast(error.message, 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = readerEvent => {
        if (categorySession !== session || selectOne('#categoryCustomImage').files[0] !== file) {return;}
        selectOne('#customImagePreview').src = readerEvent.target.result;
        selectOne('#customImagePreviewWrap').hidden = false;
        selectOne('#selectedImagePreview').hidden = true;

      };
      reader.readAsDataURL(file);
    });
    selectOne('#categoryModal').addEventListener('click', event => {
      if (event.target.id === 'categoryModal') {
        closeCategoryModal();
      }
    });
  }

  async function initialise() {
    try {
      await Promise.all([loadManager(), loadMediaLibraries(), loadCategories()]);
      if (!VERSION_ORDER.includes(selectedVersion)) {
        selectedVersion = manager.activeVersion || 'v1';
      }
      renderSelectedHomepage();
      renderCategories();
    } catch (error) {
      showStatus(error.message || 'Unable to load homepage manager.', true);
    }
  }

  await verifyAdmin();
  bindEvents();
  await initialise();
})();
