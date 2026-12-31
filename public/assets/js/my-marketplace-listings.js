/**
 * My Marketplace Listings - Gold Standard Implementation
 * Handles listing management, auth state, and "+ List an Item" UX
 */

'use strict';
(function () {
  const tradeCategories = new Set([
    'tools',
    'materials',
    'plumbing',
    'electrical',
    'garden',
    'fixtures',
    'workwear',
  ]);
  let allListings = [];
  let savedListings = [];
  let savedFailed = false;
  let listingsFailed = false;

  async function csrfToken() {
    if (window.__CSRF_TOKEN__) {
      return window.__CSRF_TOKEN__;
    }
    const response = await fetch('/api/v1/csrf-token', { credentials: 'include' });
    const data = response.ok && (await response.json());
    const token = data.csrfToken || data.token;
    if (!token) {
      throw new Error('Could not verify your session. Refresh the page and try again.');
    }
    return token;
  }

  function handleAction(event) {
    const button = event.target.closest('button[data-listing-action]');
    if (!button) {
      return;
    }
    const { listingAction, listingId } = button.dataset;
    const actions = { markAsSold, deactivateListing, editListing, deleteListing, unsaveListing };
    if (listingAction === 'retry') {
      window.location.reload();
    } else if (listingId && Object.hasOwn(actions, listingAction)) {
      actions[listingAction](listingId);
    }
  }
  let currentStatus = 'all';
  let currentUser = null;

  // Wait for DOM to be ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  async function init() {
    document.addEventListener('click', handleAction);
    await checkAuth();
    initAddListingButton();
    initTabSwitching();

    if (currentUser) {
      await Promise.all([loadListings(), loadSavedListings()]);
    }
  }

  /**
   * Check authentication status
   * Handles both wrapped ({user: ...}) and unwrapped response formats
   * Treats 401 as expected logged-out state, not an error
   */
  async function checkAuth() {
    try {
      const res = await fetch('/api/v1/auth/me', {
        credentials: 'include',
        headers: {
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache',
        },
      });

      if (res.status === 401) {
        // Expected logged-out state
        currentUser = null;
        showAuthMessage('logged-out');
        return false;
      }

      if (!res.ok) {
        // Network or server error
        currentUser = null;
        showAuthMessage('error');
        return false;
      }

      const data = await res.json();

      // Handle both wrapped ({user: ...}) and unwrapped response formats
      // Check if user property exists and is not null before using it
      if (data.user !== undefined) {
        currentUser = data.user;
      } else if (data.id) {
        // User data is unwrapped (direct user object)
        currentUser = data;
      } else {
        // No valid user data
        currentUser = null;
      }

      if (!currentUser) {
        showAuthMessage('logged-out');
        return false;
      }

      // User is authenticated - clear any auth messages
      clearAuthMessage();
      return true;
    } catch (error) {
      // Network error or other issue - treat as not logged in
      console.error('Auth check failed:', error);
      currentUser = null;
      showAuthMessage('error');
      return false;
    }
  }

  /**
   * Show appropriate auth message based on state
   */
  function showAuthMessage(state) {
    const container = document.getElementById('auth-message-container');
    if (!container) {
      return;
    }

    let message = '';
    let className = 'auth-message';

    if (state === 'logged-out') {
      className += ' info';
      message = `
        <p><strong>Log in to manage your marketplace listings</strong></p>
        <p class="small" style="margin-top: 8px;">
          You need to be logged in to view and manage your marketplace listings.
        </p>
        <a href="/auth?redirect=/my-marketplace-listings" class="cta" style="margin-top: 12px; display: inline-block;">
          Log in or Sign up
        </a>
      `;
    } else if (state === 'error') {
      className += ' error';
      message = `
        <p><strong>Unable to verify your login status</strong></p>
        <p class="small" style="margin-top: 8px;">
          There was a problem connecting to the server. Please check your internet connection and try again.
        </p>
        <button data-listing-action="retry" class="cta secondary" style="margin-top: 12px;">
          Reload Page
        </button>
      `;
    } else if (state === 'not-supplier') {
      message = `
        <p><strong>Supplier account required</strong></p>
        <p class="small" style="margin-top: 8px;">
          You need a supplier account to manage marketplace listings. 
          <a href="/for-suppliers">Learn more about becoming a supplier</a> or 
          <a href="/contact">contact support</a> for help.
        </p>
      `;
    }

    container.innerHTML = `<div class="${className}">${message}</div>`;

    // Hide listings container when not authenticated
    if (state === 'logged-out' || state === 'error') {
      const listingsContainer = document.getElementById('my-listings-container');
      if (listingsContainer) {
        listingsContainer.innerHTML = '';
      }
    }
  }

  /**
   * Clear auth message
   */
  function clearAuthMessage() {
    const container = document.getElementById('auth-message-container');
    if (container) {
      container.innerHTML = '';
    }
  }

  /**
   * Initialize the "+ List an Item" button with gold-standard UX
   * Button always has a handler, regardless of auth or listing load state
   */
  function initAddListingButton() {
    const btn = document.getElementById('add-listing-btn');
    if (!btn) {
      return;
    }

    btn.addEventListener('click', async () => {
      // Re-check auth state in case it changed
      if (!currentUser) {
        await checkAuth();
      }

      if (!currentUser) {
        // Logged out - show toast and redirect to auth
        showToast('Please log in to list items');
        setTimeout(() => {
          window.location.href = '/auth?redirect=/my-marketplace-listings';
        }, 1500);
        return;
      }

      // Check if user has supplier role (optional check - can be removed if any user can list)
      // For now, allow any authenticated user to list items

      // Navigate to dedicated listing creation page
      window.location.href = '/supplier/marketplace-new-listing';
    });
  }

  /**
   * Load user's marketplace listings
   * Handles 401 gracefully with clear messaging
   */
  async function loadListings() {
    const container = document.getElementById('my-listings-container');
    if (!container) {
      return;
    }

    try {
      const res = await fetch('/api/v1/marketplace/my-listings', {
        credentials: 'include',
        headers: {
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache',
        },
      });

      if (res.status === 401) {
        // User is not authenticated or session expired
        currentUser = null;
        showAuthMessage('logged-out');
        return;
      }

      if (res.status === 403) {
        // User is authenticated but not authorized (e.g., not a supplier)
        showAuthMessage('not-supplier');
        container.innerHTML = '';
        return;
      }

      if (!res.ok) {
        throw new Error(`Failed to fetch listings: ${res.status} ${res.statusText}`);
      }

      const data = await res.json();
      listingsFailed = false;
      allListings = data.listings || [];
      renderListings();
    } catch (error) {
      console.error('Error loading listings:', error);
      listingsFailed = true;
      renderListings();
    }
  }

  /**
   * Load user's saved marketplace items
   */
  async function loadSavedListings() {
    try {
      const res = await fetch('/api/v1/marketplace/saved', {
        credentials: 'include',
        headers: {
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache',
        },
      });

      if (res.status === 401) {
        currentUser = null;
        showAuthMessage('logged-out');
        return;
      }

      if (!res.ok) {
        throw new Error(`Failed to fetch saved items: ${res.status}`);
      }

      const data = await res.json();
      savedFailed = false;
      savedListings = data.savedItems || [];

      if (currentStatus === 'saved') {
        renderListings();
      }
    } catch (error) {
      console.error('Error loading saved marketplace listings:', error);
      savedFailed = true;
      renderListings();
    }
  }

  /**
   * Render listings based on current filter
   */
  function renderListings() {
    const container = document.getElementById('my-listings-container');
    if (!container) {
      return;
    }

    const isSavedTab = currentStatus === 'saved';
    if (isSavedTab ? savedFailed : listingsFailed) {
      container.innerHTML = `
        <div class="card" role="alert">
          <p>Unable to load ${isSavedTab ? 'saved items' : 'your listings'} right now.</p>
          <button type="button" data-listing-action="retry" class="cta secondary">Try again</button>
        </div>
      `;
      return;
    }
    let filtered = allListings;

    if (!isSavedTab && currentStatus !== 'all') {
      filtered = filtered.filter(l => l.status === currentStatus);
    }

    if (isSavedTab && savedListings.length === 0) {
      container.innerHTML = `
        <div class="card" style="text-align: center; padding: 3rem;">
          <h3>No saved items yet</h3>
          <p class="small">Tap the heart icon on marketplace listings to save items here.</p>
          <a href="/marketplace" class="cta" style="margin-top: 1rem; display: inline-flex;">Browse Marketplace</a>
        </div>
      `;
      return;
    }

    if (!isSavedTab && filtered.length === 0) {
      const message =
        currentStatus === 'all'
          ? 'Create your first listing to get started!'
          : `No ${currentStatus} listings found.`;

      container.innerHTML = `
        <div class="card" style="text-align: center; padding: 3rem;">
          <h3>No listings found</h3>
          <p class="small">${message}</p>
          ${
            currentStatus === 'all'
              ? `
            <a class="cta" href="/supplier/marketplace-new-listing" style="margin-top: 1rem;">
              + List an Item
            </a>
          `
              : ''
          }
        </div>
      `;
      return;
    }

    if (isSavedTab) {
      container.innerHTML = savedListings.map(item => createSavedListingCard(item)).join('');
      return;
    }

    container.innerHTML = filtered.map(listing => createListingCard(listing)).join('');
  }

  /**
   * Create listing card HTML with tags
   */
  function createListingCard(listing) {
    const defaultImage = '/assets/images/marketplace-placeholder.svg';
    const image = listing.images?.[0] || defaultImage;
    const timeAgo = getTimeAgo(listing.createdAt);
    const hiddenCategory = !tradeCategories.has(listing.category);

    // Generate tags
    const tags = [];
    if (listing.category) {
      tags.push(`<span class="marketplace-tag">${formatCategory(listing.category)}</span>`);
    }
    if (listing.location) {
      tags.push(`<span class="marketplace-tag">📍 ${escapeHtml(listing.location)}</span>`);
    }
    if (listing.condition) {
      tags.push(`<span class="marketplace-tag">${formatCondition(listing.condition)}</span>`);
    }

    return `
      <div class="listing-card">
        <img src="${escapeHtml(image)}" alt="${escapeHtml(listing.title)}" class="listing-card-image" data-fallback-src="${escapeHtml(defaultImage)}">
        <div class="listing-card-info">
          <span class="status-badge status-${listing.status === 'active' && listing.approved !== true ? 'pending' : escapeHtml(listing.status)}">${listing.status === 'active' && listing.approved !== true ? 'Awaiting approval' : formatStatus(listing.status)}</span>
          <h3>${escapeHtml(listing.title)}</h3>
          ${hiddenCategory ? '<p class="small">Archived category · hidden publicly</p>' : ''}
          <p class="small">${escapeHtml(listing.description.slice(0, 150))}${listing.description.length > 150 ? '...' : ''}</p>
          <div class="listing-card-meta">
            <span><strong>£${listing.price.toFixed(2)}</strong></span>
            <span>Listed ${timeAgo}</span>
            ${!listing.approved ? '<span style="color: #dc2626;">⚠️ Awaiting approval</span>' : ''}
          </div>
          ${tags.length > 0 ? `<div class="marketplace-item-tags">${tags.join('')}</div>` : ''}
        </div>
        <div class="listing-card-actions">
          ${
            listing.status === 'active' && listing.approved === true
              ? `
            <button class="cta secondary" data-listing-action="markAsSold" data-listing-id="${escapeHtml(listing.id)}">Mark as Sold</button>
          `
              : ''
          }
          ${hiddenCategory && ['active', 'pending'].includes(listing.status) ? `<button class="cta secondary" data-listing-action="deactivateListing" data-listing-id="${escapeHtml(listing.id)}">Deactivate</button>` : ''}
          <button class="cta ghost" data-listing-action="editListing" data-listing-id="${escapeHtml(listing.id)}">Edit</button>
          <button class="cta ghost" data-listing-action="deleteListing" data-listing-id="${escapeHtml(listing.id)}" style="color: #dc2626;">Delete</button>
        </div>
      </div>
    `;
  }

  function createSavedListingCard(savedItem) {
    const listing = savedItem.listing || {};
    const defaultImage = '/assets/images/marketplace-placeholder.svg';
    const image = listing.images?.[0] || defaultImage;
    const available = Boolean(listing.id && listing.approved && listing.status === 'active');
    const availability = available
      ? 'Saved Item'
      : listing.status === 'sold'
        ? 'Sold'
        : 'Unavailable';
    const statusClass = available ? 'active' : listing.status === 'sold' ? 'sold' : 'removed';
    const savedAt = savedItem.savedAt
      ? new Date(savedItem.savedAt).toLocaleDateString('en-GB')
      : 'Recently';

    return `
      <div class="listing-card">
        <img src="${escapeHtml(image)}" alt="${escapeHtml(listing.title || 'Saved listing')}" class="listing-card-image" data-fallback-src="${escapeHtml(defaultImage)}">
        <div class="listing-card-info">
          <span class="status-badge status-${statusClass}">${availability}</span>
          <h3>${escapeHtml(listing.title || 'Listing unavailable')}</h3>
          <p class="small">${escapeHtml((listing.description || 'This listing is no longer available publicly.').slice(0, 150))}</p>
          <div class="listing-card-meta">
            ${available ? `<span><strong>${Number.isFinite(Number(listing.price)) ? `£${Number(listing.price).toFixed(2)}` : 'Price on request'}</strong></span>` : ''}
            <span>Saved on ${savedAt}</span>
            ${listing.location ? `<span>📍 ${escapeHtml(listing.location)}</span>` : ''}
          </div>
        </div>
        <div class="listing-card-actions">
          ${
            available
              ? `<a class="cta secondary" href="/marketplace?listing=${encodeURIComponent(listing.id)}">View in Marketplace</a>`
              : ''
          }
          <button class="cta ghost" data-listing-action="unsaveListing" data-listing-id="${escapeHtml(savedItem.id)}">Remove Saved</button>
        </div>
      </div>
    `;
  }

  /**
   * Mark listing as sold
   */
  function markAsSold(id) {
    return setListingStatus(
      id,
      'sold',
      'Mark this listing as sold?',
      'Mark as sold',
      'Listing marked as sold'
    );
  }

  function deactivateListing(id) {
    return setListingStatus(
      id,
      'removed',
      'Deactivate this listing but keep its record?',
      'Deactivate',
      'Listing deactivated'
    );
  }

  function confirmListingAction(message, actionLabel) {
    const dialog = document.getElementById('my-listing-confirm-dialog');
    if (typeof dialog?.showModal !== 'function' || dialog.open) {
      return Promise.resolve(false);
    }
    document.getElementById('my-listing-confirm-title').textContent = actionLabel;
    document.getElementById('my-listing-confirm-message').textContent = message;
    document.getElementById('my-listing-confirm-ok').textContent = actionLabel;
    dialog.returnValue = '';
    const opener = document.activeElement;
    return new Promise(resolve => {
      const onClose = () => {
        opener?.focus?.();
        resolve(dialog.returnValue === 'confirmed');
      };
      dialog.addEventListener('close', onClose, { once: true });
      try {
        dialog.showModal();
      } catch {
        dialog.removeEventListener('close', onClose);
        resolve(false);
      }
    });
  }

  async function setListingStatus(id, status, message, actionLabel, successMessage) {
    if (!(await confirmListingAction(message, actionLabel))) {
      return;
    }

    try {
      const res = await fetch(`/api/v1/marketplace/listings/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': await csrfToken(),
        },
        credentials: 'include',
        body: JSON.stringify({ status }),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to update listing');
      }

      showToast(successMessage);
      await loadListings();
    } catch (error) {
      console.error('Error updating listing:', error);
      showToast(error.message || 'Failed to update listing', 'error');
    }
  }

  /**
   * Delete listing
   */
  async function deleteListing(id) {
    if (
      !(await confirmListingAction(
        'Are you sure you want to delete this listing? This cannot be undone.',
        'Delete listing'
      ))
    ) {
      return;
    }

    try {
      const res = await fetch(`/api/v1/marketplace/listings/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: {
          'X-CSRF-Token': await csrfToken(),
        },
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to delete listing');
      }

      showToast('Listing deleted');
      await loadListings();
    } catch (error) {
      console.error('Error deleting listing:', error);
      showToast(error.message || 'Failed to delete listing', 'error');
    }
  }

  /**
   * Edit listing - navigate to edit page or show modal
   */
  function editListing(id) {
    // For now, navigate to the new listing page with edit mode
    window.location.href = `/supplier/marketplace-new-listing?edit=${encodeURIComponent(id)}`;
  }

  /**
   * Initialize tab switching
   */
  function initTabSwitching() {
    document.querySelectorAll('.my-listings-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.my-listings-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        currentStatus = tab.dataset.status;
        renderListings();
      });
    });
  }

  async function unsaveListing(listingId) {
    if (!listingId) {
      return;
    }

    try {
      const res = await fetch(`/api/v1/marketplace/saved/${encodeURIComponent(listingId)}`, {
        method: 'DELETE',
        headers: {
          'X-CSRF-Token': await csrfToken(),
        },
        credentials: 'include',
      });

      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload.error || 'Failed to remove saved item');
      }

      savedListings = savedListings.filter(item => item.id !== listingId);
      showToast('Removed from saved items');
      renderListings();
    } catch (error) {
      console.error('Error unsaving listing:', error);
      showToast(error.message || 'Unable to remove saved item', 'error');
    }
  }

  // Helper functions
  function getTimeAgo(dateString) {
    const seconds = Math.floor((new Date() - new Date(dateString)) / 1000);
    const intervals = {
      year: 31536000,
      month: 2592000,
      week: 604800,
      day: 86400,
      hour: 3600,
      minute: 60,
    };

    for (const [name, secondsInInterval] of Object.entries(intervals)) {
      const interval = Math.floor(seconds / secondsInInterval);
      if (interval >= 1) {
        return `${interval} ${name}${interval > 1 ? 's' : ''} ago`;
      }
    }
    return 'Just now';
  }

  function formatCondition(condition) {
    const map = {
      new: 'New',
      'like-new': 'Like New',
      good: 'Good',
      fair: 'Fair',
    };
    return map[condition] || condition;
  }

  function formatCategory(category) {
    const map = {
      tools: 'Tools & equipment',
      materials: 'Building materials',
      plumbing: 'Plumbing & heating',
      electrical: 'Electrical supplies',
      garden: 'Garden & landscaping',
      fixtures: 'Fixtures & fittings',
      workwear: 'Workwear & accessories',
      attire: 'Attire',
      decor: 'Décor',
      'av-equipment': 'AV Equipment',
      photography: 'Photography',
      'party-supplies': 'Party Supplies',
      florals: 'Florals',
    };
    return Object.hasOwn(map, category) ? escapeHtml(map[category]) : escapeHtml(category);
  }

  function formatStatus(status) {
    const map = {
      pending: 'Pending',
      active: 'Active',
      sold: 'Sold',
      removed: 'Removed',
    };
    return map[status] || status;
  }

  function escapeHtml(text) {
    if (!text) {
      return '';
    }
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function showToast(message, type = 'success') {
    const toast = document.createElement('div');
    toast.textContent = message;
    toast.className = `my-listings-toast my-listings-toast--${type || 'success'}`;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3000);
  }

  // Expose functions that need to be called from HTML onclick handlers
  window.MyListings = {
    markAsSold,
    deactivateListing,
    deleteListing,
    editListing,
    unsaveListing,
  };
})();
