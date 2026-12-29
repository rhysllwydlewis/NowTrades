/**
 * QuickComposeV4 Component
 * Centred compose modal for initiating new conversations from any page.
 * Supports auth gating, draft restoration, supplier recipient resolution, and context attachment.
 *
 * Usage:
 *   QuickComposeV4.attachAll()   – scan DOM for [data-quick-compose] buttons.
 *   QuickComposeV4.open(opts)    – open programmatically.
 *
 * Button attributes:
 *   data-quick-compose="true"
 *   data-recipient-id="..."
 *   data-recipient-name="..."
 *   data-context-type="package|supplier_profile|marketplace_listing"
 *   data-context-id="..."
 *   data-context-title="..."
 *   data-context-image="..."  (optional)
 *   data-prefill="..."        (optional)
 */

'use strict';

(function () {
  const DRAFT_KEY = 'ef_qc_draft';
  const CHAR_LIMIT = 2000;

  // ─── Utilities ───────────────────────────────────────────────────────────────

  function escapeHtml(s) {
    if (typeof s !== 'string') {
      return '';
    }
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  function getCsrfToken() {
    // Try cookie (primary method – Double-Submit Cookie pattern)
    const cookies = document.cookie.split(';');
    for (const cookie of cookies) {
      const trimmed = cookie.trim();
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex === -1) {
        continue;
      }
      const name = trimmed.substring(0, eqIndex);
      if (name === 'csrf' || name === 'csrfToken') {
        try {
          const val = decodeURIComponent(trimmed.substring(eqIndex + 1));
          if (val) {
            return val;
          }
        } catch (_) {
          continue;
        }
      }
    }
    // Fallback to globals set by csrf-handler.js
    if (window.__CSRF_TOKEN__) {
      return window.__CSRF_TOKEN__;
    }
    if (window.csrfToken) {
      return window.csrfToken;
    }
    return '';
  }

  function saveDraft(payload) {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
    } catch (_) {
      /* ignore storage errors */
    }
  }

  function loadDraft() {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function clearDraft() {
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch (_) {
      /* ignore storage errors */
    }
  }

  async function currentAccount() {
    const res = await fetch('/api/v1/auth/me', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 401) {
      return null;
    }
    if (!res.ok) {
      throw new Error('Session check unavailable');
    }
    const data = await res.json();
    if (data?.user === null) {
      return null;
    }
    const id = data?.user?.id;
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('Session check unavailable');
    }
    return id;
  }

  function resolveRecipientIdFromSupplier(supplier) {
    if (!supplier || typeof supplier !== 'object') {
      return '';
    }
    return String(
      supplier.messagingRecipientId ||
        supplier.ownerUserId ||
        supplier.userId ||
        supplier.ownerId ||
        supplier.accountId ||
        supplier.createdByUserId ||
        supplier.createdBy ||
        supplier.createdById ||
        ''
    ).trim();
  }

  async function hydrateSupplierRecipient(opts) {
    if (!opts || opts.contextType !== 'supplier_profile' || opts.recipientId || !opts.contextId) {
      return opts || {};
    }

    try {
      const response = await fetch(`/api/suppliers/${encodeURIComponent(opts.contextId)}`, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        return { ...opts, recipientMissing: true };
      }

      const supplier = await response.json();
      const recipientId = resolveRecipientIdFromSupplier(supplier);
      if (!recipientId) {
        return {
          ...opts,
          recipientMissing: true,
          recipientName: opts.recipientName || supplier.name || opts.contextTitle || '',
        };
      }

      return {
        ...opts,
        recipientId,
        recipientName: opts.recipientName || supplier.name || opts.contextTitle || '',
      };
    } catch (_) {
      return { ...opts, recipientMissing: true };
    }
  }

  // ─── Panel DOM ──────────────────────────────────────────────────────────────

  const pendingSends = new WeakMap();
  let _panel = null;
  let _backdrop = null;
  let _isOpen = false;
  let _opening = false;
  let _opener = null;

  function _ensurePanel() {
    if (_panel) {
      return;
    }

    // Inject styles once
    if (!document.getElementById('qcv4-styles')) {
      const style = document.createElement('style');
      style.id = 'qcv4-styles';
      style.textContent = `
        .qcv4-backdrop {
          position: fixed; inset: 0; z-index: 9998;
          background: rgba(0,0,0,0.45);
          backdrop-filter: blur(4px);
          -webkit-backdrop-filter: blur(4px);
          opacity: 0; transition: opacity 0.25s ease;
          pointer-events: none;
        }
        .qcv4-backdrop--visible { opacity: 1; pointer-events: auto; }

        .qcv4-panel {
          position: fixed; bottom: 0; left: 0; right: 0; z-index: 9999;
          background: rgba(255,255,255,0.96);
          backdrop-filter: blur(20px);
          -webkit-backdrop-filter: blur(20px);
          border-top: 1px solid rgba(16, 40, 58,0.15);
          border-radius: 20px 20px 0 0;
          box-shadow: 0 -8px 40px rgba(16, 40, 58,0.14);
          padding: 0;
          max-height: 90vh;
          overflow-y: auto;
          transform: translateY(100%);
          transition: transform 0.3s cubic-bezier(0.4,0,0.2,1), opacity 0.25s ease;
          font-family: inherit;
        }
        @media (min-width: 768px) {
          .qcv4-panel {
            width: min(540px, calc(100vw - 32px));
            max-width: 540px;
            max-height: min(720px, calc(100vh - 48px));
            top: 50%; bottom: auto; left: 50%; right: auto;
            border: 1px solid rgba(16, 40, 58,0.15);
            border-radius: 20px;
            box-shadow: 0 24px 90px rgba(15,23,42,0.22), 0 8px 30px rgba(16, 40, 58,0.16);
            opacity: 0;
            transform: translate(-50%, -45%) scale(0.98);
          }
          .qcv4-panel--visible {
            opacity: 1;
            transform: translate(-50%, -50%) scale(1) !important;
          }
          .qcv4-drag-handle { display: none; }
        }
        .qcv4-panel--visible { transform: translateY(0); }

        .qcv4-drag-handle {
          width: 40px; height: 4px;
          background: rgba(16, 40, 58,0.25);
          border-radius: 2px;
          margin: 12px auto 0;
        }
        .qcv4-header {
          display: flex; align-items: center; justify-content: space-between;
          padding: 16px 20px 12px;
          border-bottom: 1px solid rgba(16, 40, 58,0.08);
        }
        .qcv4-title {
          font-size: 1rem; font-weight: 700; color: var(--nt-brand-ink, #10283a); margin: 0;
        }
        .qcv4-close {
          background: transparent; border: none; cursor: pointer;
          color: #6b7280; display: flex; align-items: center; justify-content: center;
          padding: 6px; border-radius: 6px; transition: background 0.15s;
        }
        .qcv4-close:hover { background: rgba(0,0,0,0.06); }

        .qcv4-body { padding: 16px 20px 20px; }

        .qcv4-context-card {
          display: flex; align-items: center; gap: 12px;
          background: rgba(16, 40, 58,0.05);
          border: 1px solid rgba(16, 40, 58,0.12);
          border-radius: 10px;
          padding: 10px 14px;
          margin-bottom: 16px;
        }
        .qcv4-context-img {
          width: 44px; height: 44px; border-radius: 8px;
          object-fit: cover; flex-shrink: 0;
        }
        .qcv4-context-placeholder {
          width: 44px; height: 44px; border-radius: 8px;
          background: linear-gradient(135deg,var(--nt-brand-ink, #10283a),#234b60);
          display: flex; align-items: center; justify-content: center;
          font-size: 1.25rem; flex-shrink: 0;
        }
        .qcv4-context-info { flex: 1; min-width: 0; }
        .qcv4-context-label {
          font-size: 0.6875rem; color: var(--nt-brand-ink, #10283a); font-weight: 600;
          text-transform: uppercase; letter-spacing: 0.04em;
        }
        .qcv4-context-title {
          font-size: 0.875rem; font-weight: 600; color: #1f2937;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }

        .qcv4-field { margin-bottom: 14px; }
        .qcv4-label {
          display: block; font-size: 0.8125rem; font-weight: 600;
          color: #374151; margin-bottom: 5px;
        }
        .qcv4-recipient {
          width: 100%; padding: 9px 12px;
          border: 1px solid rgba(16, 40, 58,0.25); border-radius: 8px;
          font-size: 0.875rem; font-family: inherit;
          background: rgba(255,255,255,0.9);
          box-sizing: border-box;
        }
        .qcv4-recipient:read-only { background: rgba(240,253,244,0.6); color: #374151; }
        .qcv4-recipient:focus { outline: none; border-color: var(--nt-brand-focus, #b56a08); box-shadow: 0 0 0 3px rgba(16, 40, 58,0.15); }
        .qcv4-recipient-summary {
          width: 100%; padding: 9px 12px;
          border: 1px solid rgba(16, 40, 58,0.14); border-radius: 8px;
          font-size: 0.875rem; font-weight: 600; color: #1f2937;
          background: rgba(240,253,250,0.72); box-sizing: border-box;
        }
        .qcv4-recipient-summary span { color: var(--nt-brand-ink, #10283a); }

        .qcv4-textarea {
          width: 100%; min-height: 90px; max-height: 220px;
          padding: 10px 12px;
          border: 1px solid rgba(16, 40, 58,0.25); border-radius: 8px;
          font-size: 0.875rem; font-family: inherit;
          resize: vertical;
          box-sizing: border-box;
          background: rgba(255,255,255,0.9);
          transition: border-color 0.15s;
        }
        .qcv4-textarea:focus { outline: none; border-color: var(--nt-brand-focus, #b56a08); box-shadow: 0 0 0 3px rgba(16, 40, 58,0.15); }

        .qcv4-char-indicator {
          text-align: right; font-size: 0.75rem; color: #9ca3af; margin-top: 4px;
        }
        .qcv4-char-indicator--warn { color: #f59e0b; }
        .qcv4-char-indicator--over { color: #ef4444; }

        .qcv4-actions {
          display: flex; gap: 10px; margin-top: 18px;
        }
        .qcv4-submit {
          flex: 1; padding: 11px 20px;
          background: var(--nt-brand-amber, #ffb020);
          color: var(--nt-brand-ink, #10283a); border: none; border-radius: 10px;
          font-size: 0.875rem; font-weight: 700; cursor: pointer;
          transition: opacity 0.15s, transform 0.1s;
        }
        .qcv4-submit:disabled { opacity: 0.5; cursor: not-allowed; }
        .qcv4-submit:not(:disabled):hover { background: var(--nt-brand-hover, #e99c25); transform: translateY(-1px); }

        .qcv4-cancel-btn {
          padding: 11px 18px;
          background: transparent;
          color: #6b7280;
          border: 1px solid rgba(107,114,128,0.3);
          border-radius: 10px; font-size: 0.875rem; cursor: pointer;
          transition: background 0.15s;
        }
        .qcv4-cancel-btn:hover { background: rgba(107,114,128,0.08); }

        .qcv4-error {
          font-size: 0.8125rem; color: #dc2626;
          margin-top: 8px; padding: 8px 12px;
          background: rgba(220,38,38,0.06); border-radius: 6px;
          display: none;
        }
        .qcv4-error--visible { display: block; }
      `;
      document.head.appendChild(style);
    }

    // Backdrop
    _backdrop = document.createElement('div');
    _backdrop.className = 'qcv4-backdrop';
    _backdrop.setAttribute('aria-hidden', 'true');
    _backdrop.addEventListener('click', _close);
    document.body.appendChild(_backdrop);

    // Panel
    _panel = document.createElement('div');
    _panel.className = 'qcv4-panel';
    _panel.setAttribute('role', 'dialog');
    _panel.setAttribute('aria-modal', 'true');
    _panel.setAttribute('aria-labelledby', 'qcv4-title');
    document.body.appendChild(_panel);
  }

  function _buildPanelContent(opts) {
    const {
      recipientId = '',
      recipientName = '',
      recipientMissing = false,
      contextType = '',
      contextTitle = '',
      contextImage = '',
      prefill = '',
    } = opts;

    const supplierRecipientMissing =
      recipientMissing || (contextType === 'supplier_profile' && !recipientId);

    const contextEmoji =
      {
        supplier_profile: '🏢',
        package: '📦',
        marketplace_listing: '🛒',
      }[contextType] || '💬';

    const contextLabelText =
      {
        supplier_profile: 'Supplier',
        package: 'Package',
        marketplace_listing: 'Listing',
      }[contextType] || 'Context';

    const contextCardHtml =
      contextType && contextTitle
        ? `<div class="qcv4-context-card" aria-label="Context: ${escapeHtml(contextTitle)}">
           ${
             contextImage
               ? `<img src="${escapeHtml(contextImage)}" alt="" class="qcv4-context-img" loading="lazy" data-fallback-hide>`
               : `<div class="qcv4-context-placeholder">${contextEmoji}</div>`
           }
           <div class="qcv4-context-info">
             <div class="qcv4-context-label">${escapeHtml(contextLabelText)}</div>
             <div class="qcv4-context-title">${escapeHtml(contextTitle)}</div>
           </div>
         </div>`
        : '';

    const recipientDisplayName = recipientName || contextTitle || recipientId;
    const recipientFieldHtml = recipientId
      ? `<div class="qcv4-field">
           <label class="qcv4-label" for="qcv4-recipient-display">To</label>
           <div class="qcv4-recipient-summary" id="qcv4-recipient-display"><span>${escapeHtml(recipientDisplayName)}</span></div>
           <input type="hidden" id="qcv4-recipient" value="${escapeHtml(recipientId)}">
         </div>`
      : contextType === 'supplier_profile'
        ? '<input type="hidden" id="qcv4-recipient" value="">'
        : `<div class="qcv4-field">
           <label class="qcv4-label" for="qcv4-recipient">To</label>
           <input type="text" id="qcv4-recipient" class="qcv4-recipient"
                  placeholder="Recipient name or ID" value="${escapeHtml(recipientName)}"
                  autocomplete="off">
         </div>`;

    _panel.innerHTML = `
      <div class="qcv4-drag-handle" aria-hidden="true"></div>
      <div class="qcv4-header">
        <h2 class="qcv4-title" id="qcv4-title">New Message</h2>
        <button class="qcv4-close" id="qcv4-close-btn" aria-label="Close compose panel">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="qcv4-body">
        ${contextCardHtml}
        ${recipientFieldHtml}
        <div class="qcv4-field">
          <label class="qcv4-label" for="qcv4-message">Message</label>
          <textarea id="qcv4-message" class="qcv4-textarea"
                    placeholder="Write your message…"
                    maxlength="${CHAR_LIMIT}"
                    aria-describedby="qcv4-chars">${escapeHtml(prefill)}</textarea>
          <div class="qcv4-char-indicator" id="qcv4-chars">${CHAR_LIMIT} characters remaining</div>
        </div>
        <div class="qcv4-error${supplierRecipientMissing ? ' qcv4-error--visible' : ''}" id="qcv4-error" role="alert" aria-live="polite">${
          supplierRecipientMissing ? 'This supplier is not linked to a messaging account yet.' : ''
        }</div>
        <div class="qcv4-actions">
          <button class="qcv4-cancel-btn" id="qcv4-cancel-btn">Cancel</button>
          <button class="qcv4-submit" id="qcv4-submit-btn">Send Message</button>
        </div>
      </div>`;

    // Store opts on panel for submit handler
    _panel._opts = opts;

    // Wire close
    document.getElementById('qcv4-close-btn').addEventListener('click', _close);
    document.getElementById('qcv4-cancel-btn').addEventListener('click', _close);

    // Char counter
    const ta = document.getElementById('qcv4-message');
    const charEl = document.getElementById('qcv4-chars');
    ta.addEventListener('input', () => {
      const remaining = CHAR_LIMIT - ta.value.length;
      charEl.textContent = `${remaining} characters remaining`;
      charEl.className = `qcv4-char-indicator${
        remaining < 0
          ? ' qcv4-char-indicator--over'
          : remaining < 100
            ? ' qcv4-char-indicator--warn'
            : ''
      }`;
      document.getElementById('qcv4-submit-btn').disabled =
        ta.value.trim().length === 0 || remaining < 0 || supplierRecipientMissing;
    });
    // Initial state
    if (ta.value.trim().length === 0 || supplierRecipientMissing) {
      document.getElementById('qcv4-submit-btn').disabled = true;
    }

    // Submit
    document.getElementById('qcv4-submit-btn').addEventListener('click', () => _handleSubmit(opts));

    // Keyboard close
    _panel.onkeydown = e => {
      if (e.key === 'Escape') {
        // Stop global Escape shortcuts (keyboard-nav.js blurs the active element)
        e.stopPropagation();
        _close();
        return;
      }
      if (e.key === 'Tab') {
        const items = Array.from(
          _panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]')
        ).filter(el => !el.disabled && el.tabIndex >= 0 && el.offsetParent !== null);
        if (!items.length) {
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
  }

  // ─── Open / Close ────────────────────────────────────────────────────────────

  /**
   * Open the compose panel.
   * @param {Object} opts
   */
  async function open(opts = {}, restoring = false) {
    // Repeated clicks must not replace a draft while the first session check is pending.
    if (_opening || _isOpen) {
      return;
    }
    _opening = true;
    try {
      await openPanel(opts, restoring);
    } finally {
      _opening = false;
    }
  }

  async function openPanel(opts, restoring) {
    const opener = document.activeElement;
    document.getElementById('qcv4-session-status')?.remove();
    _ensurePanel();

    // Auth gate
    let accountId = null;
    try {
      accountId = await currentAccount();
    } catch {
      const status = document.createElement('p');
      status.id = 'qcv4-session-status';
      status.setAttribute('role', 'alert');
      status.textContent = 'Could not open messages. Please try again.';
      if (opener && opener !== document.body) {
        opener.insertAdjacentElement('afterend', status);
      } else {
        document.body.prepend(status);
      }
      return;
    }
    if (!accountId) {
      // Back from sign-in is not a completed login. Keep the draft without trapping the visitor.
      if (restoring) {
        return;
      }
      const draft = {
        recipientId: opts.recipientId || '',
        recipientName: opts.recipientName || '',
        contextType: opts.contextType || '',
        contextId: opts.contextId || '',
        contextTitle: opts.contextTitle || '',
        contextImage: opts.contextImage || '',
        prefill: opts.prefill || '',
        returnUrl: window.location.href,
      };
      saveDraft(draft);
      const returnTo = window.location.pathname + window.location.search + window.location.hash;
      window.location.assign(`/auth?redirect=${encodeURIComponent(returnTo)}&intent=message`);
      return;
    }

    if (restoring) {
      clearDraft();
    }
    const hydratedOpts = await hydrateSupplierRecipient(opts);
    _buildPanelContent({ ...hydratedOpts, accountId });
    _opener = opener;
    _isOpen = true;

    // Animate in (next frame)
    requestAnimationFrame(() => {
      _backdrop.classList.add('qcv4-backdrop--visible');
      _panel.classList.add('qcv4-panel--visible');
    });

    // Focus textarea
    setTimeout(() => {
      const ta = document.getElementById('qcv4-message');
      if (ta && _isOpen) {
        ta.focus();
      }
    }, 320);

    // Trap scroll
    document.body.style.overflow = 'hidden';
  }

  function _close() {
    if (!_isOpen) {
      return;
    }
    _backdrop.classList.remove('qcv4-backdrop--visible');
    _panel.classList.remove('qcv4-panel--visible');
    _isOpen = false;
    document.body.style.overflow = '';
    if (_opener && typeof _opener.focus === 'function' && document.contains(_opener)) {
      _opener.focus();
    }
    _opener = null;
    const closedContent = _panel.firstElementChild;
    setTimeout(() => {
      if (!_isOpen && _panel.firstElementChild === closedContent) {
        _panel.innerHTML = '';
      }
    }, 300);
  }

  // ─── Submit logic ─────────────────────────────────────────────────────────────

  function conversationPayload(opts, recipientId) {
    // Only other participants are supplied: the API adds the signed-in user.
    const context = {};
    if (opts.contextType) {
      context.type = opts.contextType;
    }
    if (opts.contextId) {
      context.referenceId = opts.contextId;
    }
    if (opts.contextTitle) {
      context.referenceTitle = opts.contextTitle;
    }
    const type =
      opts.contextType === 'marketplace_listing'
        ? 'marketplace'
        : opts.contextType === 'package'
          ? 'enquiry'
          : 'direct';
    return {
      type,
      participantIds: [recipientId],
      context: Object.keys(context).length ? context : undefined,
    };
  }

  class ComposeAccountChanged extends Error {}

  async function findOrCreateConversation(opts, recipientId) {
    const response = await fetch('/api/v4/messenger/conversations', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': getCsrfToken(),
        'X-Compose-Account': opts.accountId,
      },
      body: JSON.stringify(conversationPayload(opts, recipientId)),
    });

    const existing = response.status === 409;
    const data = (await response.json().catch(() => ({}))) || {};
    // A session-change conflict must never be interpreted as an existing thread.
    if (existing && data.code === 'COMPOSE_ACCOUNT_CHANGED') {
      throw new ComposeAccountChanged();
    }
    if (!response.ok && !existing) {
      throw new Error(
        `Failed to create conversation (${response.status}): ${data.error || data.message || 'Unknown error'}`
      );
    }
    const conversationId =
      data.conversation?._id ||
      data.conversation?.id ||
      (existing ? data.conversationId : data._id || data.id);
    if (!conversationId) {
      throw new Error('No conversation ID returned');
    }
    return conversationId;
  }

  async function sendInitialMessage(submitBtn, conversationId, messageText, accountId) {
    // Match the server's conversation-scoped retry key after a lost response.
    const previous = pendingSends.get(submitBtn);
    const clientMessageId =
      previous?.text === messageText && previous.conversationId === conversationId
        ? previous.id
        : crypto.randomUUID();
    pendingSends.set(submitBtn, { id: clientMessageId, text: messageText, conversationId });

    const response = await fetch(
      `/api/v4/messenger/conversations/${encodeURIComponent(conversationId)}/messages`,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': getCsrfToken(),
          'X-Compose-Account': accountId,
        },
        body: JSON.stringify({ content: messageText, clientMessageId }),
      }
    );
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      if (response.status === 409 && error.code === 'COMPOSE_ACCOUNT_CHANGED') {
        throw new ComposeAccountChanged();
      }
      throw new Error(
        `Failed to send message (${response.status}): ${error.error || error.message || 'Unknown error'}`
      );
    }
  }

  async function _handleSubmit(opts) {
    const textbox = document.getElementById('qcv4-message');
    const messageText = textbox?.value.trim();
    const errorEl = document.getElementById('qcv4-error');
    const submitBtn = document.getElementById('qcv4-submit-btn');
    if (!messageText || !submitBtn || submitBtn.disabled) {
      return;
    }

    const recipientId = opts.recipientId || document.getElementById('qcv4-recipient')?.value.trim();
    if (!recipientId) {
      _showError(
        errorEl,
        opts.contextType === 'supplier_profile'
          ? 'This supplier is not linked to a messaging account yet.'
          : 'Please enter a recipient.'
      );
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending…';
    _hideError(errorEl);

    // A delayed operation belongs only to the panel which started it. Closing it
    // cancels any not-yet-sent message; a later completion cannot affect a new draft.
    const isCurrent = () => _isOpen && _panel._opts === opts && document.contains(submitBtn);
    try {
      const accountId = await currentAccount();
      if (!isCurrent()) {
        return;
      }
      if (accountId !== opts.accountId) {
        throw new ComposeAccountChanged();
      }
      const conversationId = await findOrCreateConversation(opts, recipientId);
      if (!isCurrent()) {
        return;
      }
      await sendInitialMessage(submitBtn, conversationId, messageText, opts.accountId);
      if (!isCurrent()) {
        return;
      }
      clearDraft();
      _close();
      window.location.href = `/messenger/?conversation=${encodeURIComponent(conversationId)}`;
    } catch (err) {
      if (!isCurrent()) {
        return;
      }
      if (err instanceof ComposeAccountChanged) {
        textbox.value = '';
        textbox.disabled = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Send Message';
        clearDraft();
        _showError(errorEl, 'Your account has changed. Close this message and start again.');
        return;
      }
      console.error('QuickComposeV4: submit failed', err);
      _showError(errorEl, 'Failed to send message. Please try again.');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Send Message';
    }
  }

  function _showError(el, msg) {
    if (!el) {
      return;
    }
    el.textContent = msg;
    el.classList.add('qcv4-error--visible');
  }

  function _hideError(el) {
    if (!el) {
      return;
    }
    el.textContent = '';
    el.classList.remove('qcv4-error--visible');
  }

  // ─── Auto-attach ─────────────────────────────────────────────────────────────

  /**
   * Scan DOM for [data-quick-compose="true"] buttons and attach click handlers.
   */
  function attachAll() {
    const triggers = document.querySelectorAll('[data-quick-compose="true"]');
    triggers.forEach(btn => {
      // Avoid double-binding
      if (btn._qcv4Attached) {
        return;
      }
      btn._qcv4Attached = true;
      btn.addEventListener('click', e => {
        e.preventDefault();
        open({
          recipientId: btn.dataset.recipientId || '',
          recipientName: btn.dataset.recipientName || '',
          contextType: btn.dataset.contextType || '',
          contextId: btn.dataset.contextId || '',
          contextTitle: btn.dataset.contextTitle || '',
          contextImage: btn.dataset.contextImage || '',
          prefill: btn.dataset.prefill || '',
        });
      });
    });
  }

  // ─── Draft restoration ────────────────────────────────────────────────────────

  /**
   * Check for a saved draft (after login redirect) and restore it.
   */
  function restoreDraftIfPresent() {
    const draft = loadDraft();
    if (!draft) {
      return;
    }

    // Only restore if we just returned from a login redirect
    if (window.location.href !== draft.returnUrl) {
      return;
    }

    // Delay to let page settle
    setTimeout(() => {
      open(draft, true);
    }, 600);
  }

  // ─── Public API ───────────────────────────────────────────────────────────────

  const QuickComposeV4 = { open, attachAll, restoreDraftIfPresent };

  window.QuickComposeV4 = QuickComposeV4;

  // Auto-attach after DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      attachAll();
      restoreDraftIfPresent();
    });
  } else {
    attachAll();
    restoreDraftIfPresent();
  }
})();
