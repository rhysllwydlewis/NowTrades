/**
 * Shared utilities for EventFlow Admin Panel
 * Used across all admin pages for consistency
 */

const AdminShared = (function () {
  'use strict';

  // Debug flag - set to true to enable console logging
  // In production, set to false to reduce console spam
  const DEBUG = localStorage.getItem('ADMIN_DEBUG') === 'true';

  // Debug logging wrapper
  function debugLog(...args) {
    if (DEBUG) {
      console.log('[Admin]', ...args);
    }
  }

  function debugWarn(...args) {
    if (DEBUG) {
      console.warn('[Admin]', ...args);
    }
  }

  // Error logging (always show real errors)
  function debugError(...args) {
    console.error('[Admin]', ...args);
  }

  /**
   * Ensure modal styles are added to the document (only once)
   */
  function ensureModalStyles() {
    // Check if styles already exist
    if (document.getElementById('admin-modal-styles')) {
      return;
    }

    const style = document.createElement('style');
    style.id = 'admin-modal-styles';
    style.textContent = `
      @keyframes fadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes fadeOut {
        from { opacity: 1; }
        to { opacity: 0; }
      }
      @keyframes slideUp {
        from { transform: translateY(20px); opacity: 0; }
        to { transform: translateY(0); opacity: 1; }
      }
      .admin-modal-cancel:hover {
        background: #f0eee9 !important;
      }
      .admin-modal-confirm:hover {
        opacity: 0.9;
      }
      .admin-modal-confirm:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
    `;
    document.head.appendChild(style);
  }

  // HTML escaping to prevent XSS
  function escapeHtml(unsafe) {
    if (!unsafe) {
      return '';
    }
    const div = document.createElement('div');
    div.textContent = String(unsafe);
    return div.innerHTML;
  }

  /**
   * Validation helpers
   */

  // Email validation regex (basic but comprehensive)
  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // Validate email format
  function validateEmail(email) {
    if (!email || typeof email !== 'string') {
      return 'Email is required';
    }
    if (!EMAIL_REGEX.test(email.trim())) {
      return 'Please enter a valid email address';
    }
    return true;
  }

  // Validate password strength
  function validatePassword(password) {
    if (!password || typeof password !== 'string') {
      return 'Password is required';
    }
    if (password.length < 8) {
      return 'Password must be at least 8 characters long';
    }
    if (!/[A-Z]/.test(password)) {
      return 'Password must contain at least one uppercase letter';
    }
    if (!/[a-z]/.test(password)) {
      return 'Password must contain at least one lowercase letter';
    }
    if (!/[0-9]/.test(password)) {
      return 'Password must contain at least one number';
    }
    return true;
  }

  // Validate role (customer, supplier, admin)
  const VALID_ROLES = ['customer', 'supplier', 'admin'];

  /**
   * Validate user role
   * @param {string} role - The role to validate
   * @param {Array<string>} allowedRoles - Optional array of allowed roles (defaults to VALID_ROLES)
   * @returns {boolean|string} - true if valid, error message if invalid
   */
  function validateRole(role, allowedRoles = VALID_ROLES) {
    if (!role || typeof role !== 'string') {
      return 'Role is required';
    }
    const normalizedRole = role.toLowerCase().trim();
    if (!allowedRoles.includes(normalizedRole)) {
      return `Role must be one of: ${allowedRoles.join(', ')}`;
    }
    return true;
  }

  // Format dates consistently
  function formatDate(dateStr) {
    if (!dateStr) {
      return 'Never';
    }
    try {
      const date = new Date(dateStr);
      return date.toLocaleDateString('en-GB', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/London',
      });
    } catch (e) {
      return dateStr;
    }
  }

  // Format timestamps for relative time
  function formatTimestamp(timestamp) {
    if (!timestamp) {
      return 'Unknown';
    }
    const date = new Date(timestamp);
    const now = new Date();
    const diff = now - date;
    const seconds = Math.floor(diff / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 7) {
      return date.toLocaleDateString('en-GB', { timeZone: 'Europe/London' });
    } else if (days > 0) {
      return `${days} day${days !== 1 ? 's' : ''} ago`;
    } else if (hours > 0) {
      return `${hours} hour${hours !== 1 ? 's' : ''} ago`;
    } else if (minutes > 0) {
      return `${minutes} minute${minutes !== 1 ? 's' : ''} ago`;
    } else {
      return 'Just now';
    }
  }

  // A rejected fetch() (as opposed to a resolved response with a non-2xx
  // status) means the request never reached the server — commonly an ad
  // blocker or privacy extension blocking the URL, or a genuine connectivity
  // problem, surfaced by the browser as a bare TypeError with a generic
  // message like "Failed to fetch". Every caller of api()/adminFetch() across
  // the admin pages renders err.message directly, so that raw browser string
  // was ending up in front of admins verbatim. Centralized here since both
  // wrappers hit the same fetch() call.
  const NETWORK_ERROR_MESSAGE =
    'Could not reach the server. Check your connection, or if you use an ad blocker or privacy extension, try allowing this site and refresh.';

  // API wrapper with CSRF token support
  async function api(url, method = 'GET', body = null) {
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    };

    // Add CSRF token for state-changing requests
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method.toUpperCase())) {
      if (window.__CSRF_TOKEN__) {
        opts.headers['X-CSRF-Token'] = window.__CSRF_TOKEN__;
      }
    }

    if (body) {
      opts.body = JSON.stringify(body);
    }

    let response = null;
    try {
      response = await fetch(url, opts);
    } catch {
      throw new Error(NETWORK_ERROR_MESSAGE);
    }
    const contentType = response.headers.get('content-type');
    const isJson = contentType && contentType.includes('application/json');

    if (isJson) {
      const data = await response.json();
      if (!response.ok) {
        // Provide more specific error messages for common HTTP codes
        let errorMessage = data.error || `Request failed with status ${response.status}`;

        if (response.status === 404) {
          errorMessage = data.error || `Resource not found: ${url}`;
        } else if (response.status === 401) {
          errorMessage = 'Authentication required. Please log in again.';
          // Optionally redirect to login after a delay (with origin validation)
          setTimeout(() => {
            const currentPath = window.location.pathname;
            if (currentPath !== '/auth' && currentPath !== '/auth.html') {
              // Use relative path instead of full URL for security
              const returnPath =
                window.location.pathname + window.location.search + window.location.hash;
              const loginUrl = `/auth?redirect=${encodeURIComponent(returnPath)}`;
              // Ensure the redirect is to the same origin
              if (loginUrl.startsWith('/')) {
                window.location.href = loginUrl;
              }
            }
          }, 2000);
        } else if (response.status === 403) {
          // A specific reason from the server (owner account protected, account suspended) is
          // more useful than the generic text, which is kept for a bare "forbidden".
          errorMessage = data.code
            ? data.message || data.error
            : 'Access denied. You do not have permission to perform this action.';
        } else if (response.status === 500) {
          errorMessage = data.error || 'Server error. Please try again later.';
        } else if (response.status === 503) {
          errorMessage = data.error || 'Service temporarily unavailable. Please try again later.';
        }

        throw new Error(errorMessage);
      }
      return data;
    } else {
      const text = await response.text();
      if (!response.ok) {
        const errorMessage = text || `Request failed with status ${response.status}`;
        throw new Error(errorMessage);
      }
      try {
        return JSON.parse(text);
      } catch (e) {
        return { message: text };
      }
    }
  }

  /**
   * adminFetch - Enhanced fetch wrapper specifically for admin API calls
   * Handles auth failures, errors, and console logging consistently
   * @param {string} url - API endpoint URL
   * @param {Object} options - fetch options (method, body, etc.)
   * @returns {Promise<any>} Response data
   */
  async function adminFetch(url, options = {}) {
    const method = options.method || 'GET';
    const isWriteOperation = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(method.toUpperCase());

    debugLog(`${method} ${url}`, options.body ? { body: options.body } : '');

    try {
      const opts = {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...options.headers,
        },
        credentials: 'include',
      };

      // Add CSRF token for write operations
      if (isWriteOperation) {
        if (window.__CSRF_TOKEN__) {
          opts.headers['X-CSRF-Token'] = window.__CSRF_TOKEN__;
        } else {
          debugWarn(`CSRF token missing for ${method} ${url} - request may be rejected by server`);
        }
      }

      if (options.body) {
        opts.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
      }

      let response = null;
      try {
        response = await fetch(url, opts);
      } catch {
        throw new Error(NETWORK_ERROR_MESSAGE);
      }
      const contentType = response.headers.get('content-type');
      const isJson = contentType && contentType.includes('application/json');

      // Handle auth failures
      if (response.status === 401) {
        debugWarn('401 Unauthorized - redirecting to login');
        const currentPath = window.location.pathname;
        const redirectUrl = `/auth?redirect=${encodeURIComponent(currentPath)}`;
        window.location.href = redirectUrl;
        throw new Error('Authentication required');
      }

      if (response.status === 403) {
        debugWarn('403 Forbidden - insufficient permissions');
        showToast('You do not have permission to perform this action', 'error');
        throw new Error('Forbidden: Insufficient permissions');
      }

      // Parse response
      let data;
      if (isJson) {
        data = await response.json();
      } else {
        const text = await response.text();
        try {
          data = JSON.parse(text);
        } catch {
          data = { message: text };
        }
      }

      // Handle non-OK responses
      if (!response.ok) {
        const errorMessage =
          data.error || data.message || `Request failed with status ${response.status}`;

        // Log error based on status
        if (response.status >= 500) {
          debugError(`Server error (${response.status}):`, errorMessage);
        } else if (response.status === 404) {
          // 404s are often expected (e.g., checking if resource exists)
          debugLog(`Resource not found (404): ${url}`);
        } else {
          debugWarn(`Request failed (${response.status}):`, errorMessage);
        }

        throw new Error(errorMessage);
      }

      debugLog(`${method} ${url} - Success`, data);
      return data;
    } catch (error) {
      // Only log if not already logged above
      const msg = (error && error.message) || '';
      if (!msg.includes('Authentication required') && !msg.includes('Forbidden')) {
        debugError(`${method} ${url} - Error:`, msg);
      }
      throw error;
    }
  }

  // Fetch CSRF token
  async function fetchCSRFToken() {
    try {
      const data = await fetch('/api/v1/csrf-token', { credentials: 'include' }).then(r =>
        r.json()
      );
      if (data && data.csrfToken) {
        window.__CSRF_TOKEN__ = data.csrfToken;
      }
    } catch (err) {
      console.warn('Could not fetch CSRF token:', err);
    }
  }

  // Show toast notification
  function showToast(message, type = 'info') {
    // If Toast library is available, use it
    if (typeof Toast !== 'undefined') {
      Toast[type](message);
      return;
    }

    // Fallback: create simple toast
    const toast = document.createElement('div');
    toast.className = `admin-toast admin-toast-${type}`;
    toast.textContent = message;
    toast.style.cssText = `
      position: fixed;
      top: 20px;
      right: 20px;
      padding: 1rem 1.5rem;
      background: ${type === 'success' ? '#22c55e' : type === 'error' ? '#ef4444' : '#3b82f6'};
      color: white;
      border-radius: 8px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.15);
      z-index: 10000;
      opacity: 0;
      transform: translateX(400px);
      transition: all 0.3s ease;
    `;
    document.body.appendChild(toast);

    // Trigger animation
    setTimeout(() => {
      toast.style.opacity = '1';
      toast.style.transform = 'translateX(0)';
    }, 10);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(400px)';
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  // Share modal lifecycle across confirm and input prompts. The last active prompt
  // owns keyboard handling; an older fade-out never changes focus or scroll later.
  const modalStack = [];
  let modalSequence = 0;
  let bodyScrollBeforeModal = null;

  function activateAdminModal(overlay, dialog, initialFocus, onCancel, onTextEnter) {
    const opener = document.activeElement;
    if (modalStack.length === 0) {
      bodyScrollBeforeModal = {
        overflow: document.body.style.overflow,
        paddingRight: document.body.style.paddingRight,
      };
      const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
      document.body.style.overflow = 'hidden';
      if (scrollbarWidth > 0) {
        document.body.style.paddingRight = `${scrollbarWidth}px`;
      }
    }
    const modal = { overlay, initialFocus };
    modalStack.push(modal);

    function handleKey(event) {
      if (modalStack.at(-1) !== modal || event.isComposing || event.defaultPrevented) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      } else if (event.key === 'Tab') {
        trapAdminModalTab(event, dialog);
      } else if (event.key === 'Enter' && !event.shiftKey && event.target === initialFocus) {
        if (onTextEnter) {
          event.preventDefault();
          onTextEnter();
        }
      }
    }

    document.addEventListener('keydown', handleKey);
    initialFocus.focus();
    return () => {
      const index = modalStack.indexOf(modal);
      if (index === -1) {
        return false;
      }
      const ownedFocus = modalStack.at(-1) === modal && overlay.contains(document.activeElement);
      modalStack.splice(index, 1);
      document.removeEventListener('keydown', handleKey);
      overlay.inert = true;
      overlay.style.pointerEvents = 'none';

      const remainingModal = modalStack.at(-1);
      if (!remainingModal && bodyScrollBeforeModal) {
        document.body.style.overflow = bodyScrollBeforeModal.overflow;
        document.body.style.paddingRight = bodyScrollBeforeModal.paddingRight;
        bodyScrollBeforeModal = null;
      }
      if (ownedFocus) {
        if (remainingModal && !remainingModal.overlay.contains(opener)) {
          remainingModal.initialFocus.focus();
        } else if (opener?.isConnected) {
          opener.focus();
        }
      }
      // The fade is visual only. Remove the old dialog from the accessibility
      // tree in this same turn so an immediate reopen exposes only one prompt.
      overlay.setAttribute('aria-hidden', 'true');
      overlay.removeAttribute('aria-modal');
      overlay.style.animation = 'fadeOut 0.2s ease';
      setTimeout(() => overlay.remove(), 200);
      return true;
    };
  }

  function trapAdminModalTab(event, dialog) {
    const focusable = Array.from(
      dialog.querySelectorAll(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(element => element.tabIndex >= 0 && element.getClientRects().length);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first) {
      return;
    }
    const focused = document.activeElement;
    if (!dialog.contains(focused) || focused === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }

  /**
   * Show confirmation modal (better than browser confirm)
   * @param {Object} options - Configuration object
   * @param {string} options.title - Modal title
   * @param {string} options.message - Modal message
   * @param {string} options.confirmText - Confirm button text (default: 'Confirm')
   * @param {string} options.cancelText - Cancel button text (default: 'Cancel')
   * @param {string} options.type - Modal type: 'danger', 'warning', 'info' (default: 'info')
   * @returns {Promise<boolean>} Resolves to true if confirmed, false if cancelled
   */
  function showConfirmModal(options = {}) {
    const {
      title = 'Confirm Action',
      message = 'Are you sure you want to proceed?',
      confirmText = 'Confirm',
      cancelText = 'Cancel',
      type = 'info',
    } = options;

    return new Promise(resolve => {
      // Create modal overlay
      const overlay = document.createElement('div');
      overlay.className = 'admin-modal-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      const titleId = `admin-confirm-title-${++modalSequence}`;
      const messageId = `${titleId}-description`;
      overlay.setAttribute('aria-labelledby', titleId);
      overlay.setAttribute('aria-describedby', messageId);
      overlay.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        box-sizing: border-box;
        padding: 8px;
        overscroll-behavior: contain;
        background: rgba(0, 0, 0, 0.5);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 10001;
        animation: fadeIn 0.2s ease;
      `;

      // Create modal dialog
      const dialog = document.createElement('div');
      dialog.className = 'admin-modal-dialog';
      dialog.style.cssText = `
        background: white;
        border-radius: 8px;
        box-sizing: border-box;
        padding: clamp(12px, 4vw, 24px);
        max-width: 500px;
        width: 100%;
        max-height: 100%;
        min-width: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        scroll-padding: 8px;
        overflow-wrap: anywhere;
        white-space: normal;
        box-shadow: 0 10px 40px rgba(0, 0, 0, 0.3);
      `;

      // Action colour retains the existing confirmation tone
      const typeConfig = {
        danger: { color: '#b91c1c' },
        warning: { color: '#92400e' },
        info: { color: '#10283a' },
      };
      const config = typeConfig[type] || typeConfig.info;

      dialog.innerHTML = `
        <div style="margin-bottom: 1.5rem;">
          <h3 id="${titleId}" style="margin: 0 0 0.5rem 0; font-size: 1.25rem; line-height: 1.2; font-weight: 600; color: #17202f;">
            ${escapeHtml(title)}
          </h3>
          <p id="${messageId}" style="margin: 0; color: #566176; line-height: 1.5;">
            ${escapeHtml(message)}
          </p>
        </div>
        <div style="display: flex; flex-wrap: wrap; gap: 0.5rem; justify-content: flex-end; align-items: center;">
          <button type="button" class="admin-modal-cancel" style="
            box-sizing: border-box;
            min-height: 44px;
            min-width: 44px;
            max-width: 100%;
            white-space: normal;
            overflow-wrap: anywhere;
            padding: 0.5rem 1rem;
            border: 1px solid #d6d2c8;
            background: white;
            color: #3d4955;
            border-radius: 6px;
            cursor: pointer;
            font-size: 0.875rem;
            font-weight: 500;
            transition: all 0.2s;
          ">
            ${escapeHtml(cancelText)}
          </button>
          <button type="button" class="admin-modal-confirm" style="
            box-sizing: border-box;
            min-height: 44px;
            min-width: 44px;
            max-width: 100%;
            white-space: normal;
            overflow-wrap: anywhere;
            padding: 0.5rem 1rem;
            border: none;
            background: ${config.color};
            color: white;
            border-radius: 6px;
            cursor: pointer;
            font-size: 0.875rem;
            font-weight: 500;
            transition: all 0.2s;
          ">
            ${escapeHtml(confirmText)}
          </button>
        </div>
      `;

      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      // Ensure modal styles are loaded
      ensureModalStyles();

      // Handle button clicks
      const confirmBtn = dialog.querySelector('.admin-modal-confirm');
      const cancelBtn = dialog.querySelector('.admin-modal-cancel');

      let cleanup = null;
      const cancel = () => {
        if (cleanup?.()) {
          resolve(false);
        }
      };
      cleanup = activateAdminModal(overlay, dialog, cancelBtn, cancel);

      confirmBtn.addEventListener('click', () => {
        if (cleanup()) {
          resolve(true);
        }
      });
      cancelBtn.addEventListener('click', cancel);
      overlay.addEventListener('click', event => {
        if (event.target === overlay) {
          cancel();
        }
      });
    });
  }

  /**
   * Show input modal for collecting user input (better than browser prompt)
   * @param {Object} options - Configuration object
   * @param {string} options.title - Modal title
   * @param {string} options.message - Modal message/description
   * @param {string} options.label - Input field label
   * @param {string} options.placeholder - Input placeholder text
   * @param {string} options.initialValue - Initial input value (default: '')
   * @param {boolean} options.required - Whether input is required (default: true)
   * @param {Function} options.validateFn - Custom validation function (value) => boolean|string
   * @param {string} options.confirmText - Confirm button text (default: 'Confirm')
   * @param {string} options.cancelText - Cancel button text (default: 'Cancel')
   * @param {string} options.type - Input type: 'text' or 'textarea' (default: 'text')
   * @returns {Promise<{confirmed: boolean, value: string|null}>} Resolves with confirmation status and value
   */
  function showInputModal(options = {}) {
    const {
      title = 'Input Required',
      message = '',
      label = '',
      placeholder = '',
      initialValue = '',
      required = true,
      validateFn = null,
      confirmText = 'Confirm',
      cancelText = 'Cancel',
      type = 'text',
    } = options;

    return new Promise(resolve => {
      // Create modal overlay
      const overlay = document.createElement('div');
      overlay.className = 'admin-modal-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      const inputModalId = `admin-input-modal-${++modalSequence}`;
      const titleId = `${inputModalId}-title`;
      const fieldId = `${inputModalId}-field`;
      const errorId = `${inputModalId}-error`;
      overlay.setAttribute('aria-labelledby', titleId);
      overlay.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background: rgba(0, 0, 0, 0.5);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 10001;
        animation: fadeIn 0.2s ease;
      `;

      // Create modal dialog
      const dialog = document.createElement('div');
      dialog.className = 'admin-modal-dialog';
      dialog.style.cssText = `
        background: white;
        border-radius: 8px;
        padding: 1.5rem;
        max-width: 500px;
        width: 90%;
        box-shadow: 0 10px 40px rgba(0, 0, 0, 0.3);
        animation: slideUp 0.3s ease;
      `;

      // Build modal content
      const messageHtml = message
        ? `<p style="margin: 0 0 1rem 0; color: #566176; line-height: 1.5;">${escapeHtml(message)}</p>`
        : '';
      const labelHtml = label
        ? `<label for="${fieldId}" style="display: block; margin-bottom: 0.5rem; font-weight: 600; color: #3d4955;">${escapeHtml(label)}</label>`
        : '';

      const inputElement =
        type === 'textarea'
          ? `<textarea id="${fieldId}" rows="4" placeholder="${escapeHtml(placeholder)}" style="
              width: 100%;
              padding: 0.5rem;
              border: 1px solid #d6d2c8;
              border-radius: 6px;
              font-size: 0.875rem;
              font-family: inherit;
              resize: vertical;
            ">${escapeHtml(initialValue)}</textarea>`
          : `<input type="text" id="${fieldId}" value="${escapeHtml(initialValue)}" placeholder="${escapeHtml(placeholder)}" style="
              width: 100%;
              padding: 0.5rem;
              border: 1px solid #d6d2c8;
              border-radius: 6px;
              font-size: 0.875rem;
            ">`;

      dialog.innerHTML = `
        <div style="margin-bottom: 1.5rem;">
          <h3 id="${titleId}" style="margin: 0 0 0.5rem 0; font-size: 1.25rem; font-weight: 600; color: #17202f;">
            ${escapeHtml(title)}
          </h3>
          ${messageHtml}
        </div>
        <div style="margin-bottom: 1rem;">
          ${labelHtml}
          ${inputElement}
          <div id="${errorId}" style="margin-top: 0.5rem; color: #dc2626; font-size: 0.875rem; display: none;"></div>
        </div>
        <div style="display: flex; gap: 0.75rem; justify-content: flex-end;">
          <button class="admin-modal-cancel" style="
            padding: 0.5rem 1rem;
            border: 1px solid #d6d2c8;
            background: white;
            color: #3d4955;
            border-radius: 6px;
            cursor: pointer;
            font-size: 0.875rem;
            font-weight: 500;
            transition: all 0.2s;
          ">
            ${escapeHtml(cancelText)}
          </button>
          <button class="admin-modal-confirm" style="
            padding: 0.5rem 1rem;
            border: none;
            background: #3b82f6;
            color: white;
            border-radius: 6px;
            cursor: pointer;
            font-size: 0.875rem;
            font-weight: 500;
            transition: all 0.2s;
          ">
            ${escapeHtml(confirmText)}
          </button>
        </div>
      `;

      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      // Ensure modal styles are loaded
      ensureModalStyles();

      // Get elements
      const inputField = dialog.querySelector(`#${fieldId}`);
      const errorDiv = dialog.querySelector(`#${errorId}`);
      const confirmBtn = dialog.querySelector('.admin-modal-confirm');
      const cancelBtn = dialog.querySelector('.admin-modal-cancel');

      // Validation function
      const validateInput = () => {
        const value = inputField.value.trim();

        // Check required
        if (required && !value) {
          errorDiv.textContent = 'This field is required';
          errorDiv.style.display = 'block';
          confirmBtn.disabled = true;
          return false;
        }

        // Custom validation
        if (validateFn) {
          const validationResult = validateFn(value);
          if (validationResult !== true) {
            errorDiv.textContent =
              typeof validationResult === 'string' ? validationResult : 'Invalid input';
            errorDiv.style.display = 'block';
            confirmBtn.disabled = true;
            return false;
          }
        }

        // Valid
        errorDiv.style.display = 'none';
        confirmBtn.disabled = false;
        return true;
      };

      // Validate on input
      inputField.addEventListener('input', validateInput);

      // Initial validation
      if (required || validateFn) {
        validateInput();
      }

      let cleanup = null;
      const finish = (confirmed, value = null) => {
        if (cleanup?.()) {
          resolve({ confirmed, value });
        }
      };
      const handleConfirm = () => {
        if (validateInput()) {
          finish(true, inputField.value.trim());
        }
      };
      cleanup = activateAdminModal(
        overlay,
        dialog,
        inputField,
        () => finish(false),
        type === 'text' ? handleConfirm : null
      );
      confirmBtn.addEventListener('click', handleConfirm);
      cancelBtn.addEventListener('click', () => finish(false));
      overlay.addEventListener('click', event => {
        if (event.target === overlay) {
          finish(false);
        }
      });
    });
  }

  // Confirm dialog — uses showConfirmModal (no native dialog)
  function confirm(message) {
    return showConfirmModal({ title: 'Confirm', message, confirmText: 'OK' });
  }

  // Load badge counts for sidebar
  async function loadBadgeCounts() {
    try {
      const counts = await api('/api/admin/badge-counts');

      const elements = {
        newUsersCount: counts.newUsers || 0,
        pendingPhotosCount: counts.pending?.photos || 0,
        openTicketsCount: counts.openTickets || 0,
      };

      for (const [id, count] of Object.entries(elements)) {
        const el = document.getElementById(id);
        if (el) {
          el.textContent = count > 0 ? count : '';
          el.style.display = count > 0 ? 'inline-block' : 'none';
        }
      }
    } catch (err) {
      console.error('Failed to load badge counts:', err);
    }
  }

  // Highlight active page in top navbar
  function highlightActivePage() {
    const currentPath = window.location.pathname;
    document.querySelectorAll('.admin-nav-btn').forEach(link => {
      const href = link.getAttribute('href');
      if (href === currentPath) {
        link.classList.add('active');
      }
    });
  }

  /**
   * Load the shared admin navbar partial into a placeholder element.
   * Usage: place <div id="admin-navbar"></div> in the page body and call
   * AdminShared.loadNavbar() (or it is called automatically during init).
   */
  function loadNavbar() {
    const placeholder = document.getElementById('admin-navbar');
    if (!placeholder) {
      return Promise.resolve();
    }
    return fetch('/partials/admin-navbar.html')
      .then(r => {
        return r.ok ? r.text() : Promise.reject(r.status);
      })
      .then(html => {
        placeholder.outerHTML = html;
      })
      .catch(err => {
        console.warn('[AdminShared] Could not load navbar partial:', err);
      });
  }

  // Initialize sidebar toggle for mobile
  function initSidebarToggle() {
    const toggle = document.getElementById('sidebarToggle');
    const sidebar = document.getElementById('adminSidebar');

    if (toggle && sidebar) {
      // Restore sidebar state from localStorage on mobile only
      const savedState = localStorage.getItem('adminSidebarOpen');
      if (savedState === 'true' && window.innerWidth <= 1024) {
        sidebar.classList.add('open');
      }

      // Toggle sidebar and save state
      toggle.addEventListener('click', e => {
        e.stopPropagation();
        sidebar.classList.toggle('open');
        const isOpen = sidebar.classList.contains('open');
        localStorage.setItem('adminSidebarOpen', isOpen);

        // Update ARIA attribute for accessibility
        toggle.setAttribute('aria-expanded', isOpen);
      });

      // Close sidebar when clicking outside on mobile
      document.addEventListener('click', e => {
        if (window.innerWidth <= 1024) {
          if (!sidebar.contains(e.target) && !toggle.contains(e.target)) {
            if (sidebar.classList.contains('open')) {
              sidebar.classList.remove('open');
              localStorage.setItem('adminSidebarOpen', 'false');
              toggle.setAttribute('aria-expanded', 'false');
            }
          }
        }
      });

      // Handle responsive changes - ensure sidebar state is correct
      window.addEventListener('resize', () => {
        if (window.innerWidth > 1024) {
          // On desktop, remove the 'open' class (sidebar is visible by default via CSS)
          if (sidebar.classList.contains('open')) {
            sidebar.classList.remove('open');
            toggle.setAttribute('aria-expanded', 'false');
          }
        }
      });

      // Set initial ARIA state
      toggle.setAttribute('aria-expanded', sidebar.classList.contains('open'));
    }
  }

  // Generate unique ID
  function generateId(prefix = 'item') {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
  }

  // Format file size
  function formatFileSize(bytes) {
    if (!bytes || bytes === 0) {
      return '0 B';
    }
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${Math.round((bytes / Math.pow(k, i)) * 100) / 100} ${sizes[i]}`;
  }

  // Debounce function for search
  function debounce(func, wait = 300) {
    let timeout = null;
    return function executedFunction(...args) {
      const later = () => {
        clearTimeout(timeout);
        func(...args);
      };
      clearTimeout(timeout);
      timeout = setTimeout(later, wait);
    };
  }

  // Animated counter for stat cards
  function animateCounter(element, target, duration = 1000) {
    if (!element) {
      return;
    }

    const start = 0;
    const increment = target / (duration / 16); // 60fps
    let current = start;

    const timer = setInterval(() => {
      current += increment;
      if (current >= target) {
        element.textContent = target;
        clearInterval(timer);
      } else {
        element.textContent = Math.floor(current);
      }
    }, 16);
  }

  // Enhanced Toast with action buttons
  function showEnhancedToast(message, type = 'info', options = {}) {
    const { action, actionLabel, duration = 5000 } = options;

    let container = document.querySelector('.toast-container');
    if (!container) {
      container = document.createElement('div');
      container.className = 'toast-container';
      container.setAttribute('aria-live', 'polite');
      container.setAttribute('aria-atomic', 'false');
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;

    const iconMap = {
      success: '✓',
      error: '✗',
      warning: '⚠',
      info: 'ℹ',
    };

    toast.innerHTML = `
      <div class="toast-icon">${iconMap[type] || iconMap.info}</div>
      <div class="toast-content">
        <div class="toast-message">${escapeHtml(message)}</div>
        ${action && actionLabel ? `<button class="ef-cta toast-action">${escapeHtml(actionLabel)}</button>` : ''}
      </div>
      <button class="ef-cta toast-close">×</button>
    `;

    container.appendChild(toast);

    // Close button
    const closeBtn = toast.querySelector('.toast-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        toast.remove();
      });
    }

    // Action button
    if (action && actionLabel) {
      const actionBtn = toast.querySelector('.toast-action');
      if (actionBtn) {
        actionBtn.addEventListener('click', () => {
          action();
          toast.remove();
        });
      }
    }

    // Auto dismiss
    if (duration > 0) {
      setTimeout(() => {
        toast.style.animation = 'slideOutRight 0.3s ease';
        setTimeout(() => toast.remove(), 300);
      }, duration);
    }
  }

  const modifierShortcuts = new Map([
    ['k', openCommandPalette],
    ['/', showShortcutsHelp],
  ]);

  const navigationShortcuts = new Map([
    ['h', '/admin'],
    ['u', '/admin-users'],
    ['p', '/admin-packages'],
    ['s', '/admin-settings'],
  ]);

  // These are navigation commands, not a search of customer or trade records.
  const commandGroups = [
    {
      label: 'Navigation',
      commands: [
        { label: 'Dashboard', key: 'H', target: 'h' },
        { label: 'Users', key: 'U', target: 'u' },
        { label: 'Services', key: 'P', target: 'p', aliases: 'packages' },
        { label: 'Settings', key: 'S', target: 's' },
        { label: 'Search admin', target: 'search' },
      ],
    },
    {
      label: 'Actions',
      commands: [{ label: 'Refresh page', key: 'R', target: 'r', aliases: 'reload' }],
    },
  ];
  let activeShortcutClose = null;

  function runNavigationShortcut(key) {
    if (key === 'r') {
      window.location.reload();
    } else if (key === 'search') {
      window.location.href = '/admin-search';
    } else if (navigationShortcuts.has(key)) {
      window.location.href = navigationShortcuts.get(key);
    }
  }

  function controlOwnsShortcut(element) {
    return Boolean(
      element?.closest?.(
        'input, textarea, select, button, a[href], summary, [contenteditable="true"], [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"], [role="button"], [role="tab"], [tabindex]:not([tabindex="-1"])'
      ) || element?.isContentEditable
    );
  }

  function anotherDialogIsOpen() {
    return Array.from(
      document.querySelectorAll('dialog[open], [role="dialog"], .modal-overlay.active')
    ).some(
      dialog =>
        !dialog.inert &&
        !dialog.closest('[aria-hidden="true"]') &&
        dialog.getClientRects().length &&
        getComputedStyle(dialog).visibility !== 'hidden'
    );
  }

  function shortcutForEvent(event) {
    if (event.ctrlKey || event.metaKey) {
      return modifierShortcuts.get(event.key.toLowerCase());
    }
    if (event.key !== 'r' && !navigationShortcuts.has(event.key)) {
      return null;
    }
    if (controlOwnsShortcut(event.target) || controlOwnsShortcut(document.activeElement)) {
      return null;
    }
    return () => runNavigationShortcut(event.key);
  }

  function handleAdminShortcut(event) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    const action = shortcutForEvent(event);
    // Avoid inspecting modal layout on unrelated keystrokes. Escape belongs to its dialog/control.
    if (!action || modalStack.length || anotherDialogIsOpen()) {
      return;
    }
    event.preventDefault();
    action();
  }

  function initKeyboardShortcuts() {
    document.addEventListener('keydown', handleAdminShortcut);
  }

  function mountShortcutDialog(overlay, dialog, initialFocus, onTextEnter) {
    document.body.appendChild(overlay);
    let release = null;
    let closeRequestedDuringActivation = false;
    const close = () => {
      // Initial focus can synchronously invoke a listener that requests Escape.
      // Defer it until the modal activation has returned its release function.
      if (!release) {
        closeRequestedDuringActivation = true;
        return false;
      }
      if (activeShortcutClose === close) {
        activeShortcutClose = null;
      }
      // Clicking the backdrop can move focus to body before release.
      if (document.activeElement === document.body) {
        initialFocus.focus();
      }
      return release();
    };
    release = activateAdminModal(overlay, dialog, initialFocus, close, onTextEnter);
    activeShortcutClose = close;
    overlay.addEventListener('click', event => {
      if (event.target === overlay) {
        close();
      }
    });
    overlay.querySelector('[data-shortcut-close]').addEventListener('click', close);
    if (closeRequestedDuringActivation) {
      close();
    }
    return close;
  }

  function visibleCommands(palette) {
    return Array.from(palette.querySelectorAll('.command-item:not([hidden])'));
  }

  function markCurrentCommand(palette, item) {
    palette
      .querySelectorAll('.command-item[aria-current]')
      .forEach(button => button.removeAttribute('aria-current'));
    item?.setAttribute('aria-current', 'true');
  }

  function filterCommands(palette, query) {
    const search = query.trim().toLowerCase();
    palette.querySelectorAll('.command-item').forEach(item => {
      item.hidden = !item.dataset.keywords.includes(search);
    });
    palette.querySelectorAll('.command-group').forEach(group => {
      group.hidden = !visibleCommands(group).length;
    });
    const items = visibleCommands(palette);
    markCurrentCommand(palette, items[0]);
    palette.querySelector('.command-status').textContent = items.length
      ? ''
      : 'No matching commands.';
  }

  function handleCommandArrows(event, palette, searchInput) {
    if (
      event.isComposing ||
      event.defaultPrevented ||
      (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
    ) {
      return;
    }
    const items = visibleCommands(palette);
    const current = items.indexOf(document.activeElement);
    if (!items.length || (event.target !== searchInput && current === -1)) {
      return;
    }
    event.preventDefault();
    if (event.key === 'ArrowUp' && current === 0) {
      searchInput.focus();
      return;
    }
    const next =
      current === -1
        ? event.key === 'ArrowDown'
          ? 0
          : items.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  }

  function commandGroupHtml(group) {
    return `<div class="command-group">
      <div class="command-group-title">${group.label}</div>
      ${group.commands
        .map(
          command => `<button type="button" class="ef-cta command-item" data-action="${command.target}" data-keywords="${[command.label, command.key, command.aliases].filter(Boolean).join(' ').toLowerCase()}">
        <span class="command-label">${command.label}</span>
        ${command.key ? `<span class="command-shortcut" aria-hidden="true">${command.key}</span>` : ''}
      </button>`
        )
        .join('')}
    </div>`;
  }

  function openCommandPalette() {
    if (modalStack.length || anotherDialogIsOpen()) {
      return;
    }
    const palette = document.createElement('div');
    const titleId = `adminCommandPaletteTitle-${++modalSequence}`;
    palette.className = 'command-palette';
    palette.style.display = 'flex';
    palette.innerHTML = `
      <div class="command-palette-dialog" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
        <div class="command-palette-header">
          <h2 id="${titleId}">Commands</h2>
          <button type="button" class="ef-cta command-close" data-shortcut-close aria-label="Close commands">&times;</button>
        </div>
        <input type="search" class="command-search" aria-label="Search commands" placeholder="Search commands" autocomplete="off">
        <div class="command-results">
          ${commandGroups.map(commandGroupHtml).join('')}
          <p class="command-status" role="status" aria-live="polite"></p>
        </div>
      </div>`;
    const searchInput = palette.querySelector('.command-search');
    const dialog = palette.querySelector('.command-palette-dialog');
    const chooseCurrent = () =>
      palette.querySelector('.command-item[aria-current="true"]:not([hidden])')?.click();
    const close = mountShortcutDialog(palette, dialog, searchInput, chooseCurrent);
    searchInput.addEventListener('input', () => filterCommands(palette, searchInput.value));
    palette.addEventListener('keydown', event => handleCommandArrows(event, palette, searchInput));
    palette.querySelectorAll('.command-item').forEach(item => {
      item.addEventListener('focus', () => markCurrentCommand(palette, item));
      item.addEventListener('click', () => {
        if (close()) {
          runNavigationShortcut(item.dataset.action);
        }
      });
    });
    filterCommands(palette, '');
  }

  function showShortcutsHelp() {
    if (modalStack.length || anotherDialogIsOpen()) {
      return;
    }
    const helpModal = document.createElement('div');
    helpModal.className = 'modal-overlay active';
    const titleId = `adminShortcutsHelpTitle-${++modalSequence}`;
    helpModal.innerHTML = `
      <div class="modal-dialog admin-shortcuts-help" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1">
        <div class="modal-header">
          <h3 class="modal-title" id="${titleId}">Keyboard Shortcuts</h3>
          <button type="button" class="modal-close" data-shortcut-close aria-label="Close keyboard shortcuts">&times;</button>
        </div>
        <div class="modal-body">
          <div class="shortcuts-list">
            <div class="shortcut-item">
              <span class="shortcut-keys"><kbd>Ctrl/Cmd</kbd> + <kbd>K</kbd></span>
              <span class="shortcut-desc">Open command palette</span>
            </div>
            <div class="shortcut-item">
              <span class="shortcut-keys"><kbd>Ctrl/Cmd</kbd> + <kbd>/</kbd></span>
              <span class="shortcut-desc">Show this help</span>
            </div>
            <div class="shortcut-item">
              <span class="shortcut-keys"><kbd>R</kbd></span>
              <span class="shortcut-desc">Refresh current page</span>
            </div>
            <div class="shortcut-item">
              <span class="shortcut-keys"><kbd>H</kbd></span>
              <span class="shortcut-desc">Go to dashboard</span>
            </div>
            <div class="shortcut-item">
              <span class="shortcut-keys"><kbd>U</kbd></span>
              <span class="shortcut-desc">Go to users</span>
            </div>
            <div class="shortcut-item">
              <span class="shortcut-keys"><kbd>P</kbd></span>
              <span class="shortcut-desc">Go to services</span>
            </div>
            <div class="shortcut-item">
              <span class="shortcut-keys"><kbd>S</kbd></span>
              <span class="shortcut-desc">Go to settings</span>
            </div>
            <div class="shortcut-item">
              <span class="shortcut-keys"><kbd>Esc</kbd></span>
              <span class="shortcut-desc">Close this dialog</span>
            </div>
          </div>
        </div>
      </div>`;
    const closeBtn = helpModal.querySelector('.modal-close');
    mountShortcutDialog(helpModal, helpModal.querySelector('.modal-dialog'), closeBtn);
  }

  function closeModals() {
    if (activeShortcutClose) {
      activeShortcutClose();
      return;
    }
    // Preserve explicit legacy callers; Escape no longer indiscriminately hides dialogs.
    document.querySelectorAll('.modal-overlay').forEach(modal => {
      modal.style.display = 'none';
      modal.classList.remove('active');
    });
  }

  /**
   * List State Management Utilities
   * Helpers for consistent loading/error/empty states across admin list pages
   */

  /**
   * Show loading state in a container
   * @param {string|HTMLElement} container - Container selector or element
   * @param {Object} options - Configuration options
   * @param {number} options.rows - Number of skeleton rows (default: 5)
   * @param {number} options.cols - Number of skeleton columns (default: 6)
   * @param {string} options.message - Loading message (default: 'Loading...')
   */
  function showLoadingState(container, options = {}) {
    const { rows = 5, cols = 6, message = 'Loading...' } = options;
    const element = typeof container === 'string' ? document.querySelector(container) : container;

    if (!element) {
      debugWarn('showLoadingState: container not found');
      return;
    }

    // Create skeleton table rows
    const skeletonRows = Array.from({ length: rows }, () => {
      const cells = Array.from(
        { length: cols },
        () => '<td><div class="skeleton-line"></div></td>'
      ).join('');
      return `<tr>${cells}</tr>`;
    }).join('');

    element.innerHTML = `
      <tr>
        <td colspan="${cols}" style="text-align: center; padding: 20px;">
          <div class="loading-spinner"></div>
          <div style="margin-top: 10px; color: #566176;">${escapeHtml(message)}</div>
        </td>
      </tr>
      ${skeletonRows}
    `;

    // Add styles if not already present
    if (!document.getElementById('admin-list-states-styles')) {
      const style = document.createElement('style');
      style.id = 'admin-list-states-styles';
      style.textContent = `
        .skeleton-line {
          height: 16px;
          background: linear-gradient(90deg, #f0eee9 25%, #e8e5de 50%, #f0eee9 75%);
          background-size: 200% 100%;
          animation: skeleton-loading 1.5s infinite;
          border-radius: 4px;
        }
        @keyframes skeleton-loading {
          0% { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }
        .loading-spinner {
          width: 40px;
          height: 40px;
          margin: 0 auto;
          border: 4px solid #f0eee9;
          border-top-color: #3b82f6;
          border-radius: 50%;
          animation: spinner-rotate 0.8s linear infinite;
        }
        @keyframes spinner-rotate {
          to { transform: rotate(360deg); }
        }
        .error-state, .empty-state {
          text-align: center;
          padding: 60px 20px;
        }
        .error-state-icon, .empty-state-icon {
          font-size: 48px;
          margin-bottom: 16px;
        }
        .error-state-title, .empty-state-title {
          font-size: 20px;
          font-weight: 600;
          color: #17202f;
          margin-bottom: 8px;
        }
        .error-state-message, .empty-state-message {
          color: #566176;
          margin-bottom: 20px;
        }
      `;
      document.head.appendChild(style);
    }
  }

  /**
   * Show error state in a container
   * @param {string|HTMLElement} container - Container selector or element
   * @param {Object} options - Configuration options
   * @param {string} options.message - Error message
   * @param {Function} options.onRetry - Retry callback function
   * @param {number} options.colspan - Number of columns to span (default: 6)
   */
  function showErrorState(container, options = {}) {
    const {
      message = 'Failed to load data. Please try again.',
      onRetry = null,
      colspan = 6,
    } = options;
    const element = typeof container === 'string' ? document.querySelector(container) : container;

    if (!element) {
      debugWarn('showErrorState: container not found');
      return;
    }

    const retryButtonHtml = onRetry
      ? '<button class="ef-cta btn btn-primary" id="retry-btn" style="margin-top: 12px;">Retry</button>'
      : '';

    element.innerHTML = `
      <tr>
        <td colspan="${colspan}">
          <div class="error-state">
            <div class="error-state-icon">⚠︎</div>
            <div class="error-state-title">Error Loading Data</div>
            <div class="error-state-message">${escapeHtml(message)}</div>
            ${retryButtonHtml}
          </div>
        </td>
      </tr>
    `;

    if (onRetry) {
      const retryBtn = element.querySelector('#retry-btn');
      if (retryBtn) {
        retryBtn.addEventListener('click', async () => {
          retryBtn.disabled = true;
          retryBtn.textContent = 'Retrying...';
          try {
            await onRetry();
          } catch (error) {
            debugError('Retry failed:', error);
            retryBtn.disabled = false;
            retryBtn.textContent = 'Retry';
          }
        });
      }
    }
  }

  /**
   * Show empty state in a container
   * @param {string|HTMLElement} container - Container selector or element
   * @param {Object} options - Configuration options
   * @param {string} options.message - Empty state message
   * @param {string} options.icon - Icon to display (default: '📭')
   * @param {string} options.actionLabel - Optional action button label
   * @param {Function} options.onAction - Optional action button callback
   * @param {number} options.colspan - Number of columns to span (default: 6)
   */
  function showEmptyState(container, options = {}) {
    const {
      message = 'No items found',
      icon = '',
      actionLabel = null,
      onAction = null,
      colspan = 6,
    } = options;
    const element = typeof container === 'string' ? document.querySelector(container) : container;

    if (!element) {
      debugWarn('showEmptyState: container not found');
      return;
    }

    const actionButtonHtml =
      actionLabel && onAction
        ? `<button class="ef-cta btn btn-primary" id="empty-action-btn" style="margin-top: 12px;">${escapeHtml(actionLabel)}</button>`
        : '';

    element.innerHTML = `
      <tr>
        <td colspan="${colspan}">
          <div class="empty-state">
            <div class="empty-state-icon">${icon}</div>
            <div class="empty-state-title">No Results</div>
            <div class="empty-state-message">${escapeHtml(message)}</div>
            ${actionButtonHtml}
          </div>
        </td>
      </tr>
    `;

    if (actionLabel && onAction) {
      const actionBtn = element.querySelector('#empty-action-btn');
      if (actionBtn) {
        actionBtn.addEventListener('click', onAction);
      }
    }
  }

  /**
   * Disable a button and show loading state
   * @param {HTMLElement} button - Button element
   * @param {string} loadingText - Text to show while loading (default: 'Loading...')
   * @returns {Function} Function to re-enable the button
   */
  function disableButton(button, loadingText = 'Loading...') {
    if (!button) {
      debugWarn('disableButton: button not found');
      return () => undefined;
    }

    // Keep the button's markup, not just its text, so child elements a page writes into by id
    // (for example a status <span>) come back after the action instead of being lost.
    const originalHtml = button.innerHTML;
    const originalDisabled = button.disabled;

    button.disabled = true;
    button.textContent = loadingText;
    button.style.opacity = '0.6';
    button.style.cursor = 'not-allowed';

    // Return a function to re-enable
    return () => {
      button.disabled = originalDisabled;
      button.innerHTML = originalHtml;
      button.style.opacity = '';
      button.style.cursor = '';
    };
  }

  /**
   * Safe action wrapper - prevents double-clicks and shows loading state
   * @param {HTMLElement} button - Button element
   * @param {Function} action - Async action to perform
   * @param {Object} options - Configuration options
   * @param {string} options.loadingText - Loading button text
   * @param {string} options.successMessage - Success toast message
   * @param {string} options.errorMessage - Error toast message prefix
   */
  async function safeAction(button, action, options = {}) {
    const {
      loadingText = 'Processing...',
      successMessage = null,
      errorMessage = 'Action failed',
    } = options;

    if (!button) {
      debugWarn('safeAction: button not found');
      return undefined;
    }

    // Prevent double-clicks
    if (button.disabled) {
      return undefined;
    }

    const restore = disableButton(button, loadingText);

    try {
      const result = await action();

      if (successMessage) {
        showToast(successMessage, 'success');
      }

      return result;
    } catch (error) {
      debugError('Action failed:', error);
      const errorMsg = error.message || errorMessage;
      showToast(errorMsg, 'error');
      throw error;
    } finally {
      restore();
    }
  }

  /**
   * Fetch with timeout protection
   * @param {string} url - URL to fetch
   * @param {Object} options - Fetch options
   * @param {number} timeoutMs - Timeout in milliseconds (default: 10000)
   * @returns {Promise} Response from fetch
   */
  async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      return response;
    } catch (error) {
      clearTimeout(timeoutId);
      if (error.name === 'AbortError') {
        throw new Error(`Request timed out after ${timeoutMs}ms`);
      }
      if (error instanceof TypeError) {
        throw new Error(NETWORK_ERROR_MESSAGE);
      }
      throw error;
    }
  }

  function buildAdminFetchOptions(method, url, options) {
    const isWriteOperation = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(method.toUpperCase());
    const opts = {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
      credentials: 'include',
    };

    // Add CSRF token for write operations
    if (isWriteOperation) {
      if (window.__CSRF_TOKEN__) {
        opts.headers['X-CSRF-Token'] = window.__CSRF_TOKEN__;
      } else {
        debugWarn(`CSRF token missing for ${method} ${url} - request may be rejected by server`);
      }
    }

    if (options.body) {
      opts.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    }

    return opts;
  }

  function checkAdminFetchAuth(response) {
    // Handle auth failures
    if (response.status === 401) {
      debugWarn('401 Unauthorized - redirecting to login');
      const currentPath = window.location.pathname;
      const redirectUrl = `/auth?redirect=${encodeURIComponent(currentPath)}`;
      window.location.href = redirectUrl;
      throw new Error('Authentication required');
    }

    if (response.status === 403) {
      debugWarn('403 Forbidden - insufficient permissions');
      showToast('You do not have permission to perform this action', 'error');
      throw new Error('Forbidden: Insufficient permissions');
    }
  }

  async function readAdminFetchData(response) {
    const contentType = response.headers.get('content-type');
    if (typeof contentType === 'string' && contentType.includes('application/json')) {
      return await response.json();
    }

    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      return { message: text };
    }
  }

  async function handleAdminFetchResponse(response, url) {
    checkAdminFetchAuth(response);
    const data = await readAdminFetchData(response);

    // Handle non-OK responses
    if (!response.ok) {
      // Special case: 424 Failed Dependency is used by some endpoints
      // (e.g., Pexels test) to indicate a valid response about unavailable dependencies
      // Return the data instead of throwing an error
      if (response.status === 424 && data && typeof data === 'object') {
        debugLog(`Failed dependency (424): ${url}`, data);
        return data;
      }

      const errorMessage =
        data.error || data.message || `Request failed with status ${response.status}`;

      // Log error based on status
      if (response.status >= 500) {
        debugError(`Server error (${response.status}):`, errorMessage);
      } else if (response.status === 404) {
        debugLog(`Resource not found (404): ${url}`);
      } else {
        debugWarn(`Request failed (${response.status}):`, errorMessage);
      }

      // Create detailed error with response data
      const error = new Error(errorMessage);
      error.status = response.status;
      error.data = data;
      throw error;
    }

    return data;
  }

  function shouldRetryAdminFetch(error) {
    if (error.message.includes('Authentication required') || error.message.includes('Forbidden')) {
      return false;
    }
    // Retry server/network errors and the two transient client statuses only.
    const isClientError = error.status >= 400 && error.status < 500;
    return !isClientError || error.status === 408 || error.status === 429;
  }

  /**
   * Enhanced adminFetch with timeout and retry logic
   * @param {string} url - API endpoint URL
   * @param {Object} options - fetch options (method, body, timeout, retries)
   * @returns {Promise<any>} Response data
   */
  async function adminFetchWithTimeout(url, options = {}) {
    const method = options.method || 'GET';
    const timeoutMs = options.timeout || 10000; // Default 10 second timeout
    const maxRetries = options.retries || 0; // Default no retries

    // Retry configuration constants
    const RETRY_BASE_DELAY_MS = 1000; // 1 second base delay
    const RETRY_BACKOFF_FACTOR = 2; // Exponential backoff factor
    const RETRY_MAX_DELAY_MS = 5000; // Max 5 second delay between retries

    const retryState = {};

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        debugLog(`Retry attempt ${attempt}/${maxRetries} for ${method} ${url}`);
        // Wait before retry (exponential backoff with cap)
        const delay = Math.min(
          RETRY_BASE_DELAY_MS * Math.pow(RETRY_BACKOFF_FACTOR, attempt - 1),
          RETRY_MAX_DELAY_MS
        );
        await new Promise(resolve => setTimeout(resolve, delay));
      }

      try {
        debugLog(`${method} ${url}`, options.body ? { body: options.body } : '');

        const opts = buildAdminFetchOptions(method, url, options);
        const response = await fetchWithTimeout(url, opts, timeoutMs);
        const data = await handleAdminFetchResponse(response, url);
        if (response.ok) {
          debugLog(`${method} ${url} - Success`, data);
        }
        return data;
      } catch (error) {
        retryState.lastError = error;

        if (!shouldRetryAdminFetch(error) || attempt === maxRetries) {
          throw error;
        }

        // Otherwise, continue to retry
        debugWarn(`Request failed, will retry: ${error.message}`);
      }
    }

    throw retryState.lastError;
  }

  // Initialize admin page
  function init() {
    fetchCSRFToken();
    highlightActivePage();
    loadBadgeCounts();
    initKeyboardShortcuts();
    initSidebarToggle();
    populateVersionLabel();

    // Refresh badge counts every 60 seconds
    setInterval(loadBadgeCounts, 60000);
  }

  // Populate the #ef-version-label span in the page footer
  async function populateVersionLabel() {
    const label = document.getElementById('ef-version-label');
    if (!label) {
      return;
    }
    try {
      const response = await fetch('/api/v1/meta', { credentials: 'include' });
      if (!response.ok) {
        label.textContent = 'unknown';
        return;
      }
      const data = await response.json();
      label.textContent = data?.version || 'dev';
      // Reveal wrapper in case it carries the hidden attribute
      const wrap = document.getElementById('ef-version-wrap') || label.closest('.version');
      if (wrap) {
        wrap.removeAttribute('hidden');
        wrap.removeAttribute('aria-hidden');
      }
    } catch {
      label.textContent = 'offline';
    }
  }

  /**
   * Returns a polished HTML badge for a user role.
   * @param {string} role - 'admin' | 'supplier' | 'partner' | 'customer'
   * @returns {string} HTML string
   */
  function getRoleBadge(role) {
    if (role === 'admin') {
      return '<span class="badge badge-admin">Admin</span>';
    }
    if (role === 'supplier') {
      return '<span class="badge badge-supplier-account">Supplier</span>';
    }
    if (role === 'partner') {
      return '<span class="badge badge-partner">Partner</span>';
    }
    return '<span class="badge badge-customer">Customer</span>';
  }

  // Public API
  return {
    // Debug utilities
    DEBUG,
    debugLog,
    debugWarn,
    debugError,
    // Core utilities
    escapeHtml,
    formatDate,
    formatTimestamp,
    formatFileSize,
    // Validation helpers
    validateEmail,
    validatePassword,
    validateRole,
    VALID_ROLES,
    // API wrappers
    api,
    adminFetch,
    adminFetchWithTimeout,
    fetchWithTimeout,
    fetchCSRFToken,
    // UI utilities
    showToast,
    showEnhancedToast,
    showConfirmModal,
    showInputModal,
    confirm,
    // List state management
    showLoadingState,
    showErrorState,
    showEmptyState,
    disableButton,
    safeAction,
    // Data loading
    loadBadgeCounts,
    // Navigation
    highlightActivePage,
    loadNavbar,
    // Helpers
    generateId,
    debounce,
    animateCounter,
    getRoleBadge,
    // Keyboard shortcuts
    initKeyboardShortcuts,
    openCommandPalette,
    closeModals,
    // Initialization
    init,
  };
})();

// Auto-initialize if DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => AdminShared.init());
} else {
  AdminShared.init();
}

// Expose on window so that ES module scripts (type="module") can access
// window.AdminShared.api() — const declarations are not added to window automatically.
if (typeof window !== 'undefined') {
  window.AdminShared = AdminShared;
}

// Export for ES modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = AdminShared;
}
