(async function () {
  'use strict';

  let allListings = [];
  let currentFilter = 'all';
  const selectedListings = new Set();
  let bulkBusy = false;
  let singleBusy = false;
  let loadSequence = 0;
  let listingsReady = false;

  const tradeCategories = {
    tools: 'Tools & equipment',
    materials: 'Building materials',
    plumbing: 'Plumbing & heating',
    electrical: 'Electrical supplies',
    garden: 'Garden & landscaping',
    fixtures: 'Fixtures & fittings',
    workwear: 'Workwear & accessories',
  };
  const isTradeCategory = category => Object.hasOwn(tradeCategories, category);
  const decisionVersion = listing => ({
    expectedStatus: listing.status,
    expectedUpdatedAt: listing.updatedAt ?? null,
  });
  const canRestore = listing =>
    isTradeCategory(listing.category) &&
    (['sold', 'removed'].includes(listing.status) ||
      (listing.status === 'active' && listing.approved !== true));
  const restoreLabel = listing =>
    listing.status === 'sold' ? 'Relist' : listing.status === 'removed' ? 'Restore' : 'Publish';
  const statusText = listing =>
    listing.status === 'active' && listing.approved !== true ? 'Unpublished' : listing.status;

  function knownListingDate(value) {
    if (
      typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
        value
      )
    ) {
      return null;
    }
    const day = value.slice(0, 10);
    const calendarDay = new Date(`${day}T00:00:00Z`);
    const time = Date.parse(value);
    if (
      !Number.isFinite(time) ||
      !Number.isFinite(calendarDay.getTime()) ||
      calendarDay.toISOString().slice(0, 10) !== day
    ) {
      return null;
    }
    return value.length === 10 ? value : new Date(time).toISOString();
  }

  function formatDateTime(dateLike) {
    if (!dateLike) {
      return 'Unknown date';
    }
    const date = new Date(dateLike);
    if (dateLike.length === 10) {
      return date.toLocaleDateString('en-GB', { timeZone: 'UTC' });
    }
    return `${date.toLocaleDateString('en-GB', { timeZone: 'Europe/London' })} ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })}`;
  }

  function textOr(value, fallback) {
    return typeof value === 'string' && value ? value : fallback;
  }

  function normalizeListing(value) {
    const listing = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const id =
      typeof listing.id === 'string' && listing.id.trim() && listing.id === listing.id.trim()
        ? listing.id
        : null;
    return {
      ...listing,
      id,
      title: textOr(listing.title, 'Untitled listing'),
      description: textOr(listing.description, ''),
      category: textOr(listing.category, 'other'),
      condition: textOr(listing.condition, 'good'),
      location: textOr(listing.location, ''),
      userEmail: textOr(listing.userEmail, 'Unknown user'),
      status: textOr(listing.status, 'pending'),
      price: Number.isFinite(Number(listing.price)) ? Number(listing.price) : 0,
      createdAt: knownListingDate(listing.createdAt),
      images: Array.isArray(listing.images) ? listing.images : [],
    };
  }

  function normalizeListings(rows) {
    const listings = rows.map(normalizeListing);
    const counts = new Map();
    for (const listing of listings) {
      if (listing.id !== null) {
        counts.set(listing.id, (counts.get(listing.id) || 0) + 1);
      }
    }
    return listings.map(listing => ({
      ...listing,
      actionable: listing.id !== null && counts.get(listing.id) === 1,
    }));
  }

  function findActionableListing(id) {
    return allListings.find(listing => listing.actionable && listing.id === id);
  }

  function getSelectableListings() {
    return getFilteredListings().filter(listing => listing.actionable);
  }

  function newestValidDateFirst(a, b) {
    const aTime = a.createdAt === null ? -Infinity : Date.parse(a.createdAt);
    const bTime = b.createdAt === null ? -Infinity : Date.parse(b.createdAt);
    return aTime === bTime ? 0 : bTime - aTime;
  }

  // Fetch listings
  async function loadListings({ preserveSelection = false } = {}) {
    const sequence = ++loadSequence;
    listingsReady = false;
    if (!preserveSelection) {
      selectedListings.clear();
    }
    updateBulkActionsBar();
    try {
      const res = await fetch('/api/admin/marketplace/listings', {
        credentials: 'include',
      });
      if (!res.ok) {
        throw new Error('Failed to fetch listings');
      }
      const data = await res.json();
      if (sequence !== loadSequence) {
        return false;
      }
      if (!Array.isArray(data.listings)) {
        throw new Error('Invalid listings response');
      }
      allListings = normalizeListings(data.listings).sort((a, b) => {
        if (a.status === 'pending' && b.status !== 'pending') {
          return -1;
        }
        if (a.status !== 'pending' && b.status === 'pending') {
          return 1;
        }
        return newestValidDateFirst(a, b);
      });
      listingsReady = true;
      updateStats();
      renderListings();
      document.getElementById('lastUpdatedText').textContent =
        `Last updated: ${formatDateTime(new Date().toISOString())}`;
      return true;
    } catch (error) {
      if (sequence !== loadSequence) {
        return false;
      }
      allListings = [];
      listingsReady = false;
      selectedListings.clear();
      updateBulkActionsBar();
      document.getElementById('lastUpdatedText').textContent =
        'Refresh failed — listings unavailable';
      console.error('Error loading listings:', error);
      document.getElementById('listings-container').innerHTML =
        '<div class="card"><p class="error">Failed to load listings</p></div>';
      return false;
    }
  }

  // Update stats
  function updateStats() {
    const total = allListings.length;
    const pendingCount = allListings.filter(l => l.status === 'pending').length;
    const activeCount = allListings.filter(l => l.status === 'active').length;
    const soldCount = allListings.filter(l => l.status === 'sold').length;

    document.getElementById('stat-total').textContent = total;
    document.getElementById('stat-pending').textContent = pendingCount;
    document.getElementById('stat-active').textContent = activeCount;
    document.getElementById('stat-sold').textContent = soldCount;

    const approvalRate = total > 0 ? Math.round(((activeCount + soldCount) / total) * 100) : 0;
    const sellThroughRate =
      activeCount + soldCount > 0 ? Math.round((soldCount / (activeCount + soldCount)) * 100) : 0;
    const pendingListings = allListings.filter(l => l.status === 'pending');
    const pendingTimes = pendingListings.map(l =>
      l.createdAt === null || l.createdAt.length === 10 ? null : Date.parse(l.createdAt)
    );
    const now = Date.now();
    let oldestPendingAge = '—';
    if (pendingTimes.length) {
      if (pendingTimes.some(time => time === null || time > now)) {
        oldestPendingAge = 'Unknown';
      } else {
        const oldest = pendingTimes.reduce((minimum, time) => Math.min(minimum, time), now);
        const days = Math.floor((now - oldest) / (1000 * 60 * 60 * 24));
        oldestPendingAge = days === 0 ? '<1d' : `${days}d`;
      }
    }

    document.getElementById('hero-approval-rate').textContent = `${approvalRate}%`;
    document.getElementById('hero-sell-through').textContent = `${sellThroughRate}%`;
    document.getElementById('hero-pending-age').textContent = oldestPendingAge;

    document.getElementById('stat-total-footnote').textContent =
      total === 0 ? 'No listings yet' : 'All listing states';
    document.getElementById('stat-pending-footnote').textContent =
      pendingCount > 0 ? `${pendingCount} awaiting review` : 'Queue clear';
    document.getElementById('stat-active-footnote').textContent =
      activeCount > 0 ? `${activeCount} active records` : 'No active inventory';
    document.getElementById('stat-sold-footnote').textContent =
      soldCount > 0 ? `${soldCount} marked sold` : 'No completed sales yet';
  }

  function renderListingActions(listing) {
    if (!listing.actionable) {
      return `<span class="small">${listing.id === null ? 'Record ID unavailable' : 'Record ID ambiguous'} · Read-only</span>`;
    }
    const id = escapeHtml(listing.id);
    const buttons = [
      `<button class="cta" data-listing-action="edit" data-listing-id="${id}">Edit</button>`,
    ];
    if (listing.status === 'pending') {
      if (isTradeCategory(listing.category)) {
        buttons.push(
          `<button class="cta" data-listing-action="approve" data-listing-id="${id}">Approve</button>`
        );
      }
      buttons.push(
        `<button class="cta secondary" data-listing-action="reject" data-listing-id="${id}">Reject</button>`
      );
    }
    if (listing.status === 'active' && listing.approved === true) {
      buttons.push(
        `<button class="cta secondary" data-listing-action="sold" data-listing-id="${id}">Mark Sold</button>`
      );
    }
    if (canRestore(listing)) {
      buttons.push(
        `<button class="cta secondary" data-listing-action="restore" data-listing-id="${id}">${restoreLabel(listing)}</button>`
      );
    }
    buttons.push(
      `<button class="cta ghost" data-listing-action="delete" data-listing-id="${id}">Delete</button>`
    );
    return buttons.join('');
  }

  // Render listings
  function renderListings() {
    const container = document.getElementById('listings-container');
    if (!listingsReady) {
      return;
    }
    const filtered = getFilteredListings();
    const visible = new Set(
      filtered.filter(listing => listing.actionable).map(listing => listing.id)
    );
    for (const id of selectedListings) {
      if (!visible.has(id)) {
        selectedListings.delete(id);
      }
    }
    updateBulkActionsBar();

    if (filtered.length === 0) {
      container.innerHTML =
        '<div class="card"><p>No listings found. Try widening filters or clear search.</p></div>';
      return;
    }

    container.innerHTML = filtered
      .map(
        listing => `
      <div class="listing-card">
        <div style="display:flex;align-items:flex-start;gap:8px;">
          ${listing.actionable ? `<input type="checkbox" data-listing-select="${escapeHtml(listing.id)}" aria-label="Select ${escapeHtml(listing.title)}" ${selectedListings.has(listing.id) ? 'checked' : ''} ${bulkBusy || !listingsReady ? 'disabled' : ''} style="margin-top:4px;cursor:pointer;">` : ''}
          ${
            listing.images?.[0]
              ? `<img src="${escapeHtml(listing.images[0])}" alt="${escapeHtml(listing.title)}" class="listing-image">`
              : '<div class="listing-image"></div>'
          }
        </div>
        <div class="listing-info">
          <h3>${escapeHtml(listing.title)}</h3>
          <p class="small">${escapeHtml(listing.description.slice(0, 150))}${listing.description.length > 150 ? '...' : ''}</p>
          <div class="listing-meta">
            <span><strong>£${listing.price.toFixed(2)}</strong></span>
            <span>${escapeHtml(listing.location || 'No location')}</span>
            <span>Category: ${escapeHtml(isTradeCategory(listing.category) ? tradeCategories[listing.category] : listing.category)}</span>
            ${!isTradeCategory(listing.category) ? '<span>Hidden from public marketplace</span>' : ''}
            <span>Condition: ${escapeHtml(listing.condition)}</span>
          </div>
          <div class="listing-meta" style="margin-top:8px">
            <span>Posted by: ${escapeHtml(listing.userEmail)}</span>
            <span>${formatDateTime(listing.createdAt)}</span>
          </div>
        </div>
        <div class="listing-actions">
          <span class="status-badge status-${listing.status === 'active' && listing.approved !== true ? 'pending' : escapeHtml(listing.status)}">${escapeHtml(statusText(listing))}</span>
          ${renderListingActions(listing)}
        </div>
      </div>
    `
      )
      .join('');
    updateBulkActionsBar();
  }

  function beginSingleMutation({ confirming = false } = {}) {
    if (singleBusy || bulkBusy || !listingsReady) {
      return false;
    }
    singleBusy = true;
    // The opener must remain focusable while the shared prompt is open.
    // The guard still excludes every other mutation until confirmation.
    if (!confirming) {
      updateBulkActionsBar();
    }
    return true;
  }

  function endSingleMutation() {
    singleBusy = false;
    updateBulkActionsBar();
  }

  // Approve/reject listing
  window.approveListing = async function (id, approved) {
    const listing = findActionableListing(id);
    if (listing?.status !== 'pending' || !beginSingleMutation()) {
      return;
    }
    try {
      const res = await fetch(`/api/admin/marketplace/listings/${id}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': window.__CSRF_TOKEN__ || '',
        },
        credentials: 'include',
        body: JSON.stringify({ approved, ...decisionVersion(listing) }),
      });

      const data = await res.json();
      if (!res.ok || data.ok !== true) {
        if (res.status === 409) {
          await loadListings();
        }
        throw new Error(data.error || 'Failed to update listing');
      }

      const updated = await loadListings();
      const current = findActionableListing(id);
      const confirmed =
        updated &&
        current?.approved === approved &&
        current.status === (approved ? 'active' : 'removed');
      showToast(
        confirmed
          ? data.unchanged
            ? 'Already approved'
            : approved
              ? 'Listing approved'
              : 'Listing rejected'
          : 'Decision saved; current state could not be confirmed.',
        confirmed ? 'success' : 'info'
      );
    } catch (error) {
      console.error('Error updating listing:', error);
      showToast(error.message || 'Failed to update listing', 'error');
    } finally {
      endSingleMutation();
    }
  };

  // Restoring is a deliberate, individually confirmed decision; never a bulk approval.
  window.restoreListing = async function (id) {
    const listing = findActionableListing(id);
    if (!listing || !canRestore(listing) || !beginSingleMutation({ confirming: true })) {
      return;
    }
    try {
      const label = restoreLabel(listing);
      if (
        !(await AdminShared.showConfirmModal({
          title: `${label} listing?`,
          message: `${label} "${listing.title}" and make it publicly available again?`,
          confirmText: label,
        }))
      ) {
        return;
      }
      updateBulkActionsBar();
      const response = await fetch(
        `/api/admin/marketplace/listings/${encodeURIComponent(id)}/restore`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': window.__CSRF_TOKEN__ || '',
          },
          credentials: 'include',
          body: JSON.stringify(decisionVersion(listing)),
        }
      );
      const data = await response.json();
      if (!response.ok || data.ok !== true) {
        if (response.status === 409) {
          await loadListings();
        }
        throw new Error(data.error || 'Could not publish listing');
      }
      const refreshed = await loadListings();
      const current = findActionableListing(id);
      const published =
        refreshed &&
        current?.status === 'active' &&
        current.approved === true &&
        isTradeCategory(current.category);
      showToast(
        published
          ? 'Listing published'
          : 'Publication saved; current visibility could not be confirmed.',
        published ? 'success' : 'info'
      );
    } catch (error) {
      showToast(error.message || 'Could not publish listing', 'error');
    } finally {
      endSingleMutation();
    }
  };

  // Mark as sold
  window.markAsSold = async function (id) {
    if (!findActionableListing(id) || !beginSingleMutation()) {
      return;
    }
    try {
      const res = await fetch(`/api/marketplace/listings/${id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': window.__CSRF_TOKEN__ || '',
        },
        credentials: 'include',
        body: JSON.stringify({ status: 'sold' }),
      });

      if (!res.ok) {
        throw new Error('Failed to update listing');
      }

      showToast('Listing marked as sold');
      await loadListings();
    } catch (error) {
      console.error('Error updating listing:', error);
      showToast('Failed to update listing', 'error');
    } finally {
      endSingleMutation();
    }
  };

  // Delete listing (admin endpoint with audit logging)
  window.deleteListing = async function (id) {
    if (!findActionableListing(id) || !beginSingleMutation({ confirming: true })) {
      return;
    }
    try {
      if (
        !(await AdminShared.showConfirmModal({
          title: 'Delete Listing',
          message:
            'Are you sure you want to delete this listing? All associated images will be removed.',
          confirmText: 'Delete',
        }))
      ) {
        return;
      }

      updateBulkActionsBar();
      const res = await fetch(`/api/admin/marketplace/listings/${id}`, {
        method: 'DELETE',
        headers: {
          'X-CSRF-Token': window.__CSRF_TOKEN__ || '',
        },
        credentials: 'include',
      });

      if (!res.ok) {
        throw new Error('Failed to delete listing');
      }

      const data = await res.json();
      if (data.ok !== true) {
        throw new Error('Deletion was not confirmed by the server');
      }
      const refreshed = await loadListings();
      if (!refreshed || allListings.some(row => row.id === id)) {
        showToast('Deletion could not be confirmed. Refresh before retrying.', 'error');
        return;
      }
      const imageMsg =
        data.deletedImageCount > 0 ? ` (${data.deletedImageCount} images removed)` : '';
      showToast(`Listing deleted${imageMsg}`);
    } catch (error) {
      console.error('Error deleting listing:', error);
      showToast('Failed to delete listing', 'error');
    } finally {
      endSingleMutation();
    }
  };

  // Edit listing
  window.editListing = function (id) {
    const listing = findActionableListing(id);
    if (!listing) {
      return;
    }

    // Create modal for editing
    const modal = document.createElement('div');
    modal.className = 'modal-overlay active admin-case-overlay';

    modal.innerHTML = `
      <div class="modal admin-case-form-panel">
        <div class="admin-case-header">
          <h2 id="editListingTitle">Edit Listing</h2>
          <button type="button" class="ef-cta modal-close" id="closeModal" aria-label="Close edit listing">&times;</button>
        </div>
        <form id="editListingForm" style="display: flex; flex-direction: column; gap: 16px;">
          <div>
            <label for="editTitle" style="display: block; margin-bottom: 4px; font-weight: 500;">Title</label>
            <input type="text" id="editTitle" value="${escapeHtml(listing.title)}" required style="width: 100%; padding: 8px; border: 1px solid #d6d2c8; border-radius: 6px;">
          </div>
          <div>
            <label for="editDescription" style="display: block; margin-bottom: 4px; font-weight: 500;">Description</label>
            <textarea id="editDescription" rows="4" required style="width: 100%; padding: 8px; border: 1px solid #d6d2c8; border-radius: 6px;">${escapeHtml(listing.description)}</textarea>
          </div>
          <div>
            <label for="editPrice" style="display: block; margin-bottom: 4px; font-weight: 500;">Price (£)</label>
            <input type="number" id="editPrice" value="${listing.price}" required min="0" step="0.01" style="width: 100%; padding: 8px; border: 1px solid #d6d2c8; border-radius: 6px;">
          </div>
          <div>
            <label for="editLocation" style="display: block; margin-bottom: 4px; font-weight: 500;">Location</label>
            <input type="text" id="editLocation" value="${escapeHtml(listing.location || '')}" style="width: 100%; padding: 8px; border: 1px solid #d6d2c8; border-radius: 6px;">
          </div>
          <div>
            <label for="editCategory" style="display: block; margin-bottom: 4px; font-weight: 500;">Category</label>
            <select id="editCategory" required style="width: 100%; padding: 8px; border: 1px solid #d6d2c8; border-radius: 6px;">
              ${Object.entries(tradeCategories)
                .map(
                  ([key, label]) =>
                    `<option value="${key}" ${listing.category === key ? 'selected' : ''}>${escapeHtml(label)}</option>`
                )
                .join('')}
              ${!isTradeCategory(listing.category) ? `<option value="${escapeHtml(listing.category)}" selected>Retain existing category (${escapeHtml(listing.category)})</option>` : ''}
            </select>
          </div>
          <div>
            <label for="editCondition" style="display: block; margin-bottom: 4px; font-weight: 500;">Condition</label>
            <select id="editCondition" required style="width: 100%; padding: 8px; border: 1px solid #d6d2c8; border-radius: 6px;">
              <option value="new" ${listing.condition === 'new' ? 'selected' : ''}>New</option>
              <option value="like-new" ${listing.condition === 'like-new' ? 'selected' : ''}>Like New</option>
              <option value="good" ${listing.condition === 'good' ? 'selected' : ''}>Good</option>
              <option value="fair" ${listing.condition === 'fair' ? 'selected' : ''}>Fair</option>
            </select>
          </div>
          <div>
            <label for="editStatus" style="display: block; margin-bottom: 4px; font-weight: 500;">Status</label>
            <select id="editStatus" required ${listing.status === 'active' && listing.approved === true ? '' : 'disabled'} style="width: 100%; padding: 8px; border: 1px solid #d6d2c8; border-radius: 6px;">
              <option value="${escapeHtml(listing.status)}" selected>${escapeHtml(statusText(listing))}</option>
              ${listing.status === 'active' && listing.approved === true ? '<option value="sold">Sold</option><option value="removed">Removed</option>' : ''}

            </select>
          </div>
          <div class="admin-case-actions" style="margin-top: 8px;">
            <button type="submit" class="cta">Save Changes</button>
            <button type="button" id="cancelEdit" class="cta secondary">Cancel</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(modal);

    // Close modal handlers
    const closeModal = () => modal.remove();
    window.EFModalA11y?.enhance(modal, {
      labelledBy: 'editListingTitle',
      containFocus: true,
      onEscape: closeModal,
      restoreFocus: () =>
        Array.from(document.querySelectorAll('[data-listing-action="edit"]')).find(
          button => button.dataset.listingId === id
        ) || document.getElementById('searchInput'),
    });
    modal.querySelector('#closeModal').addEventListener('click', closeModal);
    modal.querySelector('#cancelEdit').addEventListener('click', closeModal);
    modal.addEventListener('click', e => {
      if (e.target === modal) {
        closeModal();
      }
    });

    // Form submit
    modal.querySelector('#editListingForm').addEventListener('submit', async e => {
      e.preventDefault();
      if (!findActionableListing(id)) {
        showToast('Listing reference is no longer confirmed. Refresh before saving.', 'error');
        return;
      }
      if (!beginSingleMutation()) {
        return;
      }
      const submitButton = modal.querySelector('button[type="submit"]');
      submitButton.disabled = true;

      const updatedData = {
        title: modal.querySelector('#editTitle').value,
        description: modal.querySelector('#editDescription').value,
        price: parseFloat(modal.querySelector('#editPrice').value),
        location: modal.querySelector('#editLocation').value,
        category: modal.querySelector('#editCategory').value,
        condition: modal.querySelector('#editCondition').value,
        ...(modal.querySelector('#editStatus').value !== listing.status
          ? { status: modal.querySelector('#editStatus').value }
          : {}),
      };

      try {
        const res = await fetch(`/api/marketplace/listings/${id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': window.__CSRF_TOKEN__ || '',
          },
          credentials: 'include',
          body: JSON.stringify(updatedData),
        });

        if (!res.ok) {
          throw new Error('Failed to update listing');
        }

        showToast('Listing updated successfully');
        await loadListings();
        closeModal();
      } catch (error) {
        console.error('Error updating listing:', error);
        showToast('Failed to update listing', 'error');
      } finally {
        submitButton.disabled = false;
        endSingleMutation();
      }
    });
  };

  // Show toast notification
  function showToast(message, type = 'success') {
    AdminShared.showToast(message, type);
  }

  // Escape HTML
  function escapeHtml(text) {
    return AdminShared.escapeHtml(text);
  }

  // Toggle selection
  window.toggleSelection = function (id) {
    if (bulkBusy || !listingsReady || !getSelectableListings().some(listing => listing.id === id)) {
      return;
    }
    if (selectedListings.has(id)) {
      selectedListings.delete(id);
    } else {
      selectedListings.add(id);
    }
    updateBulkActionsBar();
  };

  // Update bulk actions bar
  function updateBulkActionsBar() {
    const bar = document.getElementById('bulkActionsBar');
    const count = document.getElementById('selectedCount');
    const selectAll = document.getElementById('selectAll');

    count.textContent = `${selectedListings.size} selected`;
    if (listingsReady && selectedListings.size > 0) {
      bar.style.display = 'flex';
    } else {
      bar.style.display = 'none';
    }

    // Only records with a unique existing ID are selectable.
    const filtered = getSelectableListings();
    selectAll.checked = filtered.length > 0 && filtered.every(l => selectedListings.has(l.id));
    selectAll.indeterminate = !selectAll.checked && filtered.some(l => selectedListings.has(l.id));
    selectAll.disabled = bulkBusy || !listingsReady || !filtered.length;
    bar.querySelectorAll('button').forEach(button => {
      button.disabled = bulkBusy || singleBusy || !listingsReady;
    });
    document
      .querySelectorAll(
        '[data-listing-select], [data-listing-action], #refreshListingsBtn, #heroRefreshBtn'
      )
      .forEach(control => {
        control.disabled =
          bulkBusy ||
          (singleBusy && !control.matches('[data-listing-select]')) ||
          (!listingsReady && control.matches('[data-listing-select], [data-listing-action]'));
      });
  }

  // Get filtered listings
  function getFilteredListings() {
    let filtered = allListings;
    const search = document.getElementById('searchInput').value.toLowerCase();
    const category = document.getElementById('categoryFilter').value;

    if (currentFilter !== 'all') {
      filtered = filtered.filter(l => l.status === currentFilter);
    }
    if (search) {
      filtered = filtered.filter(
        l =>
          l.title.toLowerCase().includes(search) ||
          l.description.toLowerCase().includes(search) ||
          l.userEmail.toLowerCase().includes(search) ||
          l.location.toLowerCase().includes(search)
      );
    }
    if (category) {
      filtered = filtered.filter(l => l.category === category);
    }

    return filtered;
  }

  // Select all handler
  document.getElementById('selectAll').addEventListener('change', e => {
    if (bulkBusy || !listingsReady) {
      return;
    }
    const filtered = getSelectableListings();
    if (e.target.checked) {
      filtered.forEach(l => selectedListings.add(l.id));
    } else {
      filtered.forEach(l => selectedListings.delete(l.id));
    }
    renderListings();
    updateBulkActionsBar();
  });

  const bulkActions = {
    approve: {
      title: 'Bulk Approve',
      confirmText: 'Approve',
      changed: 'Approved',
      eligible: listing => listing.status === 'pending' && isTradeCategory(listing.category),
      observed: listing => listing?.status === 'active' && listing.approved === true,
      url: id => `/api/admin/marketplace/listings/${id}/approve`,
      method: 'POST',
      body: listing => ({ approved: true, ...decisionVersion(listing) }),
    },
    sold: {
      title: 'Mark as Sold',
      confirmText: 'Mark Sold',
      changed: 'Marked sold',
      eligible: listing => listing.status === 'active' && listing.approved === true,
      observed: listing => listing?.status === 'sold',
      url: id => `/api/marketplace/listings/${id}`,
      method: 'PUT',
      body: { status: 'sold' },
    },
    delete: {
      title: 'Bulk Delete',
      confirmText: 'Delete',
      changed: 'Deleted',
      eligible: () => true,
      observed: listing => !listing,
      url: id => `/api/admin/marketplace/listings/${id}`,
      method: 'DELETE',
    },
  };

  function showBulkReceipt(action, outcomes) {
    const changed = outcomes.filter(row => row.state === 'changed').length;
    const skipped = outcomes.filter(row => row.state === 'skipped').length;
    const failed = outcomes.filter(row => row.state === 'failed').length;
    const message = `${action.changed}: ${changed} · Skipped: ${skipped} · Failed/unconfirmed: ${failed}`;
    const receipt = document.getElementById('bulkReceipt');
    receipt.hidden = false;
    receipt.replaceChildren();
    const summary = document.createElement('p');
    summary.textContent = message;
    receipt.append(summary);
    for (const row of outcomes.filter(item => item.state !== 'changed')) {
      const detail = document.createElement('p');
      detail.className = 'small';
      detail.textContent = `${row.listing.title}: ${row.reason}`;
      receipt.append(detail);
    }
    showToast(message, failed ? 'error' : skipped ? 'info' : 'success');
  }

  async function submitBulkListing(action, listing) {
    try {
      const body = typeof action.body === 'function' ? action.body(listing) : action.body;
      const response = await fetch(action.url(encodeURIComponent(listing.id)), {
        method: action.method,
        headers: {
          'X-CSRF-Token': window.__CSRF_TOKEN__ || '',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        credentials: 'include',
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = response.ok ? await response.json() : null;
      return {
        listing,
        accepted: data?.ok === true && data.unchanged !== true,
        reason: response.ok
          ? 'Change not confirmed by the server.'
          : `Request refused (HTTP ${response.status}).`,
      };
    } catch {
      return {
        listing,
        accepted: false,
        reason: 'Response unavailable; change not confirmed.',
      };
    }
  }

  function classifyBulkReceipts(action, receipts, outcomes, refreshed) {
    const byId = new Map(allListings.map(listing => [listing.id, listing]));
    const retry = new Set();
    for (const receipt of receipts) {
      const current = byId.get(receipt.listing.id);
      const observed = refreshed && (!current || current.actionable) && action.observed(current);
      if (observed && receipt.accepted) {
        outcomes.push({ ...receipt, state: 'changed' });
      } else if (observed) {
        outcomes.push({
          ...receipt,
          state: 'skipped',
          reason: 'Desired state already present; this request did not confirm the change.',
        });
      } else {
        outcomes.push({
          ...receipt,
          state: 'failed',
          reason: !refreshed
            ? 'Refresh failed; result unconfirmed.'
            : receipt.accepted
              ? 'Requested state was not confirmed on refresh.'
              : receipt.reason,
        });
        if (refreshed && current?.actionable && action.eligible(current)) {
          retry.add(current.id);
        }
      }
    }
    return retry;
  }

  async function runBulk(action) {
    if (bulkBusy || singleBusy || !listingsReady) {
      return;
    }
    const snapshot = getSelectableListings().filter(listing => selectedListings.has(listing.id));
    if (!snapshot.length) {
      return;
    }
    const eligible = snapshot.filter(action.eligible);
    const outcomes = snapshot
      .filter(listing => !action.eligible(listing))
      .map(listing => ({
        listing,
        state: 'skipped',
        reason: 'Not eligible for this action.',
      }));
    if (!eligible.length) {
      showBulkReceipt(action, outcomes);
      return;
    }
    const sequence = loadSequence;
    bulkBusy = true;
    try {
      if (
        !(await AdminShared.showConfirmModal({
          title: action.title,
          message: `${action.confirmText} ${eligible.length} listing(s)?${outcomes.length ? ` ${outcomes.length} ineligible listing(s) will be skipped.` : ''}${action.method === 'DELETE' ? ' This cannot be undone.' : ''}`,
          confirmText: action.confirmText,
        }))
      ) {
        return;
      }
      const selectedNow = getSelectableListings().filter(listing =>
        selectedListings.has(listing.id)
      );
      if (
        !listingsReady ||
        sequence !== loadSequence ||
        selectedNow.length !== snapshot.length ||
        snapshot.some(listing => !selectedNow.some(current => current.id === listing.id))
      ) {
        showToast('Selection changed. Review the current listings before trying again.', 'error');
        return;
      }
      updateBulkActionsBar();
      // Confirm each mutation individually. A response that was received but refused
      // (or not JSON) is not success. Verify the actual resulting state via one refresh.
      const receipts = [];
      for (const listing of eligible) {
        receipts.push(await submitBulkListing(action, listing));
      }
      const refreshed = await loadListings({ preserveSelection: true });
      const retry = classifyBulkReceipts(action, receipts, outcomes, refreshed);
      // Keep only failed, still eligible, still visible records selected for a retry.
      // Successful, skipped, missing, and hidden listings are never retried implicitly.
      selectedListings.clear();
      for (const listing of getSelectableListings()) {
        if (retry.has(listing.id)) {
          selectedListings.add(listing.id);
        }
      }
      showBulkReceipt(action, outcomes);
    } finally {
      bulkBusy = false;
      if (listingsReady) {
        renderListings();
      } else {
        updateBulkActionsBar();
      }
    }
  }

  window.bulkApprove = () => runBulk(bulkActions.approve);
  window.bulkMarkSold = () => runBulk(bulkActions.sold);
  window.bulkDelete = () => runBulk(bulkActions.delete);

  function csvListingText(value, alwaysQuote = false) {
    return alwaysQuote || /[,"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  }

  // Export listings
  document.getElementById('exportListingsBtn').addEventListener('click', () => {
    const filtered = getFilteredListings();
    if (filtered.length === 0) {
      showToast('No listings to export', 'error');
      return;
    }

    const csv = [
      [
        'Title',
        'Description',
        'Price',
        'Category',
        'Condition',
        'Status',
        'Location',
        'Posted By',
        'Created At',
      ].join(','),
      ...filtered.map(l =>
        [
          csvListingText(l.title, true),
          csvListingText(l.description.slice(0, 100), true),
          l.price,
          csvListingText(l.category),
          csvListingText(l.condition),
          csvListingText(l.status),
          csvListingText(l.location, true),
          csvListingText(l.userEmail),
          l.createdAt ?? 'Unknown date',
        ].join(',')
      ),
    ].join('\n');

    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const downloadLink = document.createElement('a');
    downloadLink.href = url;
    downloadLink.download = `marketplace-listings-${new Date().toISOString().split('T')[0]}.csv`;
    downloadLink.click();
    URL.revokeObjectURL(url);

    showToast(`Exported ${filtered.length} listing(s)`);
  });

  // Filter buttons
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentFilter = btn.dataset.filter;
      renderListings();
    });
  });

  // Search and category filters
  document.getElementById('searchInput').addEventListener('input', renderListings);
  document.getElementById('categoryFilter').addEventListener('change', renderListings);
  const refreshListings = () => {
    if (!bulkBusy && !singleBusy) {
      loadListings();
    }
  };
  document.getElementById('refreshListingsBtn').addEventListener('click', refreshListings);
  document.getElementById('heroRefreshBtn').addEventListener('click', refreshListings);
  document.getElementById('heroReviewPendingBtn').addEventListener('click', () => {
    document.querySelector('[data-filter="pending"]')?.click();
    const listingsSection = document.getElementById('listings-container');
    listingsSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // Inline onclick="" / onchange="" attributes are blocked by the site's Content-Security-Policy
  // (script-src-attr 'none'), so the listing cards are handled by delegated listeners.
  const listingsContainer = document.getElementById('listings-container');
  const listingActions = {
    edit: id => window.editListing(id),
    approve: id => window.approveListing(id, true),
    reject: id => window.approveListing(id, false),
    restore: id => window.restoreListing(id),
    sold: id => window.markAsSold(id),
    delete: id => window.deleteListing(id),
  };
  listingsContainer.addEventListener('click', event => {
    const button = event.target.closest('[data-listing-action]');
    const action = button && listingActions[button.dataset.listingAction];
    if (action && !bulkBusy && !singleBusy && listingsReady) {
      action(button.dataset.listingId);
    }
  });
  listingsContainer.addEventListener('change', event => {
    const checkbox = event.target.closest('[data-listing-select]');
    if (checkbox) {
      window.toggleSelection(checkbox.dataset.listingSelect);
    }
  });

  // Initial load
  await loadListings();
})();
