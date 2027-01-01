(function () {
  let currentPage = 1;
  let currentQuery = '';
  let currentMode = 'curated';
  let currentMediaType = 'photos';
  let currentCollectionId = '';
  let selectedMedia = null;
  let assignedMediaMap = new Map();
  let mediaGeneration = 0;

  function escapeHtml(value) {
    return AdminShared.escapeHtml(String(value ?? ''));
  }

  function getMediaType() {
    return document.getElementById('mediaTypeSelect')?.value || 'photos';
  }

  async function checkPexelsStatus() {
    try {
      const response = await AdminShared.api('/api/pexels/status');
      if (!response.configured) {
        if (!mediaGeneration) {
          showError(
            'Stock photo search (Pexels) is not switched on for this site. Whoever looks after the hosting needs to add the PEXELS_API_KEY setting.'
          );
        }
        return false;
      }
      return true;
    } catch (error) {
      if (!mediaGeneration) {
        showError(`Failed to check Pexels status: ${error.message}`);
      }
      return false;
    }
  }

  async function loadCategories() {
    try {
      const response = await AdminShared.api('/api/pexels/categories');
      const container = document.getElementById('categoryChips');
      container.innerHTML = response.categories
        .map(
          cat =>
            `<button type="button" class="category-chip" data-query="${escapeHtml(cat.query)}">
              ${escapeHtml(cat.icon)} ${escapeHtml(cat.category)}
            </button>`
        )
        .join('');

      container.querySelectorAll('.category-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          const query = chip.dataset.query;
          document.getElementById('searchInput').value = query;
          searchMedia(query);
        });
      });
    } catch (error) {
      console.error('Failed to load categories:', error);
    }
  }

  function normalisePhoto(photo) {
    return {
      id: photo.id,
      type: 'photo',
      title: photo.alt || `Pexels photo ${photo.id}`,
      creator: photo.photographer || 'Pexels photographer',
      width: photo.width,
      height: photo.height,
      thumbnailUrl: photo.src?.medium || photo.src?.large || photo.url,
      mediaUrl:
        photo.src?.large2x ||
        photo.src?.large ||
        photo.src?.original ||
        photo.src?.medium ||
        photo.url,
      pexelsUrl: photo.url,
      raw: photo,
    };
  }

  function pickVideoFile(video) {
    const files = Array.isArray(video.videoFiles) ? video.videoFiles : video.video_files || [];
    return (
      files.find(
        file => file.quality === 'hd' && (file.fileType || file.file_type) === 'video/mp4'
      ) ||
      files.find(file => (file.fileType || file.file_type) === 'video/mp4') ||
      files[0] ||
      {}
    );
  }

  function normaliseVideo(video) {
    const file = pickVideoFile(video);
    return {
      id: video.id,
      type: 'video',
      title: `Pexels video ${video.id}`,
      creator: video.user?.name || 'Pexels creator',
      width: video.width || file.width,
      height: video.height || file.height,
      duration: video.duration,
      thumbnailUrl:
        video.image || video.videoPictures?.[0]?.picture || video.video_pictures?.[0]?.picture,
      mediaUrl: file.link || video.url,
      pexelsUrl: video.url,
      raw: video,
    };
  }

  async function searchMedia(query, page = 1) {
    if (!query) {
      AdminShared.showToast('Please enter a search term', 'warning');
      return;
    }

    currentQuery = query;
    currentPage = page;
    currentMediaType = getMediaType();
    currentMode = 'search';

    const endpoint =
      currentMediaType === 'videos'
        ? `/api/pexels/videos/search?q=${encodeURIComponent(query)}&page=${page}&perPage=15`
        : `/api/pexels/search?q=${encodeURIComponent(query)}&page=${page}&perPage=15`;

    await loadMedia(endpoint, `Failed to search ${currentMediaType}`);
  }

  async function getCuratedPhotos(page = 1) {
    currentPage = page;
    currentMediaType = 'photos';
    currentMode = 'curated';
    currentQuery = '';
    document.getElementById('mediaTypeSelect').value = 'photos';

    await loadMedia(
      `/api/pexels/curated?page=${page}&perPage=15`,
      'Failed to fetch curated photos'
    );
  }

  async function getPopularVideos(page = 1) {
    currentPage = page;
    currentMediaType = 'videos';
    currentMode = 'popular-videos';
    currentQuery = '';
    document.getElementById('mediaTypeSelect').value = 'videos';

    await loadMedia(
      `/api/pexels/videos/popular?page=${page}&perPage=15`,
      'Failed to fetch popular videos'
    );
  }

  async function getCollectionMedia(collectionId, page = 1) {
    if (!collectionId) {
      AdminShared.showToast('Please enter a Pexels collection ID', 'warning');
      return;
    }

    currentCollectionId = collectionId;
    currentPage = page;
    currentMediaType = getMediaType();
    currentMode = 'collection';

    await loadMedia(
      `/api/pexels/collection/${encodeURIComponent(
        collectionId
      )}/media?page=${page}&perPage=15&type=${currentMediaType}`,
      'Failed to fetch collection media'
    );
  }

  async function loadMedia(endpoint, failureMessage) {
    const request = ++mediaGeneration;
    const requestedPage = currentPage;
    const requestedType = currentMediaType;
    const requestedMode = currentMode;
    const requestedCollection = currentCollectionId;
    showLoading();
    hideError();

    try {
      const response = await AdminShared.api(endpoint);
      if (request !== mediaGeneration) {
        return;
      }
      if (response?.page !== undefined && Number(response.page) !== requestedPage) {
        throw new Error('The returned media page does not match the request');
      }
      const items = getResponseItems(response, requestedMode, requestedType, requestedCollection);
      const assignments = await loadAssignments();
      if (request !== mediaGeneration) {
        return;
      }
      assignedMediaMap = assignments;
      displayMedia(response, items);
    } catch (error) {
      if (request === mediaGeneration) {
        showError(`${failureMessage}: ${error.message}`);
      }
    } finally {
      if (request === mediaGeneration) {
        hideLoading();
      }
    }
  }

  function getResponseItems(response, mode, type, collection) {
    const key = mode === 'collection' ? 'media' : type;
    if (!response || response.success === false || !Array.isArray(response[key])) {
      throw new Error('Media results could not be confirmed for the requested type');
    }
    if (mode === 'collection' && response.id !== undefined && String(response.id) !== collection) {
      throw new Error('The returned collection does not match the request');
    }
    const expectedTag = type === 'videos' ? 'Video' : 'Photo';
    const normalise = type === 'videos' ? normaliseVideo : normalisePhoto;
    const identities = new Set();
    return response[key].map(item => {
      if (
        !item ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        (mode === 'collection' && item.type !== expectedTag)
      ) {
        throw new Error('Media results could not be confirmed for the requested type');
      }
      const id = item.id;
      const validId = (typeof id === 'string' && id.trim()) || (Number.isSafeInteger(id) && id > 0);
      if (!validId || identities.has(String(id))) {
        throw new Error('A returned media item could not be identified');
      }
      identities.add(String(id));
      return normalise(item);
    });
  }

  function displayMedia(response, items) {
    const grid = document.getElementById('photoGrid');
    const resultsInfo = document.getElementById('resultsInfo');
    const pagination = document.getElementById('pagination');

    if (items.length === 0) {
      grid.innerHTML =
        '<p style="text-align:center;padding:2rem;color:#666;">No media found. Try a different search term or media type.</p>';
      resultsInfo.textContent = '';
      pagination.style.display = 'none';
      return;
    }

    const total = response.totalResults || response.total_results || items.length;
    const context = currentMode === 'search' ? ` for “${currentQuery}”` : '';
    resultsInfo.textContent = `Found ${Number(total).toLocaleString()} ${currentMediaType}${context}`;

    grid.innerHTML = items.map(renderMediaCard).join('');

    grid.querySelectorAll('[data-action="view"]').forEach(btn => {
      btn.addEventListener('click', event => {
        event.stopPropagation();
        const media = items.find(item => String(item.id) === btn.dataset.mediaId);
        showMediaModal(media, btn);
      });
    });

    grid.querySelectorAll('[data-action="assign"]').forEach(btn => {
      btn.addEventListener('click', event => {
        event.stopPropagation();
        const media = items.find(item => String(item.id) === btn.dataset.mediaId);
        showAssignmentModal(media, btn);
      });
    });

    grid.querySelectorAll('[data-action="copy"]').forEach(btn => {
      btn.addEventListener('click', event => {
        event.stopPropagation();
        copyToClipboard(btn.dataset.url);
      });
    });

    const pageInfo = document.getElementById('pageInfo');
    const prevBtn = document.getElementById('prevBtn');
    const nextBtn = document.getElementById('nextBtn');

    // currentPage is the confirmed requested numeric page; loadMedia rejects mismatched metadata.
    pageInfo.textContent = `Page ${currentPage}`;
    prevBtn.disabled = !response.prevPage && !response.prev_page && currentPage <= 1;
    nextBtn.disabled = !response.nextPage && !response.next_page;

    pagination.style.display = 'flex';
  }

  function renderMediaCard(media) {
    const dimensions =
      media.width && media.height ? `${media.width} x ${media.height}` : 'Dimensions unknown';
    const thumbnailUrl = media.thumbnailUrl || '';
    const mediaUrl = media.mediaUrl || '';
    const preview =
      media.type === 'video'
        ? `<video muted playsinline preload="metadata" poster="${escapeHtml(thumbnailUrl)}">
            <source src="${escapeHtml(mediaUrl)}" type="video/mp4">
          </video>`
        : `<img src="${escapeHtml(thumbnailUrl || mediaUrl)}" alt="${escapeHtml(media.title)}" loading="lazy">`;

    const assignmentBadges = getAssignmentBadges(media);
    return `
      <div class="pexels-card" data-media-id="${escapeHtml(media.id)}">
        <div class="pexels-card-media">
          ${preview}
          <span class="pexels-media-type">${escapeHtml(media.type)}</span>
        </div>
        ${assignmentBadges}
        <div class="pexels-card-info">
          <p class="pexels-photographer">${escapeHtml(media.creator)}</p>
          <p class="pexels-photographer">${escapeHtml(dimensions)}${
            media.duration ? `, ${escapeHtml(media.duration)}s` : ''
          }</p>
          <div class="pexels-actions">
            <button class="ef-cta pexels-btn pexels-btn-primary" data-action="view" data-media-id="${escapeHtml(media.id)}">View</button>
            <button class="ef-cta pexels-btn pexels-btn-primary" data-action="assign" data-media-id="${escapeHtml(media.id)}">Use on homepage</button>
            <button class="ef-cta pexels-btn pexels-btn-secondary" data-action="copy" data-url="${escapeHtml(mediaUrl)}">Copy URL</button>
          </div>
        </div>
      </div>
    `;
  }

  async function loadAssignments() {
    const assignments = new Map();
    try {
      const data = await AdminShared.api('/api/v1/admin/homepage/manager/media-library');
      Object.entries(data.versions || {}).forEach(([version, library]) => {
        (library.selectedPexels || []).forEach(item => {
          const key = `${item.type}:${item.providerId}`;
          const existing = assignments.get(key) || [];
          existing.push({ version, targets: item.assignedTargets || [] });
          assignments.set(key, existing);
        });
      });
    } catch (error) {
      console.warn('Unable to load homepage assignments', error);
    }
    return assignments;
  }

  function getAssignmentBadges(media) {
    const assignments = assignedMediaMap.get(`${media.type}:${media.id}`) || [];
    if (!assignments.length) {
      return '';
    }
    return `<div class="pexels-assignment-badges">${assignments
      .map(
        item =>
          `<span>Selected for ${escapeHtml(item.version.toUpperCase())}${item.targets?.includes('hero') ? ' hero' : ''}</span>`
      )
      .join('')}</div>`;
  }

  function toPexelsPayload(media) {
    return {
      provider: 'pexels',
      providerId: media.id,
      type: media.type,
      url: media.mediaUrl,
      thumbnailUrl: media.thumbnailUrl || media.mediaUrl,
      alt: media.title,
      photographer: media.creator,
      pexelsUrl: media.pexelsUrl,
      width: media.width,
      height: media.height,
      duration: media.duration,
    };
  }

  function showAssignmentModal(media, trigger) {
    if (!media) {
      return;
    }
    selectedMedia = media;
    const preview = document.getElementById('assignmentPreview');
    preview.innerHTML =
      media.type === 'video'
        ? `<video muted playsinline preload="metadata" poster="${escapeHtml(media.thumbnailUrl || '')}"><source src="${escapeHtml(media.mediaUrl || '')}" type="video/mp4"></video><div><strong>${escapeHtml(media.title)}</strong><p>Video by ${escapeHtml(media.creator)}</p></div>`
        : `<img src="${escapeHtml(media.thumbnailUrl || media.mediaUrl)}" alt="${escapeHtml(media.title)}"><div><strong>${escapeHtml(media.title)}</strong><p>Photo by ${escapeHtml(media.creator)}</p></div>`;
    assignmentDialog.open(trigger);
  }

  function closeAssignmentModal() {
    assignmentDialog.close();
  }

  async function saveHomepageAssignment() {
    if (!selectedMedia) {
      return;
    }
    try {
      const csrfData = await AdminShared.api('/api/v1/csrf-token');
      const version = document.getElementById('assignmentVersion').value;
      const target = document.getElementById('assignmentTarget').value;
      const modeAfterAssign = document.getElementById('assignmentModeAfterAssign').value;
      const response = await fetch(
        `/api/v1/admin/homepage/manager/media-library/${version}/pexels`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfData.csrfToken },
          credentials: 'include',
          body: JSON.stringify({ target, modeAfterAssign, media: toPexelsPayload(selectedMedia) }),
        }
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || 'Could not assign media.');
      }
      AdminShared.showToast(result.message || 'Media assigned successfully', 'success');
      closeAssignmentModal();
      if (currentMode) {
        goToPage(currentPage);
      }
    } catch (error) {
      AdminShared.showToast(error.message || 'Could not assign media. Please try again.', 'error');
    }
  }

  function showMediaModal(media, trigger) {
    if (!media) {
      return;
    }

    selectedMedia = media;
    const mount = document.getElementById('modalMediaMount');
    const photographer = document.getElementById('modalPhotographer');
    const dimensions = document.getElementById('modalDimensions');

    if (media.type === 'video') {
      mount.innerHTML = `
        <video class="modal-video" controls playsinline poster="${escapeHtml(media.thumbnailUrl || '')}">
          <source src="${escapeHtml(media.mediaUrl || '')}" type="video/mp4">
        </video>
      `;
      photographer.textContent = `Video by ${media.creator}`;
    } else {
      mount.innerHTML = `<img class="modal-image" id="modalImage" src="${escapeHtml(
        media.mediaUrl
      )}" alt="${escapeHtml(media.title)}">`;
      photographer.textContent = `Photo by ${media.creator}`;
    }

    dimensions.textContent =
      media.width && media.height
        ? `${media.width} x ${media.height}${media.duration ? `, ${media.duration}s` : ''}`
        : 'Dimensions unavailable';

    previewDialog.open(trigger);
  }

  function copyToClipboard(text) {
    navigator.clipboard
      .writeText(text)
      .then(() => {
        AdminShared.showToast('Media URL copied to clipboard', 'success');
      })
      .catch(() => {
        AdminShared.showToast('Failed to copy URL', 'error');
      });
  }

  function showLoading() {
    document.getElementById('loadingState').style.display = 'block';
    const grid = document.getElementById('photoGrid');
    grid.style.display = 'none';
    grid.replaceChildren();
    document.getElementById('resultsInfo').textContent = '';
    document.getElementById('pagination').style.display = 'none';
  }

  function hideLoading() {
    document.getElementById('loadingState').style.display = 'none';
    document.getElementById('photoGrid').style.display = 'grid';
  }

  function showError(message) {
    const errorEl = document.getElementById('errorState');
    errorEl.textContent = message;
    errorEl.style.display = 'block';
  }

  function hideError() {
    document.getElementById('errorState').style.display = 'none';
  }

  function goToPage(page) {
    if (currentMode === 'search') {
      searchMedia(currentQuery, page);
    } else if (currentMode === 'popular-videos') {
      getPopularVideos(page);
    } else if (currentMode === 'collection') {
      getCollectionMedia(currentCollectionId, page);
    } else {
      getCuratedPhotos(page);
    }
  }

  document.getElementById('searchBtn').addEventListener('click', () => {
    searchMedia(document.getElementById('searchInput').value.trim());
  });

  document.getElementById('searchInput').addEventListener('keypress', event => {
    if (event.key === 'Enter') {
      searchMedia(event.target.value.trim());
    }
  });

  document.getElementById('mediaTypeSelect').addEventListener('change', () => {
    if (currentMode === 'search') {
      searchMedia(currentQuery);
    } else if (currentMode === 'collection') {
      getCollectionMedia(currentCollectionId);
    } else if (getMediaType() === 'videos') {
      getPopularVideos();
    } else {
      getCuratedPhotos();
    }
  });

  document.getElementById('curatedBtn').addEventListener('click', () => {
    getCuratedPhotos();
  });

  document.getElementById('popularVideosBtn').addEventListener('click', () => {
    getPopularVideos();
  });

  document.getElementById('collectionBtn').addEventListener('click', () => {
    getCollectionMedia(document.getElementById('collectionIdInput').value.trim());
  });

  document.getElementById('prevBtn').addEventListener('click', () => {
    goToPage(currentPage - 1);
  });

  document.getElementById('nextBtn').addEventListener('click', () => {
    goToPage(currentPage + 1);
  });

  function persistentMediaDialog(id, initialFocus) {
    const overlay = document.getElementById(id);
    return window.AdminMediaDialog.create({
      overlay,
      panel: overlay.querySelector('.modal-content'),
      initialFocus: document.getElementById(initialFocus),
      fallbackFocus: document.getElementById('searchInput'),
      reveal: () => overlay.classList.add('active'),
      conceal: () => overlay.classList.remove('active'),
    });
  }

  const previewDialog = persistentMediaDialog('photoModal', 'modalClose');
  const assignmentDialog = persistentMediaDialog('assignmentModal', 'assignmentClose');

  document.getElementById('modalClose').addEventListener('click', () => previewDialog.close());
  document.getElementById('photoModal').addEventListener('click', event => {
    if (event.target.id === 'photoModal') {
      previewDialog.close();
    }
  });
  document.getElementById('assignmentModal').addEventListener('click', event => {
    if (event.target.id === 'assignmentModal') {
      closeAssignmentModal();
    }
  });

  document.getElementById('modalCopyUrl').addEventListener('click', () => {
    if (selectedMedia) {
      copyToClipboard(selectedMedia.mediaUrl);
    }
  });

  document.getElementById('modalUseHomepage').addEventListener('click', () => {
    if (selectedMedia) {
      // Carry the original card trigger through the preview-to-assignment handoff.
      const trigger = previewDialog.close({ restoreFocus: false });
      showAssignmentModal(selectedMedia, trigger);
    }
  });

  document.getElementById('assignmentClose').addEventListener('click', closeAssignmentModal);
  document.getElementById('assignmentCancel').addEventListener('click', closeAssignmentModal);
  document.getElementById('assignmentSave').addEventListener('click', saveHomepageAssignment);

  document.getElementById('modalViewPexels').addEventListener('click', () => {
    if (selectedMedia) {
      window.open(selectedMedia.pexelsUrl, '_blank');
    }
  });

  document.getElementById('backToDashboard')?.addEventListener('click', () => {
    window.location.href = '/admin';
  });

  async function init() {
    const isConfigured = await checkPexelsStatus();
    if (isConfigured) {
      await loadCategories();
      if (!mediaGeneration) {
        getCuratedPhotos();
      }
    }
  }

  init();
})();
