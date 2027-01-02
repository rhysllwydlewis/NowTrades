'use strict';
(function () {
  let allTickets = [];
  let ticketsAvailable = false;
  let ticketLoadVersion = 0;
  // 213 tickets used to be drawn at once; now 50 a page, with Previous / Next under the table
  const TICKET_PAGE_SIZE = 50;
  let ticketPage = 1;
  let ticketPager = null;

  const STATUS_OPTIONS = [
    { value: 'open', label: 'Open' },
    { value: 'in_progress', label: 'In Progress' },
    { value: 'resolved', label: 'Resolved' },
    { value: 'closed', label: 'Closed' },
  ];

  const PRIORITY_OPTIONS = [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'urgent', label: 'Urgent' },
  ];

  const TIER_LABELS = {
    pro_plus: 'Pro Plus',
    pro: 'Pro',
    free: 'Free',
  };

  // The server derives the outstanding customer turn; metadata never resets it.
  const STALE_HOURS = 48;
  const MS_PER_HOUR = 3_600_000;

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text || '';
    return div.innerHTML;
  }

  function formatDate(timestamp) {
    return AdminShared.formatTimestamp(timestamp);
  }

  function getTicketResponses(ticket) {
    if (Array.isArray(ticket.responses)) {
      return ticket.responses;
    }
    if (Array.isArray(ticket.replies)) {
      return ticket.replies;
    }
    return [];
  }

  function isActiveTicket(ticket) {
    return ticket.status === 'open' || ticket.status === 'in_progress';
  }

  function isWaitingUnknown(ticket) {
    return (
      isActiveTicket(ticket) &&
      ticket.waitingState !== 'cleared' &&
      (ticket.waitingState !== 'waiting' || !Number.isFinite(Date.parse(ticket.waitingSince)))
    );
  }

  function isStale(ticket) {
    if (!isActiveTicket(ticket) || ticket.waitingState !== 'waiting') {
      return false;
    }
    const since = Date.parse(ticket.waitingSince);
    return Number.isFinite(since) && (Date.now() - since) / MS_PER_HOUR > STALE_HOURS;
  }

  function ticketTierKey(tier) {
    return typeof tier === 'string' && Object.hasOwn(TIER_LABELS, tier) ? tier : 'unknown';
  }

  function getTierBadgeHtml(tier) {
    const key = ticketTierKey(tier);
    if (key === 'unknown') {
      return '<span class="small">Unknown tier</span>';
    }
    return `<span class="tier-badge tier-badge--${key}">${escapeHtml(TIER_LABELS[key])}</span>`;
  }

  async function loadTickets() {
    const container = document.getElementById('ticketsContainer');
    const summary = document.getElementById('ticketSummaryCards');
    const status = document.getElementById('ticketQueueStatus');
    status.textContent = '';
    const version = ++ticketLoadVersion;
    ticketsAvailable = false;
    const pager = container.nextElementSibling;
    if (pager?.classList.contains('admin-pager')) {
      pager.hidden = true;
    }
    try {
      container.innerHTML = '<p class="small">Loading tickets...</p>';
      if (summary) {
        summary.textContent = 'Loading summary…';
      }
      const data = await AdminShared.api('/api/admin/tickets');
      if (version !== ticketLoadVersion) {
        return ticketsAvailable;
      }
      if (!Array.isArray(data?.items)) {
        throw new Error('Ticket queue could not be confirmed.');
      }
      allTickets = data.items;
      ticketsAvailable = true;
      renderSummary();
      renderTickets();
      openLinkedTicket();
      return true;
    } catch (error) {
      if (version !== ticketLoadVersion) {
        return ticketsAvailable;
      }
      console.error('Error loading tickets:', error);
      container.innerHTML =
        '<div class="data-section"><p class="small text-error">Failed to load tickets. Please try again.</p></div>';
      if (summary) {
        summary.textContent = 'Ticket summary unavailable.';
      }
      return false;
    }
  }

  // A link such as /admin-tickets?ticket=ID (from a notification) opens that ticket, once
  let linkedTicketHandled = false;
  function openLinkedTicket() {
    if (linkedTicketHandled) {
      return;
    }
    linkedTicketHandled = true;
    const id = new URLSearchParams(window.location.search).get('ticket');
    if (!id) {
      return;
    }
    if (allTickets.some(ticket => ticket.id === id)) {
      openTicketModal(id);
    } else {
      AdminShared.showToast('That ticket was not found. It may have been deleted.', 'warning');
    }
  }

  function renderSummary() {
    const summaryContainer = document.getElementById('ticketSummaryCards');
    if (!summaryContainer) {
      return;
    }

    const open = allTickets.filter(ticket => ticket.status === 'open').length;
    const inProgress = allTickets.filter(ticket => ticket.status === 'in_progress').length;
    const resolved = allTickets.filter(ticket => ticket.status === 'resolved').length;
    const urgent = allTickets.filter(ticket => ticket.priority === 'urgent').length;
    const unassigned = allTickets.filter(
      ticket => isActiveTicket(ticket) && !ticket.assignedTo
    ).length;
    const stale = allTickets.filter(isStale).length;
    const waitingUnknown = allTickets.filter(isWaitingUnknown).length;
    const proPlusCount = allTickets.filter(t => t.accountTier === 'pro_plus').length;
    const proCount = allTickets.filter(t => t.accountTier === 'pro').length;

    // Update the Support Tickets tab badge with active (open + in_progress) count
    const openActiveCount = open + inProgress;
    const tabBadge = document.getElementById('openSupportTicketsBadge');
    if (tabBadge) {
      if (openActiveCount > 0) {
        tabBadge.textContent = openActiveCount;
        tabBadge.style.display = 'inline-flex';
      } else {
        tabBadge.style.display = 'none';
      }
    }

    // Also keep the navbar badge in sync
    const navBadge = document.getElementById('openTicketsBadge');
    if (navBadge) {
      if (openActiveCount > 0) {
        navBadge.textContent = openActiveCount;
        navBadge.style.display = 'flex';
      } else {
        navBadge.style.display = 'none';
      }
    }

    const cards = [
      { label: 'Open', value: open, mod: 'open' },
      { label: 'In Progress', value: inProgress, mod: 'progress' },
      { label: 'Resolved', value: resolved, mod: 'resolved' },
      { label: 'Urgent', value: urgent, mod: 'urgent' },
      { label: 'Unassigned (active)', value: unassigned, mod: 'warning' },
      { label: `Waiting (>${STALE_HOURS}h)`, value: stale, mod: 'stale' },
      ...(waitingUnknown
        ? [{ label: 'Waiting time unknown', value: waitingUnknown, mod: 'warning' }]
        : []),
      { label: 'Pro Plus tickets', value: proPlusCount, mod: 'pro_plus' },
      { label: 'Pro tickets', value: proCount, mod: 'pro' },
    ];

    summaryContainer.innerHTML = cards
      .map(
        card => `
      <div class="ticket-summary-card ticket-summary-card--${card.mod}">
        <div class="ticket-summary-card__label">${escapeHtml(card.label)}</div>
        <div class="ticket-summary-card__value">${card.value}</div>
      </div>`
      )
      .join('');
  }

  function renderTickets() {
    const container = document.getElementById('ticketsContainer');
    if (!container || !ticketsAvailable) {
      return;
    }
    ticketPager =
      ticketPager ||
      AdminPager.mount({
        after: container,
        onChange(page) {
          ticketPage = page;
          renderTickets();
        },
      });

    const searchTerm = document.getElementById('ticketSearch')?.value.toLowerCase() || '';
    const statusFilter = document.getElementById('statusFilter')?.value || '';
    const priorityFilter = document.getElementById('priorityFilter')?.value || '';
    const assignedFilter = document.getElementById('assignedFilter')?.value || '';
    const tierFilter = document.getElementById('tierFilter')?.value || '';
    const sortOrder = document.getElementById('sortOrder')?.value || 'triage';

    const PRIORITY_SORT_RANK = { urgent: 4, high: 3, medium: 2, low: 1 };

    const filtered = allTickets.filter(ticket => {
      if (searchTerm) {
        const subject = (ticket.subject || '').toLowerCase();
        const message = (ticket.message || '').toLowerCase();
        const userName = (ticket.senderName || ticket.userName || '').toLowerCase();
        const userEmail = (ticket.senderEmail || ticket.userEmail || '').toLowerCase();
        if (
          !subject.includes(searchTerm) &&
          !message.includes(searchTerm) &&
          !userName.includes(searchTerm) &&
          !userEmail.includes(searchTerm)
        ) {
          return false;
        }
      }

      if (statusFilter && ticket.status !== statusFilter) {
        return false;
      }

      if (priorityFilter && ticket.priority !== priorityFilter) {
        return false;
      }

      if (assignedFilter === 'unassigned' && ticket.assignedTo) {
        return false;
      }

      if (assignedFilter === 'assigned' && !ticket.assignedTo) {
        return false;
      }

      return !tierFilter || ticketTierKey(ticket.accountTier) === tierFilter;
    });

    const status = document.getElementById('ticketQueueStatus');
    const pager = container.nextElementSibling;
    if (!filtered.length) {
      if (pager?.classList.contains('admin-pager')) {
        pager.hidden = true;
      }
      container.replaceChildren();
      status.textContent =
        allTickets.length === 0
          ? 'No support tickets yet.'
          : 'No tickets match your current filters.';
      return;
    }
    status.textContent = '';
    if (pager?.classList.contains('admin-pager')) {
      pager.hidden = false;
    }

    // The API returns canonical triage order. Filtering and pagination keep
    // that order; only an explicit alternative changes it.
    const byDate = (a, b, field, ascending = false) => {
      const left = Date.parse(a[field]);
      const right = Date.parse(b[field]);
      if (!Number.isFinite(left) || !Number.isFinite(right)) {
        return Number(Number.isFinite(right)) - Number(Number.isFinite(left));
      }
      return ascending ? left - right : right - left;
    };
    if (sortOrder !== 'triage') {
      filtered.sort((a, b) => {
        if (sortOrder === 'priority') {
          return (PRIORITY_SORT_RANK[b.priority] || 2) - (PRIORITY_SORT_RANK[a.priority] || 2);
        }
        if (sortOrder === 'oldest') {
          return byDate(a, b, 'createdAt', true);
        }
        if (sortOrder === 'updated') {
          return byDate(a, b, 'updatedAt');
        }
        return byDate(a, b, 'createdAt');
      });
    }

    let html =
      '<div class="table-wrapper"><table><thead><tr><th>Subject</th><th>From / Tier</th><th>Status</th><th>Priority</th><th>Created</th><th>Assigned</th><th>Actions</th></tr></thead><tbody>';

    // Only this page's rows are drawn; a filter change goes back to page 1 (see the listeners)
    ticketPage = AdminPager.range(ticketPage, TICKET_PAGE_SIZE, filtered.length).page;
    AdminPager.slice(filtered, ticketPage, TICKET_PAGE_SIZE).forEach(ticket => {
      const createdAt = formatDate(ticket.createdAt);
      const senderName = ticket.senderName || ticket.userName || 'Unknown User';
      const senderEmail = ticket.senderEmail || ticket.userEmail || '';
      const replyCount = getTicketResponses(ticket).length;
      const tierBadge = getTierBadgeHtml(ticket.accountTier);
      const staleIndicator = isStale(ticket)
        ? ' <span class="stale-indicator" title="Customer waiting more than 48 hours for a staff reply">⚠ waiting &gt;48h</span>'
        : isWaitingUnknown(ticket)
          ? ' <span class="small">Waiting time unknown</span>'
          : '';

      html += `
        <tr>
          <td>
            <strong>${escapeHtml(ticket.subject || 'No subject')}</strong>${staleIndicator}<br>
            <span class="small">${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}</span>
          </td>
          <td>
            ${escapeHtml(senderName)}<br>
            <span class="small">${escapeHtml(senderEmail)}</span><br>
            ${tierBadge}
          </td>
          <td><span class="badge badge-${ticket.status || 'open'}">${(ticket.status || 'open').replace('_', ' ')}</span></td>
          <td><span class="badge badge-priority-${ticket.priority || 'medium'}">${ticket.priority || 'medium'}</span></td>
          <td class="small">${createdAt}</td>
          <td class="small">${ticket.assignedTo ? escapeHtml(ticket.assignedTo) : '<em>Unassigned</em>'}</td>
          <td>
            <button class="ef-cta btn-sm btn-primary" data-action="viewTicket" data-id="${ticket.id}">Manage</button>
          </td>
        </tr>
      `;
    });

    html += '</tbody></table></div>';
    container.innerHTML = html;
    ticketPager.update({
      page: ticketPage,
      size: TICKET_PAGE_SIZE,
      total: filtered.length,
      noun: filtered.length === allTickets.length ? 'tickets' : 'matching tickets',
    });

    container.querySelectorAll('[data-action="viewTicket"]').forEach(button => {
      button.addEventListener('click', () => openTicketModal(button.dataset.id));
    });
  }

  const pendingTicketReplies = new Map();
  const replyDeliveryLabels = {
    accepted: 'Email accepted by provider; delivery not confirmed.',
    queued: 'Email queued; delivery not confirmed.',
    suppressed: 'Email suppressed; no email sent.',
    outbox: 'Outbox metadata only; no email sent.',
    failed: 'Email failed.',
    unknown: 'Email outcome unconfirmed. Check the email log before sending again.',
    not_sent: 'No email sent.',
    dispatching: 'Email outcome unconfirmed. Check the email log before sending again.',
  };

  async function replyOperation(ticketId, message) {
    if (!globalThis.crypto?.randomUUID || !globalThis.crypto?.subtle) {
      throw new Error('A secure reply request cannot be created in this browser.');
    }
    // Only a non-plaintext fingerprint and operation ID survive reload in this
    // tab. No support message body or account address is placed in web storage.
    const bytes = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(message)
    );
    const fingerprint = Array.from(new Uint8Array(bytes), byte =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    const storageKey = `nowtrades:admin-ticket-reply:${encodeURIComponent(ticketId)}:${fingerprint}`;
    let requestId = pendingTicketReplies.get(storageKey);
    try {
      requestId ||= sessionStorage.getItem(storageKey);
    } catch {
      /* ephemeral fallback for disabled session storage */
    }
    requestId ||= globalThis.crypto.randomUUID();
    pendingTicketReplies.set(storageKey, requestId);
    try {
      sessionStorage.setItem(storageKey, requestId);
    } catch {
      /* ephemeral fallback */
    }
    return { requestId, storageKey };
  }

  function completeReplyOperation(storageKey) {
    pendingTicketReplies.delete(storageKey);
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      /* ephemeral fallback */
    }
  }

  function openTicketModal(ticketId, options = {}) {
    const ticket = options.ticket || allTickets.find(item => item.id === ticketId);
    if (!ticket) {
      return;
    }

    const statusOptions = STATUS_OPTIONS.map(
      option =>
        `<option value="${option.value}" ${ticket.status === option.value ? 'selected' : ''}>${option.label}</option>`
    ).join('');

    const priorityOptions = PRIORITY_OPTIONS.map(
      option =>
        `<option value="${option.value}" ${ticket.priority === option.value ? 'selected' : ''}>${option.label}</option>`
    ).join('');

    const responsesHtml = getTicketResponses(ticket)
      .map(response => {
        const author =
          response.userName || response.authorEmail || response.responderName || 'Unknown';
        const role = response.userRole || response.responderType || 'user';
        const isAdmin = role === 'admin';
        return `
          <div class="ticket-response ticket-response--${isAdmin ? 'admin' : 'user'}">
            <div class="ticket-response__header">
              <strong>${escapeHtml(author)} ${isAdmin ? '<span class="badge badge-admin">Admin</span>' : ''}</strong>
              <span class="small">${formatDate(response.createdAt || response.timestamp)}</span>
            </div>
            <p class="ticket-response__body">${escapeHtml(response.message || '')}</p>
            ${isAdmin && response.emailDelivery ? `<p class="small">${escapeHtml(replyDeliveryLabels[response.emailDelivery.status] || replyDeliveryLabels.unknown)}</p>` : ''}
          </div>
        `;
      })
      .join('');

    // Triage metadata display
    const tier = ticketTierKey(ticket.accountTier);
    const tierLabel = tier === 'unknown' ? 'Unknown' : TIER_LABELS[tier];
    const prioritySourceLabel =
      ticket.prioritySource === 'admin' ? 'Admin override' : 'Auto (account tier)';

    const modal = document.createElement('div');
    modal.className = 'modal-overlay active admin-case-overlay';
    modal.innerHTML = `
      <div class="modal ticket-modal">
        <div class="modal-header">
          <h3 id="ticketModalTitle">Manage Ticket</h3>
          <button class="ef-cta modal-close" type="button" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body">
          <p class="small ticket-modal__sender">From ${escapeHtml(ticket.senderName || ticket.senderEmail || 'Unknown')}</p>
          <h4 class="ticket-modal__subject">${escapeHtml(ticket.subject || 'No subject')}</h4>

          <div class="ticket-modal__meta">
            ${tier === 'unknown' ? '' : getTierBadgeHtml(tier)}
            <span class="small">Account tier: <strong>${escapeHtml(tierLabel)}</strong></span>
            <span class="small">• Priority source: <strong>${escapeHtml(prioritySourceLabel)}</strong></span>
          </div>

          <p class="ticket-modal__message">${escapeHtml(ticket.message || '')}</p>

          <div class="ticket-modal__controls">
            <label class="small">Status
              <select id="ticketStatusSelect">${statusOptions}</select>
            </label>
            <label class="small">Priority
              <select id="ticketPrioritySelect">${priorityOptions}</select>
            </label>
            <label class="small">Assigned To
              <input id="ticketAssignedTo" placeholder="admin@email.com">
            </label>
          </div>

          <p id="ticketDecisionFeedback" class="small" role="status" aria-live="polite"></p>
          <button type="button" class="ef-cta btn btn-secondary btn-sm" id="reloadTicketBtn" hidden>Reload current ticket</button>

          <h4 class="ticket-modal__section-heading">Conversation</h4>
          <div class="ticket-modal__responses">${responsesHtml || '<p class="small">No replies yet.</p>'}</div>

          <label for="ticketReplyMessage" class="small ticket-modal__reply-label">Reply to user</label>
          <textarea id="ticketReplyMessage" rows="4" placeholder="Write your reply..."></textarea>
        </div>
        <div class="modal-footer ticket-modal__footer">
          <button type="button" class="ef-cta btn btn-secondary" id="markResolvedBtn">Mark Resolved</button>
          <div class="ticket-modal__footer-actions">
            <button type="button" class="ef-cta btn btn-secondary" id="saveTicketBtn">Save Changes</button>
            <button type="button" class="ef-cta btn btn-primary" id="sendReplyBtn">Send Reply</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    let pending = false;
    let stale = Boolean(options.requiresReview);
    const close = () => {
      if (pending) {
        return;
      }
      modal.remove();
    };

    modal.querySelector('.modal-close').addEventListener('click', close);
    modal.addEventListener('click', event => {
      if (event.target === modal) {
        close();
      }
    });

    window.EFModalA11y?.enhance(modal, {
      labelledBy: 'ticketModalTitle',
      containFocus: true,
      onEscape: close,
      restoreFocus: () =>
        Array.from(document.querySelectorAll('#ticketsContainer [data-action="viewTicket"]')).find(
          button => button.dataset.id === ticketId
        ) || document.getElementById('ticketSearch'),
    });

    const fields = {
      status: modal.querySelector('#ticketStatusSelect'),
      priority: modal.querySelector('#ticketPrioritySelect'),
      assignedTo: modal.querySelector('#ticketAssignedTo'),
    };
    const feedback = modal.querySelector('#ticketDecisionFeedback');
    const reloadButton = modal.querySelector('#reloadTicketBtn');
    const reply = modal.querySelector('#ticketReplyMessage');
    const original = {
      status: ticket.status,
      priority: ticket.priority,
      assignedTo: typeof ticket.assignedTo === 'string' ? ticket.assignedTo.trim() : '',
    };
    fields.assignedTo.value = original.assignedTo;
    const draft = () =>
      Object.fromEntries(
        Object.entries(fields)
          .map(([key, field]) => [key, field.value.trim()])
          .filter(([key, value]) => value !== original[key])
      );

    for (const [key, value] of Object.entries(options.draft || {})) {
      if (fields[key]) {
        fields[key].value = value;
      }
    }
    reply.value = options.reply || '';
    feedback.textContent = options.feedback || '';
    if (options.feedback) {
      feedback.tabIndex = -1;
      feedback.focus();
    }

    function setPending(value) {
      pending = value;
      modal.querySelectorAll('button, select, input, textarea').forEach(control => {
        control.disabled =
          value ||
          (stale && ['saveTicketBtn', 'markResolvedBtn', 'sendReplyBtn'].includes(control.id));
      });
    }

    reloadButton.hidden = !stale;
    setPending(false);

    async function reopen(current, changes, replyDraft, message, requiresReview = false) {
      // The current record may have moved between triage buckets. Refresh
      // the authoritative ordered queue rather than replacing one row in place.
      // Keep the modal pending until the refresh settles; even an unavailable
      // queue must never discard the confirmed record or the unsent drafts.
      const queueAvailable = await loadTickets();
      pending = false;
      close();
      openTicketModal(current.id, {
        ticket: current,
        draft: changes,
        reply: replyDraft,
        feedback: queueAvailable
          ? message
          : `${message} Queue refresh unavailable. Use Refresh to retry.`,
        requiresReview,
      });
    }

    reloadButton.addEventListener('click', async () => {
      if (pending) {
        return;
      }
      const changes = draft();
      const replyDraft = reply.value;
      setPending(true);
      try {
        const data = await AdminShared.api(`/api/admin/tickets/${encodeURIComponent(ticket.id)}`);
        if (
          !data.ticket ||
          data.ticket.id !== ticket.id ||
          !Object.hasOwn(data.ticket, 'decisionRevision')
        ) {
          throw new Error('Current ticket unavailable.');
        }
        const labels = { status: 'Status', priority: 'Priority', assignedTo: 'Assigned to' };
        const current = Object.keys(changes)
          .map(key => `${labels[key]}: ${data.ticket[key] || 'Unassigned'}`)
          .join('; ');
        await reopen(
          data.ticket,
          changes,
          replyDraft,
          current
            ? `Current saved values: ${current}. Your draft is retained. Review it before saving again.`
            : 'Ticket refreshed. Your reply draft is retained.'
        );
      } catch (error) {
        feedback.textContent = error.message || 'Failed to reload ticket.';
        setPending(false);
      }
    });

    async function saveDecision(changes) {
      if (pending || stale) {
        return;
      }
      if (!Object.keys(changes).length) {
        feedback.textContent = 'No changes to save.';
        return;
      }
      const replyDraft = reply.value;
      const remaining = Object.fromEntries(
        Object.entries(draft()).filter(([key]) => !Object.hasOwn(changes, key))
      );
      setPending(true);
      try {
        const data = await AdminShared.api(
          `/api/admin/tickets/${encodeURIComponent(ticket.id)}`,
          'PUT',
          {
            ...changes,
            expectedUpdatedAt: ticket.decisionRevision,
          }
        );
        if (
          !data.ticket ||
          data.ticket.id !== ticket.id ||
          !Object.hasOwn(data.ticket, 'decisionRevision')
        ) {
          throw new Error('Ticket update could not be confirmed. Reload before retrying.');
        }
        const message = data.changed === false ? 'No changes to save.' : 'Ticket updated.';
        AdminShared.showToast(message, 'success');
        if (replyDraft || Object.keys(remaining).length) {
          await reopen(data.ticket, remaining, replyDraft, message);
        } else {
          pending = false;
          close();
          await loadTickets();
        }
      } catch (error) {
        stale = true;
        reloadButton.hidden = false;
        feedback.textContent = `${error.message || 'Ticket update could not be confirmed.'} Reload its current values before saving. Your draft is retained.`;
        setPending(false);
      }
    }

    modal.querySelector('#saveTicketBtn').addEventListener('click', () => saveDecision(draft()));
    modal.querySelector('#markResolvedBtn').addEventListener('click', () => {
      fields.status.value = 'resolved';
      saveDecision({ status: 'resolved' });
    });

    modal.querySelector('#sendReplyBtn').addEventListener('click', async () => {
      if (pending || stale) {
        return;
      }
      const message = reply.value.trim();
      if (!message) {
        AdminShared.showToast('Please add a reply message', 'warning');
        return;
      }
      const changes = draft();
      setPending(true);
      try {
        const operation = await replyOperation(ticket.id, message);
        const result = await AdminShared.api(
          `/api/admin/tickets/${encodeURIComponent(ticket.id)}/reply`,
          'POST',
          {
            message,
            requestId: operation.requestId,
          }
        );
        if (
          result.replySaved !== true ||
          !result.reply?.id ||
          result.reply.message !== message ||
          result.ticket?.id !== ticket.id ||
          !Object.hasOwn(result.ticket, 'decisionRevision')
        ) {
          throw new Error('Reply save could not be confirmed. Retry the same draft.');
        }
        completeReplyOperation(operation.storageKey);
        const emailMessage = replyDeliveryLabels[result.emailStatus] || replyDeliveryLabels.unknown;
        const currentFields = {
          status: result.ticket.status,
          priority: result.ticket.priority,
          assignedTo:
            typeof result.ticket.assignedTo === 'string' ? result.ticket.assignedTo.trim() : '',
        };
        const changedMeanwhile = Object.keys(changes).filter(
          key => original[key] !== currentFields[key] && changes[key] !== currentFields[key]
        );
        const labels = { status: 'Status', priority: 'Priority', assignedTo: 'Assigned to' };
        const conflicts = changedMeanwhile
          .map(key => `${labels[key]}: ${currentFields[key] || 'Unassigned'}`)
          .join('; ');
        const receiptUnconfirmed = result.receiptRecorded !== true;
        const requiresReview = Boolean(conflicts) || receiptUnconfirmed;
        const saved = `${result.duplicate ? 'Reply already saved.' : 'Reply saved.'} ${emailMessage}${conflicts ? ` Current saved values: ${conflicts}. Your field draft is retained. Reload and review before saving.` : ''}${receiptUnconfirmed ? ' Email receipt is not confirmed; reload current ticket before further changes.' : ''}`;
        AdminShared.showToast(
          saved,
          result.emailStatus === 'accepted' && !requiresReview ? 'success' : 'info'
        );
        await reopen(result.ticket, changes, '', saved, requiresReview);
      } catch (error) {
        stale = /reload/i.test(error.message || '');
        reloadButton.hidden = !stale;
        feedback.textContent = `${error.message || 'Reply save could not be confirmed.'} Your draft is retained. Retry the same draft to avoid a duplicate.`;
        setPending(false);
      }
    });
  }

  function setupFilterListeners() {
    [
      'ticketSearch',
      'statusFilter',
      'priorityFilter',
      'assignedFilter',
      'tierFilter',
      'sortOrder',
    ].forEach(id => {
      const element = document.getElementById(id);
      if (!element) {
        return;
      }
      const eventType = id === 'ticketSearch' ? 'input' : 'change';
      element.addEventListener(eventType, () => {
        ticketPage = 1;
        renderTickets();
      });
    });
  }

  document.getElementById('backToDashboard')?.addEventListener('click', () => {
    window.location.href = '/admin';
  });

  document.getElementById('refreshTicketsBtn')?.addEventListener('click', loadTickets);

  setupFilterListeners();
  loadTickets();
})();

// =============================================
// Contact Form Enquiries Module (NowTrades's own /contact form — distinct
// from the External tab, which covers VEXI/Chlo integrations)
// =============================================
(function () {
  let allEnquiries = [];
  let contactDataAvailable = false;

  const CONTACT_STATUS_LABELS = {
    new: 'New',
    in_progress: 'In Progress',
    resolved: 'Resolved',
    closed: 'Closed',
  };

  const CONTACT_STATUS_BADGE = {
    new: 'badge-new',
    in_progress: 'badge-contact-in_progress',
    resolved: 'badge-resolved',
    closed: 'badge-closed',
  };

  function escHtml(str) {
    if (!str) {
      return '';
    }
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function relativeTime(dateStr) {
    if (!dateStr) {
      return '—';
    }
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 2) {
      return 'just now';
    }
    if (mins < 60) {
      return `${mins}m ago`;
    }
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) {
      return `${hrs}h ago`;
    }
    const days = Math.floor(hrs / 24);
    return `${days}d ago`;
  }

  window.loadContactEnquiries = async function () {
    const container = document.getElementById('contactsContainer');
    if (!container) {
      return;
    }
    try {
      const data = await AdminShared.api('/api/admin/contact-enquiries', 'GET');
      if (!Array.isArray(data.items)) {
        throw new Error('Enquiries unavailable.');
      }
      contactDataAvailable = true;
      allEnquiries = data.items;
      renderContactEnquiries();
      updateContactSummaryCards();
      updateContactBadge();
    } catch (err) {
      contactDataAvailable = false;
      allEnquiries = [];
      const summary = document.getElementById('contactSummaryCards');
      if (summary) {
        summary.innerHTML = '<p role="status">Enquiry totals unavailable.</p>';
      }
      const badge = document.getElementById('contactEnquiriesBadge');
      if (badge) {
        badge.textContent = '!';
        badge.style.display = 'inline-flex';
        badge.title = 'Enquiry count unavailable';
      }
      if (container) {
        container.innerHTML = `<p class="small" style="color:#dc2626;">Failed to load enquiries: ${escHtml(err.message)}</p>`;
      }
    }
  };

  function updateContactBadge() {
    const badge = document.getElementById('contactEnquiriesBadge');
    if (!badge) {
      return;
    }
    badge.removeAttribute('title');
    const newCount = allEnquiries.filter(e => e.status === 'new').length;
    if (newCount > 0) {
      badge.textContent = newCount;
      badge.style.display = 'inline-flex';
    } else {
      badge.style.display = 'none';
    }
  }

  function updateContactSummaryCards() {
    const container = document.getElementById('contactSummaryCards');
    if (!container) {
      return;
    }
    const total = allEnquiries.length;
    const newCount = allEnquiries.filter(e => e.status === 'new').length;
    const inProgress = allEnquiries.filter(e => e.status === 'in_progress').length;
    const resolved = allEnquiries.filter(e => e.status === 'resolved').length;
    container.innerHTML = `
      <div class="ticket-summary-card ticket-summary-card--open">
        <div class="ticket-summary-card__label">New</div>
        <div class="ticket-summary-card__value">${newCount}</div>
      </div>
      <div class="ticket-summary-card ticket-summary-card--progress">
        <div class="ticket-summary-card__label">In Progress</div>
        <div class="ticket-summary-card__value">${inProgress}</div>
      </div>
      <div class="ticket-summary-card ticket-summary-card--resolved">
        <div class="ticket-summary-card__label">Resolved</div>
        <div class="ticket-summary-card__value">${resolved}</div>
      </div>
      <div class="ticket-summary-card">
        <div class="ticket-summary-card__label">Total</div>
        <div class="ticket-summary-card__value">${total}</div>
      </div>
    `;
  }

  function getFilteredEnquiries() {
    const search = (document.getElementById('contactSearch')?.value || '').toLowerCase();
    const statusFilter = document.getElementById('contactStatusFilter')?.value || '';
    const sortOrder = document.getElementById('contactSortOrder')?.value || 'newest';

    const items = allEnquiries.filter(e => {
      if (statusFilter && e.status !== statusFilter) {
        return false;
      }
      if (search) {
        const haystack = [e.senderName, e.senderEmail, e.subject, e.message]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(search)) {
          return false;
        }
      }
      return true;
    });

    items.sort((a, b) => {
      if (sortOrder === 'newest') {
        return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      }
      if (sortOrder === 'oldest') {
        return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      }
      if (sortOrder === 'updated') {
        return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
      }
      return 0;
    });

    return items;
  }

  function renderContactEnquiries() {
    if (!contactDataAvailable) {
      return;
    }
    const container = document.getElementById('contactsContainer');
    if (!container) {
      return;
    }
    const items = getFilteredEnquiries();

    if (items.length === 0) {
      container.innerHTML =
        '<p class="small" style="color:#566176;padding:1.5rem 0;">No contact enquiries found.</p>';
      return;
    }

    const tableHtml = `
      <div class="table-wrapper">
        <table>
          <thead>
            <tr>
              <th>From</th>
              <th>Subject</th>
              <th>Status</th>
              <th>Received</th>
              <th>Replies</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                e => `
              <tr>
                <td>
                  <strong>${escHtml(e.senderName)}</strong><br>
                  <span class="small">${escHtml(e.senderEmail)}</span>
                </td>
                <td>${escHtml(e.subject || '—')}</td>
                <td>
                  <span class="badge ${CONTACT_STATUS_BADGE[e.status] || 'badge'}">
                    ${escHtml(CONTACT_STATUS_LABELS[e.status] || e.status)}
                  </span>
                </td>
                <td class="small">${relativeTime(e.createdAt)}</td>
                <td class="small">${Array.isArray(e.responses) ? e.responses.length : 0}</td>
                <td>
                  <button class="ef-cta btn-sm btn-primary" data-contact-manage="${escHtml(e.id)}">Manage</button>
                </td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    container.innerHTML = tableHtml;

    container.querySelectorAll('[data-contact-manage]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.contactManage;
        const enquiry = allEnquiries.find(e => e.id === id);
        if (enquiry) {
          openContactModal(enquiry);
        }
      });
    });
  }

  function contactResponsesHtml(enquiry) {
    const responses = Array.isArray(enquiry.responses) ? enquiry.responses : [];
    return responses.length === 0
      ? '<p class="small" style="color:#566176;font-style:italic;">No replies yet.</p>'
      : responses
          .map(
            r => `
          <div class="ticket-response ${r.userRole === 'admin' ? 'ticket-response--admin' : 'ticket-response--user'}">
            <div class="ticket-response__header">
              <strong>${escHtml(r.userName || (r.userRole === 'admin' ? 'Support Team' : 'Visitor'))}</strong>
              <span class="small ticket-response__timestamp">${relativeTime(r.createdAt)}</span>
            </div>
            <p class="ticket-response__body">${escHtml(r.message)}</p>
          </div>
        `
          )
          .join('');
  }

  function openContactModal(enquiry) {
    // A different case must not replace an open draft or an in-flight decision.
    if (document.getElementById('contactManageModal')) {
      return;
    }
    const responsesHtml = contactResponsesHtml(enquiry);

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay active admin-case-overlay';
    overlay.id = 'contactManageModal';
    overlay.innerHTML = `
      <div class="modal contact-modal ticket-modal">
        <div class="modal-header">
          <div>
            <p class="ticket-modal__sender">From: ${escHtml(enquiry.senderName)} &lt;${escHtml(enquiry.senderEmail)}&gt;</p>
            <h3 id="contactModalTitle" class="ticket-modal__subject">${escHtml(enquiry.subject || 'General Enquiry')}</h3>
            <div class="ticket-modal__meta">
              <span class="badge ${CONTACT_STATUS_BADGE[enquiry.status] || 'badge'}">${escHtml(CONTACT_STATUS_LABELS[enquiry.status] || enquiry.status)}</span>
              <span>Received ${relativeTime(enquiry.createdAt)}</span>
            </div>
          </div>
          <button class="ef-cta modal-close" id="closeContactModal" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <p class="ticket-modal__message">${escHtml(enquiry.message)}</p>

          <div class="ticket-modal__controls">
            <label class="small">Status
              <select id="contactStatusUpdate">
                <option value="new"${enquiry.status === 'new' ? ' selected' : ''}>New</option>
                <option value="in_progress"${enquiry.status === 'in_progress' ? ' selected' : ''}>In Progress</option>
                <option value="resolved"${enquiry.status === 'resolved' ? ' selected' : ''}>Resolved</option>
                <option value="closed"${enquiry.status === 'closed' ? ' selected' : ''}>Closed</option>
              </select>
            </label>
            <p id="contactStatusFeedback" role="status" class="small"></p>
          </div>

          <h4 class="ticket-modal__section-heading">Conversation</h4>
          <div class="ticket-modal__responses">${responsesHtml}</div>

          <label for="contactReplyMessage" class="ticket-modal__reply-label">
            Reply to ${escHtml(enquiry.senderName)} — sends email via Postmark
          </label>
          <textarea id="contactReplyMessage" rows="4" placeholder="Write your reply…"></textarea>
        </div>
        <div class="modal-footer ticket-modal__footer">
          <button type="button" class="ef-cta btn btn-secondary" id="saveContactStatusBtn">Save Status</button>
          <div class="ticket-modal__footer-actions">
            <button type="button" class="ef-cta btn btn-secondary" id="cancelContactModal">Cancel</button>
            <button type="button" class="ef-cta btn btn-primary" id="sendContactReplyBtn">Send Reply</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    let busy = false;
    let currentEnquiry = enquiry;
    let pendingReply = null;
    const select = overlay.querySelector('#contactStatusUpdate');
    const save = overlay.querySelector('#saveContactStatusBtn');
    const feedback = overlay.querySelector('#contactStatusFeedback');
    const reply = overlay.querySelector('#contactReplyMessage');
    const send = overlay.querySelector('#sendContactReplyBtn');

    function setBusy(value, sending = false) {
      busy = value;
      overlay.querySelectorAll('button, select, textarea, input').forEach(control => {
        control.disabled = value;
      });
      send.textContent = sending ? 'Sending…' : 'Send Reply';
    }

    function showCurrentEnquiry(row, selectedStatus = row.status) {
      currentEnquiry = row;
      select.value = selectedStatus;
      const headerBadge = overlay.querySelector('.ticket-modal__meta .badge');
      headerBadge.className = `badge ${CONTACT_STATUS_BADGE[row.status] || 'badge'}`;
      headerBadge.textContent = CONTACT_STATUS_LABELS[row.status] || row.status;
      overlay.querySelector('.ticket-modal__responses').innerHTML = contactResponsesHtml(row);
    }

    function showFeedback(message, level) {
      feedback.textContent = message;
      feedback.tabIndex = -1;
      feedback.focus();
      AdminShared.showToast(message, level);
    }

    const close = () => {
      if (busy) {
        return;
      }
      overlay.remove();
    };
    window.EFModalA11y?.enhance(overlay, {
      labelledBy: 'contactModalTitle',
      containFocus: true,
      onEscape: close,
      restoreFocus: () =>
        Array.from(document.querySelectorAll('[data-contact-manage]')).find(
          button => button.dataset.contactManage === enquiry.id
        ) || document.getElementById('tab-contacts'),
    });
    overlay.querySelector('#cancelContactModal').addEventListener('click', close);
    overlay.querySelector('#closeContactModal').addEventListener('click', close);
    overlay.addEventListener('click', e => {
      if (e.target === overlay) {
        close();
      }
    });

    save.addEventListener('click', async () => {
      if (busy) {
        return;
      }
      const newStatus = select.value;
      setBusy(true);
      try {
        const result = await AdminShared.api(
          `/api/admin/contact-enquiries/${encodeURIComponent(enquiry.id)}`,
          'PUT',
          {
            status: newStatus,
            expectedUpdatedAt: currentEnquiry.updatedAt ?? null,
          }
        );
        if (
          !result.enquiry ||
          result.enquiry.id !== enquiry.id ||
          result.enquiry.status !== newStatus
        ) {
          throw new Error('Could not confirm saved status.');
        }
        showCurrentEnquiry(result.enquiry);
        showFeedback(
          result.changed ? 'Status updated.' : 'Status unchanged.',
          result.changed ? 'success' : 'info'
        );
        await window.loadContactEnquiries();
      } catch (err) {
        showFeedback(err.message || 'Failed to update status', 'error');
        await window.loadContactEnquiries();
        const fresh = allEnquiries.find(item => item.id === enquiry.id);
        if (fresh) {
          showCurrentEnquiry(fresh, newStatus);
          feedback.textContent += ` Current status: ${CONTACT_STATUS_LABELS[fresh.status] || fresh.status}. Review your selected status before retrying.`;
        } else {
          feedback.textContent += ' Current status unavailable.';
        }
      } finally {
        setBusy(false);
      }
    });

    send.addEventListener('click', async () => {
      if (busy) {
        return;
      }
      const message = reply.value.trim();
      if (!message) {
        showFeedback('Please write a reply', 'warning');
        return;
      }
      const selectedStatus = select.value;
      const statusDraft = selectedStatus !== currentEnquiry.status;
      if (!pendingReply || pendingReply.message !== message) {
        const requestId = globalThis.crypto?.randomUUID?.();
        if (!requestId) {
          showFeedback(
            'A secure reply request cannot be created in this browser. Your draft is retained.',
            'error'
          );
          return;
        }
        pendingReply = { message, requestId };
      }
      setBusy(true, true);
      try {
        const result = await AdminShared.api(
          `/api/admin/contact-enquiries/${encodeURIComponent(enquiry.id)}/reply`,
          'POST',
          pendingReply
        );
        if (
          !result?.reply?.id ||
          result.reply.message !== message ||
          result.enquiry?.id !== enquiry.id
        ) {
          throw new Error('Reply save could not be confirmed.');
        }
        pendingReply = null;
        reply.value = '';
        const labels = {
          accepted: 'Reply saved; accepted by the email provider.',
          already_recorded: 'Reply was already saved. Check the email log before sending again.',
          failed: 'Reply saved, but email could not be confirmed. Check the email log.',
        };
        const receipt = labels[result.emailStatus] || 'Reply saved, but no email was sent.';
        await window.loadContactEnquiries();
        const fresh = allEnquiries.find(item => item.id === enquiry.id);
        const confirmed = fresh || result.enquiry;
        showCurrentEnquiry(confirmed, statusDraft ? selectedStatus : confirmed.status);
        if (statusDraft) {
          const latest = CONTACT_STATUS_LABELS[confirmed.status] || confirmed.status;
          showFeedback(
            `${receipt} Current status: ${latest}. Your unsaved status selection is retained. Review it before saving.${fresh ? '' : ' Queue refresh unavailable.'}`,
            'info'
          );
        } else {
          showFeedback(receipt, result.emailStatus === 'accepted' ? 'success' : 'warning');
          setBusy(false);
          close();
        }
      } catch (err) {
        showFeedback(
          `${err.message || 'Failed to send reply'} Your reply and status drafts are retained. Retry the same reply to avoid duplication.`,
          'error'
        );
      } finally {
        setBusy(false);
      }
    });
  }

  // Filter listeners
  ['contactSearch', 'contactStatusFilter', 'contactSortOrder'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) {
      return;
    }
    el.addEventListener(id === 'contactSearch' ? 'input' : 'change', renderContactEnquiries);
  });

  document
    .getElementById('refreshContactsBtn')
    ?.addEventListener('click', window.loadContactEnquiries);
})();

// =============================================
// Tabs: Support tickets / Contact form / External (VEXI, Chlo). The chosen tab is kept in the
// address (?tab=tickets|contacts|external) so links, notifications and the redirects from the old
// pages can open a tab; an older link ending #contacts still works. This runs last because the
// tabs' loaders are defined in the modules above.
// =============================================
(function () {
  function tab(name, onShow) {
    return {
      name,
      button: document.getElementById(`tab-${name}`),
      panel: document.getElementById(`panel-${name}`),
      onShow,
    };
  }

  window.AdminTabs.mount({
    tabs: [
      tab('tickets'),
      tab('contacts', () => window.loadContactEnquiries()),
      tab('external', () => window.AdminExternalContacts.start()),
    ],
    activeClass: 'admin-tab--active',
    initial: 'tickets',
  });
})();
