'use strict';
window.__EF_PAGE__ = 'support';

(function () {
  let allTickets = [];
  let activeFilter = '';
  let listVersion = 0;
  let detailVersion = 0;
  let totalTickets = 0;
  let nextOffset = 0;
  let listLoaded = false;
  let modalOpener = null;
  const createModal = document.getElementById('create-ticket-modal');
  const viewModal = document.getElementById('view-ticket-modal');

  function escHtml(value) {
    if (!value || typeof value !== 'string') {
      return '';
    }
    const element = document.createElement('div');
    element.textContent = value;
    return element.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtDate(iso) {
    if (!iso) {
      return '';
    }
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) {
      return '';
    }
    return date.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  function statusLabel(status) {
    return status === 'in_progress' ? 'In progress' : status;
  }

  function badgeClass(status) {
    const map = {
      open: 'badge-open',
      in_progress: 'badge-pending',
      resolved: 'badge-resolved',
      closed: 'badge-closed',
    };
    return map[status] || 'badge-open';
  }

  // The API takes who the ticket is from from the signed-in account, but still requires the
  // account type to be sent and to match.
  async function getSenderType() {
    const response = await fetch('/api/v1/auth/me', { credentials: 'include' });
    if (!response.ok) {
      throw new Error('Please sign in again to create a ticket');
    }
    const data = await response.json().catch(() => ({}));
    const role = data.user?.role;
    if (role !== 'customer' && role !== 'supplier') {
      throw new Error('Support tickets are available to customer and trade accounts');
    }
    return role;
  }

  async function getCsrf() {
    if (window.__CSRF_TOKEN__) {
      return window.__CSRF_TOKEN__;
    }
    try {
      const response = await fetch('/api/csrf-token', { credentials: 'include' });
      if (response.ok) {
        const data = await response.json();
        const token = data.csrfToken || data.token || '';
        if (token) {
          window.__CSRF_TOKEN__ = token;
        }
        return token;
      }
    } catch {
      return '';
    }
    const cookieMatch = document.cookie.match(/(?:^|;\s*)(?:csrf|csrfToken)=([^;]+)/);
    return cookieMatch ? decodeURIComponent(cookieMatch[1]) : '';
  }

  async function loadTickets(append = false) {
    const version = ++listVersion;
    const loading = document.getElementById('tickets-loading');
    const container = document.getElementById('tickets-container');
    const empty = document.getElementById('tickets-empty');
    const error = document.getElementById('tickets-error');
    const more = document.getElementById('tickets-more');
    more.disabled = true;
    if (!append) {
      listLoaded = false;
      loading.style.display = 'flex';
      container.style.display = 'none';
      empty.style.display = 'none';
    }
    error.style.display = 'none';

    try {
      const params = new URLSearchParams({
        limit: '50',
        offset: String(append ? nextOffset : 0),
      });
      if (activeFilter) {
        params.set('status', activeFilter);
      }
      const response = await fetch(`/api/v1/tickets?${params}`, { credentials: 'include' });
      if (version !== listVersion) {
        return;
      }
      if (!response.ok) {
        if (response.status === 401) {
          window.location.href = '/auth?redirect=%2Fsupport';
          return;
        }
        throw new Error('Tickets unavailable');
      }
      const data = await response.json();
      if (version !== listVersion) {
        return;
      }
      const rows = data.tickets || data.data;
      if (!Array.isArray(rows)) {
        throw new Error('Invalid ticket list');
      }
      const unique = new Map((append ? allTickets : []).map(t => [t.id || t._id, t]));
      rows.forEach(t => unique.set(t.id || t._id, t));
      allTickets = Array.from(unique.values());
      nextOffset = (append ? nextOffset : 0) + rows.length;
      totalTickets = Number.isFinite(data.summary?.total) ? data.summary.total : allTickets.length;
      if (!rows.length) {
        nextOffset = totalTickets;
      }
      listLoaded = true;
      loading.style.display = 'none';
      renderTickets();
    } catch {
      if (version !== listVersion) {
        return;
      }
      loading.style.display = 'none';
      document.getElementById('tickets-error-msg').textContent =
        'Could not load your tickets. Please try again.';
      error.style.display = 'block';
    } finally {
      if (version === listVersion) {
        more.disabled = false;
        more.hidden = !listLoaded || nextOffset >= totalTickets;
      }
    }
  }

  function renderTickets() {
    const container = document.getElementById('tickets-container');
    const empty = document.getElementById('tickets-empty');

    const filtered = activeFilter
      ? allTickets.filter(t => (t.status || 'open') === activeFilter)
      : allTickets;

    if (filtered.length === 0) {
      document.getElementById('tickets-empty-heading').textContent = activeFilter
        ? 'No tickets with this status'
        : 'No tickets yet';
      document.getElementById('create-first-ticket-btn').hidden = Boolean(activeFilter);
      container.style.display = 'none';
      empty.style.display = 'block';
      return;
    }

    empty.style.display = 'none';
    container.style.display = 'block';
    container.innerHTML = filtered
      .map(ticket => {
        const id = ticket.id || ticket._id;
        const status = ticket.status || 'open';
        return `
        <div class="ticket-card" tabindex="0" role="button" data-ticket-id="${escHtml(id)}" aria-label="View ticket: ${escHtml(ticket.subject)}">
          <div class="ticket-card-header">
            <div class="ticket-subject">${escHtml(ticket.subject)}</div>
            <span class="ticket-badge ${badgeClass(status)}">${escHtml(statusLabel(status))}</span>
          </div>
          <div class="ticket-meta">
            #${escHtml(String(id).slice(-8).toUpperCase())} &nbsp;·&nbsp; ${escHtml(ticket.category || 'general')} &nbsp;·&nbsp; Created ${fmtDate(ticket.createdAt)}
          </div>
          ${ticket.message ? `<div class="ticket-preview">${escHtml(ticket.message)}</div>` : ''}
        </div>
      `;
      })
      .join('');

    container.querySelectorAll('.ticket-card').forEach(card => {
      const open = () => viewTicket(card.dataset.ticketId);
      card.addEventListener('click', open);
      card.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
    });
  }

  async function viewTicket(ticketId) {
    const body = document.getElementById('view-ticket-body');
    const version = ++detailVersion;
    body.innerHTML = '<div style="text-align:center;padding:2rem;color:#6b7280;">Loading…</div>';
    if (!viewModal.classList.contains('active')) {
      openViewModal();
    }

    try {
      const response = await fetch(`/api/v1/tickets/${encodeURIComponent(ticketId)}`, {
        credentials: 'include',
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      if (version !== detailVersion || !viewModal.classList.contains('active')) {
        return;
      }
      const ticket = data.ticket || data;
      if (!ticket || (ticket.id || ticket._id) !== ticketId) {
        throw new Error('Invalid ticket details');
      }
      const replies = Array.isArray(ticket.responses) ? ticket.responses : ticket.replies || [];

      body.innerHTML = `
        <div style="margin-bottom:1rem;">
          <h4 style="margin:0 0 0.35rem;">${escHtml(ticket.subject)}</h4>
          <div style="font-size: 0.8125rem;color:#9ca3af;margin-bottom:0.75rem;">
            Status: <strong>${escHtml(statusLabel(ticket.status || 'open'))}</strong> &nbsp;·&nbsp; Priority: <strong>${escHtml(ticket.priority || 'medium')}</strong> &nbsp;·&nbsp; ${fmtDate(ticket.createdAt)}
          </div>
          <div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:1rem;font-size: 0.875rem;color:#374151;white-space:pre-wrap;">${escHtml(ticket.message)}</div>
        </div>
        <div class="reply-thread">
          ${replies
            .map(
              reply => `
            <div class="reply-item ${reply.isStaff || reply.userRole === 'admin' || reply.authorRole === 'admin' ? 'reply-staff' : 'reply-user'}">
              <div class="reply-meta">${reply.isStaff || reply.userRole === 'admin' || reply.authorRole === 'admin' ? '🛡 NowTrades Support' : '👤 You'} &nbsp;·&nbsp; ${fmtDate(reply.createdAt)}</div>
              <div style="white-space:pre-wrap;">${escHtml(reply.message || reply.content || '')}</div>
            </div>
          `
            )
            .join('')}
        </div>
        <div class="reply-form">
          ${['closed', 'resolved'].includes(ticket.status) ? '<p>Sending a reply reopens this ticket.</p>' : ''}
          <div class="form-row">
            <label for="reply-message">Reply</label>
            <textarea id="reply-message" rows="3" placeholder="Type your reply…" maxlength="5000"></textarea>
          </div>
          <button type="button" class="cta" id="send-reply-btn" data-ticket-id="${escHtml(String(ticket.id || ticket._id))}">${['closed', 'resolved'].includes(ticket.status) ? 'Reopen and reply' : 'Send reply'}</button>
          <span id="reply-status" style="font-size:0.875rem;margin-left:0.75rem;" role="status" aria-live="polite"></span>
        </div>
      `;

      const sendBtn = body.querySelector('#send-reply-btn');
      if (sendBtn) {
        sendBtn.addEventListener('click', async () => {
          const replyMsg = body.querySelector('#reply-message').value.trim();
          const replyStatus = body.querySelector('#reply-status');
          if (!replyMsg) {
            replyStatus.textContent = 'Please enter a reply.';
            replyStatus.style.color = '#ef4444';
            return;
          }
          sendBtn.disabled = true;
          sendBtn.textContent = 'Sending…';
          replyStatus.textContent = '';
          try {
            const csrf = await getCsrf();
            const rr = await fetch(
              `/api/v1/tickets/${encodeURIComponent(sendBtn.dataset.ticketId)}/reply`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
                credentials: 'include',
                body: JSON.stringify({ message: replyMsg }),
              }
            );
            if (!rr.ok) {
              throw new Error(`HTTP ${rr.status}`);
            }
            if (version !== detailVersion || !viewModal.classList.contains('active')) {
              return;
            }
            replyStatus.textContent = 'Reply sent';
            replyStatus.style.color = '#065f46';
            body.querySelector('#reply-message').value = '';
            await viewTicket(sendBtn.dataset.ticketId);
            loadTickets();
          } catch {
            if (version !== detailVersion) {
              return;
            }
            replyStatus.textContent = 'Could not send your reply. Please try again.';
            replyStatus.style.color = '#ef4444';
          } finally {
            sendBtn.disabled = false;
            sendBtn.textContent = ['closed', 'resolved'].includes(ticket.status)
              ? 'Reopen and reply'
              : 'Send reply';
          }
        });
      }
    } catch {
      if (version === detailVersion && viewModal.classList.contains('active')) {
        body.textContent = 'Could not load this ticket. Close the window and try again.';
      }
    }
  }

  // Filter buttons
  document.querySelectorAll('.filter-status-btn').forEach(btn => {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.filter-status-btn').forEach(b => {
        b.classList.toggle('active', b === this);
        b.setAttribute('aria-pressed', String(b === this));
      });
      activeFilter = this.dataset.status;
      loadTickets();
    });
  });

  // Ticket dialogs

  function openModal(modal, focusId) {
    modalOpener = document.activeElement;
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
    document.getElementById(focusId).focus();
  }

  function closeModal(modal) {
    modal.classList.remove('active');
    document.body.style.overflow = '';
    if (modalOpener?.isConnected) {
      modalOpener.focus();
    }
    modalOpener = null;
  }

  function openCreateModal() {
    if (document.getElementById('create-ticket-submit').disabled) {
      return;
    }
    const status = document.getElementById('_ticket_submit_status');
    status.textContent = '';
    status.style.display = 'none';
    openModal(createModal, 'ticket-subject');
  }

  function closeCreateModal() {
    closeModal(createModal);
  }

  function openViewModal() {
    openModal(viewModal, 'view-ticket-close');
  }

  function closeViewModal() {
    detailVersion += 1;
    closeModal(viewModal);
  }

  document.addEventListener('keydown', event => {
    const modal = [createModal, viewModal].find(item => item.classList.contains('active'));
    if (!modal || event.key !== 'Tab') {
      return;
    }
    const focusable = Array.from(
      modal.querySelectorAll('button:not(:disabled), input, textarea, select, a[href]')
    ).filter(element => element.getClientRects().length);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (
      event.shiftKey &&
      (document.activeElement === first || !modal.contains(document.activeElement))
    ) {
      event.preventDefault();
      last?.focus();
    } else if (
      !event.shiftKey &&
      (document.activeElement === last || !modal.contains(document.activeElement))
    ) {
      event.preventDefault();
      first?.focus();
    }
  });
  document.getElementById('new-ticket-btn').addEventListener('click', openCreateModal);
  document.getElementById('create-ticket-close').addEventListener('click', closeCreateModal);
  document.getElementById('create-ticket-cancel').addEventListener('click', closeCreateModal);

  // "Create first ticket" shortcut in empty state
  document.getElementById('create-first-ticket-btn')?.addEventListener('click', openCreateModal);

  // Escape key closes whichever modal is active
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') {
      return;
    }
    if (viewModal.classList.contains('active')) {
      closeViewModal();
      return;
    }
    if (createModal.classList.contains('active')) {
      closeCreateModal();
    }
  });

  document.getElementById('create-ticket-submit').addEventListener('click', async () => {
    const subject = document.getElementById('ticket-subject').value.trim();
    const message = document.getElementById('ticket-message').value.trim();
    const category = document.getElementById('ticket-category').value;
    const subjectErr = document.getElementById('ticket-subject-error');
    const messageErr = document.getElementById('ticket-message-error');
    let valid = true;

    subjectErr.style.display = 'none';
    messageErr.style.display = 'none';
    if (subject.length < 3) {
      subjectErr.style.display = 'block';
      valid = false;
    }
    if (message.length < 10) {
      messageErr.style.display = 'block';
      valid = false;
    }
    if (!valid) {
      return;
    }

    const btn = document.getElementById('create-ticket-submit');
    btn.disabled = true;
    btn.textContent = 'Submitting…';

    try {
      const senderType = await getSenderType();
      const csrf = await getCsrf();
      const response = await fetch('/api/v1/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        credentials: 'include',
        body: JSON.stringify({ senderType, subject, message, category }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      if (createModal.classList.contains('active')) {
        closeCreateModal();
      }
      document.getElementById('create-ticket-form').reset();
      await loadTickets();
    } catch (err) {
      const submitStatusEl = document.getElementById('_ticket_submit_status');
      if (submitStatusEl) {
        submitStatusEl.textContent = err.message;
        submitStatusEl.style.display = 'block';
      }
    } finally {
      btn.disabled = false;
      btn.textContent = 'Submit Ticket';
    }
  });

  // View ticket modal close
  document.getElementById('view-ticket-close').addEventListener('click', closeViewModal);

  // Click-outside closes modals
  createModal.addEventListener('click', e => {
    if (e.target === createModal) {
      closeCreateModal();
    }
  });
  viewModal.addEventListener('click', e => {
    if (e.target === viewModal) {
      closeViewModal();
    }
  });

  // Retry button
  document.getElementById('tickets-retry').addEventListener('click', () => loadTickets());
  document.getElementById('tickets-more').addEventListener('click', () => loadTickets(true));

  // Initial load
  loadTickets();
})();
