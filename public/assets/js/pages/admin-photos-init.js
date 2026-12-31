(function () {
  async function startPhotos() {
    // ── Auth ──────────────────────────────────────────────────────────────────
    // Try v1 endpoint first; fall back to legacy path so either server config works.
    async function checkAuth() {
      const endpoints = ['/api/v1/auth/me', '/api/auth/me'];
      for (const url of endpoints) {
        try {
          const data = await AdminShared.api(url);
          const user = data.user;
          if (user && user.role === 'admin') {
            return true;
          }
          if (user) {
            return false;
          } // authenticated but not admin
        } catch {
          // try next endpoint
        }
      }
      return false;
    }

    const isAdmin = await checkAuth();
    if (!isAdmin) {
      window.location.href = '/auth';
      return;
    }

    // ── State ─────────────────────────────────────────────────────────────────
    let photos = [];
    let photoLoadStatus = 'loading';
    let libraryUnavailable = false;
    let loadSequence = 0;
    let suppliers = [];
    let selectedSupplier = null;
    let autoApprove = null;
    let policyBusy = true;

    // ── DOM refs ──────────────────────────────────────────────────────────────
    const queueEl = document.getElementById('photoQueue');
    const searchInput = document.getElementById('searchSupplier');
    const supplierFilter = document.getElementById('supplierNameFilter');
    const supplierDropdown = document.getElementById('supplierDropdown');
    const statusBanner = document.getElementById('photoStatusBanner');
    const toggleEl = document.getElementById('photoAutoApproveToggle');
    const toggleStateLabel = document.getElementById('photoToggleStateLabel');
    const batchBar = document.getElementById('photoBatchActionsBar');
    const batchCount = document.getElementById('photoBatchCount');
    const batchApproveBtn = document.getElementById('photoBatchApproveBtn');
    const batchRejectBtn = document.getElementById('photoBatchRejectBtn');

    // ── Helpers ───────────────────────────────────────────────────────────────
    function escapeHtml(unsafe) {
      return AdminShared.escapeHtml(unsafe);
    }

    function showToast(message, type) {
      AdminShared.showToast(message, type);
    }

    async function showConfirmModal(message) {
      // AdminShared.showConfirmModal resolves a plain true/false (not an object)
      const confirmed = await AdminShared.showConfirmModal({ title: 'Confirm', message });
      return confirmed === true;
    }

    function formatDate(timestamp) {
      return AdminShared.formatDate(timestamp);
    }

    function formatFileSize(bytes) {
      if (bytes === null || bytes === undefined || typeof bytes !== 'number' || bytes < 0) {
        return '';
      }
      if (bytes === 0) {
        return '0 B';
      }
      const k = 1024;
      const sizes = ['B', 'KB', 'MB', 'GB'];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return `${Math.round((bytes / Math.pow(k, i)) * 100) / 100} ${sizes[i]}`;
    }

    // Stable ID for gallery photos that don't have an explicit id.
    // Two independent FNV-1a passes (one forward, one reverse) over the same
    // `supplierId:url` string are combined into a single ID. Using two passes
    // significantly reduces the collision probability compared to a single hash:
    // each pass independently has ~1-in-4B odds of collision, so the combined
    // result has ~1-in-18 quintillion odds — safe for a UI display deduplication.
    function stablePhotoId(supplierId, url) {
      const raw = `${supplierId}:${url}`;
      let h1 = 0x811c9dc5;
      for (let i = 0; i < raw.length; i++) {
        h1 ^= raw.charCodeAt(i);
        h1 = Math.imul(h1, 0x01000193) >>> 0;
      }
      let h2 = 0xcbf29ce4;
      for (let i = raw.length - 1; i >= 0; i--) {
        h2 ^= raw.charCodeAt(i);
        h2 = Math.imul(h2, 0x01000193) >>> 0;
      }
      return `gallery_${supplierId}_${h1.toString(36)}${h2.toString(36)}`;
    }

    // ── Status banner ─────────────────────────────────────────────────────────
    const policyRetry = document.getElementById('photoPolicyRetry');

    function updateToggleUI() {
      const known = typeof autoApprove === 'boolean';
      if (toggleEl) {
        toggleEl.checked = autoApprove === true;
        toggleEl.indeterminate = !known;
        toggleEl.disabled = policyBusy || !known;
      }
      if (toggleStateLabel) {
        toggleStateLabel.textContent = policyBusy
          ? 'Checking…'
          : !known
            ? 'Unknown'
            : autoApprove
              ? 'ON'
              : 'OFF';
        toggleStateLabel.className = `ap-toggle-state ${autoApprove === true && !policyBusy ? 'ap-toggle-state--on' : 'ap-toggle-state--off'}`;
      }
      if (policyRetry) {
        policyRetry.hidden = known || policyBusy;
        policyRetry.disabled = policyBusy;
      }
      if (statusBanner) {
        const message = policyBusy
          ? 'Checking auto-approval policy…'
          : !known
            ? 'Auto-approval policy unavailable. Retry to confirm before changing it.'
            : autoApprove
              ? 'Auto-approval enabled. New uploads are automatically approved. Existing held photos still need a decision.'
              : 'Manual moderation active. New uploads are held for review.';
        statusBanner.textContent = message;
      }
    }

    async function loadAutoApproveFlag() {
      policyBusy = true;
      autoApprove = null;
      updateToggleUI();
      try {
        const data = await AdminShared.api('/api/admin/settings/features');
        if (typeof data?.photoAutoApprove !== 'boolean') {
          throw new Error('Invalid auto-approval policy');
        }
        autoApprove = data.photoAutoApprove;
      } catch (err) {
        console.error('Failed to load feature flags:', err);
      } finally {
        policyBusy = false;
        updateToggleUI();
      }
    }

    async function saveAutoApproveFlag(newValue) {
      if (policyBusy || typeof autoApprove !== 'boolean') {
        updateToggleUI();
        return;
      }
      policyBusy = true;
      autoApprove = null;
      updateToggleUI();
      try {
        const receipt = await AdminShared.adminFetch('/api/admin/settings/features', {
          method: 'PUT',
          body: { photoAutoApprove: newValue },
        });
        if (receipt?.success !== true || receipt.features?.photoAutoApprove !== newValue) {
          throw new Error('Policy change not confirmed');
        }
        autoApprove = receipt.features.photoAutoApprove;
        showToast(`Auto-approve uploads ${newValue ? 'enabled' : 'disabled'}`, 'success');
      } catch (err) {
        console.error('Failed to save feature flag:', err);
        showToast('Policy change not confirmed. Retry to check the current setting.', 'error');
      } finally {
        policyBusy = false;
        updateToggleUI();
      }
      await loadPhotos();
    }

    if (toggleEl) {
      toggleEl.addEventListener('change', () => saveAutoApproveFlag(toggleEl.checked));
    }
    policyRetry?.addEventListener('click', async () => {
      if (policyBusy) {
        return;
      }
      await loadAutoApproveFlag();
      await loadPhotos();
    });

    // ── Data loading ──────────────────────────────────────────────────────────
    async function loadSuppliers() {
      try {
        const data = await AdminShared.api('/api/admin/suppliers');
        suppliers = data.items || data.suppliers || [];
      } catch (err) {
        console.error('Error loading suppliers:', err);
        suppliers = [];
      }
    }

    async function loadPhotos() {
      if (!queueEl) {
        return;
      }
      const sequence = ++loadSequence;
      photoLoadStatus = 'loading';
      photos = [];
      queueEl.innerHTML = '<div class="card"><p>Loading photos…</p></div>';
      updateBatchBar();
      const libraryRequested = autoApprove === true;
      const pendingRequest = AdminShared.api('/api/admin/photos/pending');
      const libraryRequest = libraryRequested
        ? AdminShared.api('/api/admin/photos/library')
        : Promise.resolve({ photos: [] });
      const [pending, library] = await Promise.allSettled([
        pendingRequest,
        libraryRequest,
        loadSuppliers(),
      ]);
      if (sequence !== loadSequence) {
        return;
      }
      const valid = result => result.status === 'fulfilled' && Array.isArray(result.value?.photos);
      if (!valid(pending)) {
        photoLoadStatus = 'error';
        queueEl.innerHTML =
          '<div class="card"><p>Failed to load held photos.</p><button type="button" class="ef-cta btn btn-sm" data-photo-retry>Retry photos</button></div>';
        return;
      }
      libraryUnavailable = libraryRequested && !valid(library);
      const normalise = (photo, held) => ({
        ...photo,
        id: photo.id || stablePhotoId(photo.supplierId || '', photo.url || ''),
        uploadedAt: photo.uploadedAt || null,
        held,
      });
      // Decisions are derived exclusively from the held queue, never the upload policy.
      const held = pending.value.photos.map(photo => normalise(photo, true));
      const gallery =
        !libraryUnavailable && libraryRequested
          ? library.value.photos.map(photo => normalise(photo, false))
          : [];
      photos = [
        ...held,
        ...gallery.filter(
          photo =>
            !held.some(
              item =>
                item.id === photo.id ||
                (item.supplierId === photo.supplierId && item.url && item.url === photo.url)
            )
        ),
      ];
      photoLoadStatus = 'ready';
      renderPhotos();
    }

    // ── Moderation actions ────────────────────────────────────────────────────
    window.approvePhoto = async function approvePhoto(photoId) {
      try {
        await AdminShared.adminFetch(`/api/admin/photos/${encodeURIComponent(photoId)}/approve`, {
          method: 'POST',
        });
        showToast('Photo approved', 'success');
        await loadPhotos();
      } catch (err) {
        console.error('Error approving photo:', err);
        showToast('Failed to approve photo', 'error');
      }
    };

    window.rejectPhoto = async function rejectPhoto(photoId) {
      const confirmed = await showConfirmModal('Are you sure you want to reject this photo?');
      if (!confirmed) {
        return;
      }
      try {
        await AdminShared.adminFetch(`/api/admin/photos/${encodeURIComponent(photoId)}/reject`, {
          method: 'POST',
          body: { rejectionReason: '' },
        });
        showToast('Photo rejected', 'success');
        await loadPhotos();
      } catch (err) {
        console.error('Error rejecting photo:', err);
        showToast('Failed to reject photo', 'error');
      }
    };

    // Inline onclick="" attributes are blocked by the site's Content-Security-Policy
    // (script-src-attr 'none'), so the card buttons are handled by one delegated listener.
    if (queueEl) {
      queueEl.addEventListener('click', event => {
        if (event.target.closest('[data-photo-retry]')) {
          loadPhotos();
          return;
        }
        const button = event.target.closest('[data-photo-action]');
        if (!button || !queueEl.contains(button)) {
          return;
        }
        const photoId = button.dataset.photoId;
        if (button.dataset.photoAction === 'approve') {
          window.approvePhoto(photoId);
        } else if (button.dataset.photoAction === 'reject') {
          window.rejectPhoto(photoId);
        }
      });
    }

    // ── Batch actions ─────────────────────────────────────────────────────────
    function getSelectedIds() {
      if (!queueEl) {
        return [];
      }
      return Array.from(queueEl.querySelectorAll('.photo-queue__checkbox:checked'))
        .map(el => el.dataset.photoId)
        .filter(Boolean);
    }

    function updateBatchBar() {
      if (!batchBar) {
        return;
      }
      const ids = getSelectedIds();
      if (ids.length > 0) {
        batchBar.classList.add('active');
        if (batchCount) {
          batchCount.textContent = `${ids.length} selected`;
        }
      } else {
        batchBar.classList.remove('active');
      }
    }

    if (batchApproveBtn) {
      batchApproveBtn.addEventListener('click', async () => {
        const ids = getSelectedIds();
        if (ids.length === 0) {
          showToast('No photos selected', 'warning');
          return;
        }
        const confirmed = await showConfirmModal(`Approve ${ids.length} photo(s)?`);
        if (!confirmed) {
          return;
        }
        try {
          for (const id of ids) {
            await AdminShared.adminFetch(`/api/admin/photos/${encodeURIComponent(id)}/approve`, {
              method: 'POST',
            });
          }
          showToast(`${ids.length} photo(s) approved`, 'success');
          await loadPhotos();
        } catch (err) {
          console.error('Batch approve error:', err);
          showToast('Failed to approve photos', 'error');
        }
      });
    }

    if (batchRejectBtn) {
      batchRejectBtn.addEventListener('click', async () => {
        const ids = getSelectedIds();
        if (ids.length === 0) {
          showToast('No photos selected', 'warning');
          return;
        }
        const confirmed = await showConfirmModal(`Reject ${ids.length} photo(s)?`);
        if (!confirmed) {
          return;
        }
        try {
          for (const id of ids) {
            await AdminShared.adminFetch(`/api/admin/photos/${encodeURIComponent(id)}/reject`, {
              method: 'POST',
              body: { rejectionReason: '' },
            });
          }
          showToast(`${ids.length} photo(s) rejected`, 'success');
          await loadPhotos();
        } catch (err) {
          console.error('Batch reject error:', err);
          showToast('Failed to reject photos', 'error');
        }
      });
    }

    // ── Rendering ─────────────────────────────────────────────────────────────
    function renderPhotos() {
      if (!queueEl) {
        return;
      }

      if (photoLoadStatus !== 'ready') {
        return;
      }
      const libraryWarning = libraryUnavailable
        ? '<div class="card"><p>Photo library unavailable. Held photos are shown below.</p><button type="button" class="ef-cta btn btn-sm" data-photo-retry>Retry photos</button></div>'
        : '';
      const searchTerm = (searchInput ? searchInput.value : '').toLowerCase().trim();
      let filtered = photos;

      if (searchTerm) {
        filtered = filtered.filter(p => (p.supplierName || '').toLowerCase().includes(searchTerm));
      }
      if (selectedSupplier) {
        filtered = filtered.filter(p => p.supplierId === selectedSupplier.id);
      }

      if (filtered.length === 0) {
        const emptyMsg = searchTerm
          ? 'No photos found matching your search.'
          : autoApprove === true && !libraryUnavailable
            ? 'No photos in the library yet. No photos awaiting approval.'
            : 'No photos awaiting approval.';
        queueEl.innerHTML = `${libraryWarning}
        <div class="photo-queue__empty">
          <div>${emptyMsg}</div>
        </div>`;
        updateBatchBar();
        return;
      }

      const countText = `Showing ${filtered.length} photo${filtered.length !== 1 ? 's' : ''}${photos.length !== filtered.length ? ` (filtered from ${photos.length} total)` : ''}`;

      queueEl.innerHTML = `${libraryWarning}
      <p class="ap-photo-count">${countText}</p>
      ${filtered.map(photo => renderPhotoCard(photo)).join('')}`;

      // Attach checkbox change listeners for batch bar
      queueEl.querySelectorAll('.photo-queue__checkbox').forEach(cb => {
        cb.addEventListener('change', updateBatchBar);
      });
      updateBatchBar();
    }

    function renderPhotoCard(photo) {
      const safeId = escapeHtml(photo.id || '');
      const safeUrl = escapeHtml(photo.url || photo.thumbnail || '');
      const safeSupplierName = escapeHtml(photo.supplierName || 'Unknown');
      const safeSupplierId = escapeHtml(photo.supplierId || '');
      const safeCaption = photo.caption ? escapeHtml(photo.caption) : '';

      const badgeHtml = !photo.held
        ? '<span class="photo-queue__badge photo-queue__badge--approved">In library</span>'
        : '<span class="photo-queue__badge photo-queue__badge--pending">Pending</span>';

      const sizeHtml = photo.size
        ? `<span class="photo-queue__badge">${formatFileSize(photo.size)}</span>`
        : '';

      const actionsHtml = !photo.held
        ? ''
        : `
      <div class="photo-queue__actions">
        <button class="ef-cta photo-queue__btn photo-queue__btn--approve" data-photo-action="approve" data-photo-id="${safeId}" type="button">Approve</button>
        <button class="ef-cta photo-queue__btn photo-queue__btn--reject" data-photo-action="reject" data-photo-id="${safeId}" type="button">Reject</button>
      </div>`;

      const checkboxHtml = !photo.held
        ? ''
        : `
      <input type="checkbox" class="photo-queue__checkbox" data-photo-id="${safeId}" aria-label="Select photo">`;

      return `
      <div class="photo-queue__item" data-photo-id="${safeId}">
        ${checkboxHtml}
        <img class="photo-queue__image" src="${safeUrl}" alt="Supplier photo" loading="lazy">
        <div class="photo-queue__details">
          <div class="photo-queue__meta">
            ${badgeHtml}
            ${sizeHtml}
          </div>
          <div class="photo-queue__supplier">
            Supplier: ${safeSupplierName}
            · <a href="/admin-supplier-detail?id=${safeSupplierId}">View supplier record</a>
          </div>
          ${safeCaption ? `<div class="small">${safeCaption}</div>` : ''}
          <div class="small" style="color:#566176;">Uploaded: ${formatDate(photo.uploadedAt)}</div>
          ${actionsHtml}
        </div>
      </div>`;
    }

    // ── Search & filter ───────────────────────────────────────────────────────
    if (searchInput) {
      searchInput.addEventListener('input', renderPhotos);
    }

    if (supplierFilter) {
      supplierFilter.setAttribute('aria-expanded', 'false');

      supplierFilter.addEventListener('input', function () {
        const term = this.value.toLowerCase().trim();

        if (!term) {
          hideDropdown();
          selectedSupplier = null;
          renderPhotos();
          return;
        }

        const matched = suppliers.filter(s => (s.name || '').toLowerCase().includes(term));

        if (matched.length === 0) {
          hideDropdown();
          return;
        }

        // Photo counts per supplier
        const counts = {};
        photos.forEach(p => {
          if (p.supplierId) {
            counts[p.supplierId] = (counts[p.supplierId] || 0) + 1;
          }
        });

        if (supplierDropdown) {
          supplierDropdown.innerHTML = matched
            .map(s => {
              const count = counts[s.id] || 0;
              return `<li role="option" data-supplier-id="${escapeHtml(s.id)}">
            <span class="sd-name">${escapeHtml(s.name || 'Unknown')}</span>
            <span class="sd-count">${count} photo${count !== 1 ? 's' : ''}</span>
          </li>`;
            })
            .join('');

          supplierDropdown.removeAttribute('hidden');
          supplierFilter.setAttribute('aria-expanded', 'true');

          supplierDropdown.querySelectorAll('li').forEach(item => {
            item.addEventListener('click', function () {
              const id = this.dataset.supplierId;
              selectedSupplier = suppliers.find(s => s.id === id) || null;
              if (selectedSupplier) {
                supplierFilter.value = selectedSupplier.name || 'Unknown';
              }
              hideDropdown();
              renderPhotos();
            });
          });
        }
      });

      supplierFilter.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          hideDropdown();
        } else if (e.key === 'Backspace' || e.key === 'Delete') {
          if (this.value.length <= 1) {
            selectedSupplier = null;
            renderPhotos();
          }
        }
      });
    }

    document.addEventListener('click', e => {
      if (
        supplierFilter &&
        supplierDropdown &&
        !supplierFilter.contains(e.target) &&
        !supplierDropdown.contains(e.target)
      ) {
        hideDropdown();
      }
    });

    function hideDropdown() {
      if (supplierDropdown) {
        supplierDropdown.setAttribute('hidden', '');
      }
      if (supplierFilter) {
        supplierFilter.setAttribute('aria-expanded', 'false');
      }
    }

    // ── Init ──────────────────────────────────────────────────────────────────
    await loadAutoApproveFlag();
    await loadPhotos();

    // A link such as /admin-photos?supplierId=ID (from the supplier page) shows only that supplier
    const linkedSupplierId = new URLSearchParams(window.location.search).get('supplierId');
    if (linkedSupplierId) {
      selectedSupplier = suppliers.find(s => s.id === linkedSupplierId) || null;
      if (selectedSupplier && supplierFilter) {
        supplierFilter.value = selectedSupplier.name || 'Unknown';
      }
      renderPhotos();
    }
  }

  // Photos is a tab of the Moderation page: load its list the first time the tab is opened.
  let started = false;
  window.AdminPhotos = {
    start() {
      if (started) {
        return;
      }
      started = true;
      startPhotos();
    },
  };
})();
