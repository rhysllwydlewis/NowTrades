'use strict';
(function () {
  const PAGE_SIZE = 20;
  let currentPage = 0;
  let currentSearch = '';
  let currentStatus = '';
  let requestGeneration = 0;
  let confirmedPage = null;

  const TYPE_LABELS = {
    marketplace_listing: 'Marketplace Listing',
    supplier_profile: 'Supplier Profile',
    direct: 'Direct',
  };

  const STATUS_BADGE_CLASS = {
    active: 'admin-messenger-status-badge--active',
    archived: 'admin-messenger-status-badge--archived',
    deleted: 'admin-messenger-status-badge--deleted',
  };

  function escapeHtml(s) {
    return AdminShared.escapeHtml(s);
  }

  function formatDate(ts) {
    if (!ts) {
      return '—';
    }
    const d = new Date(ts);
    return d.toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
  }

  function getParticipantNames(participants) {
    if (!Array.isArray(participants) || participants.length === 0) {
      return 'Unknown';
    }
    return participants
      .map(p => escapeHtml(p.displayName || p.businessName || p.email || p.userId || 'Unknown'))
      .join(', ');
  }

  function formatType(rawType) {
    const label = TYPE_LABELS[rawType] || rawType;
    return escapeHtml(label);
  }

  function formatStatus(rawStatus) {
    const status = ['active', 'closed', 'archived', 'deleted'].includes(rawStatus)
      ? rawStatus
      : 'Unknown';
    const modClass = STATUS_BADGE_CLASS[status] || '';
    return `<span class="admin-messenger-status-badge ${modClass}">${escapeHtml(status)}</span>`;
  }

  function conversationId(conversation) {
    const id = conversation?._id || conversation?.id;
    return typeof id === 'string' && id.length > 0 && id.trim() === id ? id : '';
  }

  function renderRows(conversations) {
    return conversations
      .map(conv => {
        const names = getParticipantNames(conv.participants);
        const type = formatType(conv.type || '—');
        const lastMsg =
          (conv.lastMessage && (conv.lastMessage.content || conv.lastMessage.text)) || '—';
        const preview = escapeHtml(lastMsg.length > 80 ? `${lastMsg.substring(0, 80)}…` : lastMsg);
        const updated = formatDate(conv.updatedAt);
        const statusHtml = formatStatus(conv.displayStatus || conv.status);
        const id = escapeHtml(encodeURIComponent(conversationId(conv)));
        return `<tr class="admin-messenger-row">
        <td class="admin-messenger-cell admin-messenger-cell--participants" title="${names}">${names}</td>
        <td class="admin-messenger-cell"><span class="admin-messenger-type-badge">${type}</span></td>
        <td class="admin-messenger-cell admin-messenger-cell--preview" title="${preview}">${preview}</td>
        <td class="admin-messenger-cell admin-messenger-cell--meta">${updated}</td>
        <td class="admin-messenger-cell">${statusHtml}</td>
        <td class="admin-messenger-cell">
          ${
            id
              ? `<a href="/admin-messenger-view?conversation=${id}" target="_blank" rel="noopener"
                    class="admin-messenger-link">Open ↗</a>`
              : '—'
          }
        </td>
      </tr>`;
      })
      .join('');
  }

  function setPendingState(error = false) {
    confirmedPage = null;
    const summary = document.getElementById('resultsSummary');
    const tbody = document.getElementById('conversationsBody');
    document.getElementById('conversationsTable').setAttribute('aria-busy', String(!error));
    summary.textContent = error ? 'Conversations unavailable.' : 'Loading conversations…';
    tbody.innerHTML = error
      ? '<tr><td colspan="6" class="admin-messenger-state admin-messenger-state--error">Failed to load conversations. <button type="button" id="retryConversationsBtn" class="ef-cta btn btn-secondary">Retry</button></td></tr>'
      : '<tr><td colspan="6" class="admin-messenger-state admin-messenger-state--loading">Loading…</td></tr>';
    if (error) {
      document.getElementById('retryConversationsBtn').addEventListener('click', () => {
        summary.focus();
        fetchConversations();
      });
    }
    updatePagination(error ? 'Unavailable' : 'Loading…');
  }

  function validatePage(data) {
    if (
      data?.success !== true ||
      !Array.isArray(data.conversations) ||
      data.conversations.length > PAGE_SIZE ||
      !Number.isSafeInteger(data.total) ||
      data.total < 0
    ) {
      throw new Error('Incomplete conversation page');
    }
    const ids = data.conversations.map(conversationId);
    if (ids.some(id => !id) || new Set(ids).size !== ids.length) {
      throw new Error('Conversation identities could not be confirmed');
    }
    return data;
  }

  async function fetchConversations(allowReconcile = true) {
    const generation = ++requestGeneration;
    const page = currentPage;
    const search = currentSearch;
    const status = currentStatus;
    setPendingState();

    try {
      const params = new URLSearchParams({ limit: PAGE_SIZE, skip: page * PAGE_SIZE });
      if (search) {
        params.set('search', search);
      }
      if (status) {
        params.set('status', status);
      }
      const response = await AdminShared.api(
        `/api/v4/messenger/admin/conversations?${params.toString()}`
      );
      if (generation !== requestGeneration) {
        return;
      }
      const { total, conversations } = validatePage(response);
      const expected = Math.min(PAGE_SIZE, Math.max(0, total - page * PAGE_SIZE));
      if (conversations.length !== expected) {
        // The API's list and count are independent reads. Re-read an otherwise
        // valid disagreement once, without publishing either set of stale rows.
        // Share the same budget with clamping a now-absent final page.
        if (!allowReconcile) {
          throw new Error('Conversation count does not match page');
        }
        await fetchConversations(false);
        return;
      }
      const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      if (page >= totalPages && total > 0) {
        if (!allowReconcile) {
          throw new Error('Conversation page changed while loading');
        }
        currentPage = totalPages - 1;
        await fetchConversations(false);
        return;
      }
      if (total === 0) {
        currentPage = 0;
      }
      const tbody = document.getElementById('conversationsBody');
      const summary = document.getElementById('resultsSummary');
      const first = currentPage * PAGE_SIZE + 1;
      tbody.innerHTML =
        total === 0
          ? '<tr><td colspan="6" class="admin-messenger-state admin-messenger-state--empty">No conversations found.</td></tr>'
          : renderRows(conversations);
      summary.textContent =
        total === 0
          ? 'No conversations found.'
          : `Showing ${first}–${first + conversations.length - 1} of ${total} conversations`;
      document.getElementById('conversationsTable').setAttribute('aria-busy', 'false');
      confirmedPage = { page: currentPage, totalPages };
      updatePagination();
    } catch (err) {
      if (generation !== requestGeneration) {
        return;
      }
      AdminShared.debugError('Admin messenger: fetch failed', err);
      setPendingState(true);
    }
  }

  function updatePagination(message = '') {
    const pageInfo = document.getElementById('pageInfo');
    const prev = document.getElementById('prevPageBtn');
    const next = document.getElementById('nextPageBtn');
    pageInfo.textContent = confirmedPage
      ? `Page ${confirmedPage.page + 1} of ${confirmedPage.totalPages}`
      : message;
    prev.disabled = !confirmedPage || confirmedPage.page === 0;
    next.disabled = !confirmedPage || confirmedPage.page + 1 >= confirmedPage.totalPages;
  }

  function applySearch() {
    currentPage = 0;
    currentSearch = document.getElementById('messengerSearch').value.trim();
    currentStatus = document.getElementById('statusFilter').value;
    fetchConversations();
  }

  // Search remains available even while a previous query is in flight.
  document.getElementById('searchBtn').addEventListener('click', applySearch);
  document.getElementById('statusFilter').addEventListener('change', applySearch);
  document.getElementById('messengerSearch').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing && !e.defaultPrevented) {
      document.getElementById('searchBtn').click();
    }
  });

  document.getElementById('prevPageBtn').addEventListener('click', () => {
    if (confirmedPage && confirmedPage.page > 0) {
      currentPage = confirmedPage.page - 1;
      fetchConversations();
    }
  });

  document.getElementById('nextPageBtn').addEventListener('click', () => {
    if (confirmedPage && confirmedPage.page + 1 < confirmedPage.totalPages) {
      currentPage = confirmedPage.page + 1;
      fetchConversations();
    }
  });

  // The shared navbar calls this once, rather than also reloading the document.
  window.refreshDashboardData = () => fetchConversations();

  // Initial load – use readyState check since script is at bottom of body
  // (DOMContentLoaded may have already fired by the time this script runs)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => fetchConversations());
  } else {
    fetchConversations();
  }
})();
