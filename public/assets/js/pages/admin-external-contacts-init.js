/**
 * EventFlow Admin — External Contacts
 * Drives /admin-external-contacts — enquiries from VEXI, Chlo etc.
 */
'use strict';
(function () {
  function esc(str) {
    const d = document.createElement('div');
    d.textContent = String(str ?? '');
    return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function safeExternalHref(url) {
    try {
      const parsed = new URL(String(url || ''), window.location.origin);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '';
    } catch {
      return '';
    }
  }

  function fmtDate(dt) {
    if (!dt) {
      return '—';
    }
    try {
      return new Date(dt).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '—';
    }
  }

  const SOURCE_COLOURS = {
    vexi: { bg: '#eff6ff', color: '#1d4ed8', label: 'VEXI' },
    chlo: { bg: '#fdf4ff', color: '#7c3aed', label: 'Chlo' },
  };

  const STATUS_COLOURS = {
    new: { bg: '#fee2e2', color: '#991b1b', label: 'New' },
    in_review: { bg: '#fef3c7', color: '#92400e', label: 'In review' },
    replied: { bg: '#d1fae5', color: '#065f46', label: 'Replied' },
    archived: { bg: '#f0eee9', color: '#566176', label: 'Archived' },
  };

  function sourceBadge(source) {
    const c = SOURCE_COLOURS[source] || { bg: '#f0eee9', color: '#3d4955', label: esc(source) };
    return `<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.04em;background:${c.bg};color:${c.color};">From ${c.label}</span>`;
  }

  function statusBadge(status) {
    const c = STATUS_COLOURS[status] || {
      bg: '#f0eee9',
      color: '#3d4955',
      label: esc(status || 'Unknown'),
    };
    return `<span style="padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;background:${c.bg};color:${c.color};">${c.label}</span>`;
  }

  let currentPage = 1;
  const CONTACT_PAGE_SIZE = 50;
  let listSequence = 0;
  let activeList = null;
  let displayedKey = null;
  let pagerElement = null;
  let contactPager = {
    update() {
      /* replaced once the pager is created */
    },
  };
  let summaryData = null;
  let debounceTimer = null;
  let detailRequest = 0;
  let detailTrigger = null;
  const byId = id => document.getElementById(id);

  function closeDetail() {
    byId('ecDetailModal').hidden = true;
    document.body.style.overflow = '';
    detailRequest++;
    if (detailTrigger?.isConnected) {
      detailTrigger.focus();
    } else if (detailTrigger) {
      const replacement = Array.from(document.querySelectorAll('.ec-view-btn')).find(
        button => button.dataset.id === detailTrigger.dataset.id
      );
      (replacement || byId('ecSearch'))?.focus();
    }
    detailTrigger = null;
  }

  // ── Summary cards ──────────────────────────────────────────────────────────
  function renderSummaryCards(s) {
    const grid = byId('ecSummaryGrid');
    if (!grid || !s) {
      return;
    }
    const cards = [
      { value: s.new, label: 'New enquiries', accent: 'red', href: '?tab=external&status=new' },
      { value: s.vexi, label: 'From VEXI', accent: 'blue', href: '?tab=external&source=vexi' },
      { value: s.chlo, label: 'From Chlo', accent: 'purple', href: '?tab=external&source=chlo' },
      {
        value: s.archived,
        label: 'Archived',
        accent: 'grey',
        href: '?tab=external&status=archived',
      },
    ];
    grid.innerHTML = cards
      .map(
        c => `
      <a href="${c.href}" class="uc-summary-card uc-summary-card--${c.accent}" title="Filter">
        <div class="uc-summary-card__value">${c.value}</div>
        <div class="uc-summary-card__label">${c.label}</div>
      </a>`
      )
      .join('');
  }

  // ── Table rendering ────────────────────────────────────────────────────────
  function renderTable(contacts) {
    const tbody = byId('ecTableBody');
    if (!tbody) {
      return;
    }

    if (!contacts.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="uc-empty-cell">
        <div class="admin-empty-state"><p>No enquiries match the current filters.</p>
        <button type="button" class="btn btn-ghost btn-sm" id="ecEmptyClearBtn">Clear filters</button></div>
      </td></tr>`;
      const btn = byId('ecEmptyClearBtn');
      if (btn) {
        btn.addEventListener('click', clearFilters);
      }
      return;
    }

    tbody.innerHTML = contacts
      .map(c => {
        const preview = (c.subject || c.message || '').slice(0, 60);
        const label = `View enquiry from ${c.name || c.email || 'external contact'}${c.subject ? `: ${c.subject}` : ''}`;
        const statusLabel = STATUS_COLOURS[c.status]?.label || c.status || 'Unknown';
        return `<tr class="ec-contact-row">
        <td>${sourceBadge(c.source)}</td>
        <td class="uc-name-cell">
          <span class="uc-user-link">${esc(c.name || '—')}</span>
          <span class="uc-user-email">${esc(c.email || '')}</span>
          <span class="ec-mobile-status">Status: ${esc(statusLabel)}</span>
        </td>
        <td style="font-size:13px;color:#3d4955;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(preview)}">${esc(preview) || '—'}</td>
        <td>${statusBadge(c.status)}</td>
        <td class="uc-date-cell">${fmtDate(c.receivedAt || c.createdAt)}</td>
        <td class="uc-actions-cell">
          <button type="button" class="btn btn-ghost btn-xs ec-view-btn" data-id="${esc(c.id)}" aria-label="${esc(label)}">View</button>
        </td>
      </tr>`;
      })
      .join('');

    tbody.querySelectorAll('.ec-view-btn').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        openDetail(btn.dataset.id);
      });
    });

    tbody.querySelectorAll('.ec-contact-row').forEach(row => {
      row.addEventListener('click', () => {
        const button = row.querySelector('.ec-view-btn');
        button?.focus();
        button?.click();
      });
    });
  }

  // ── Filtering ──────────────────────────────────────────────────────────────
  function selectedFilters() {
    return {
      search: byId('ecSearch')?.value || '',
      source: byId('ecSourceFilter')?.value || '',
      status: byId('ecStatusFilter')?.value || '',
    };
  }

  function isFiltered(filters) {
    return Boolean(filters.search || filters.source || filters.status);
  }

  function listQuery(filters, page, size = CONTACT_PAGE_SIZE) {
    const params = new URLSearchParams({
      limit: String(size),
      skip: String((page - 1) * size),
    });
    for (const [key, value] of Object.entries(filters)) {
      if (value) {
        params.set(key, value);
      }
    }
    return params.toString();
  }

  function applyFilters(options) {
    if (!(options && options.keepPage === true)) {
      currentPage = 1;
    }
    return requestList(false);
  }

  function clearFilters() {
    ['ecSearch', 'ecSourceFilter', 'ecStatusFilter'].forEach(id => {
      const el = byId(id);
      if (el) {
        el.value = '';
      }
    });
    clearTimeout(debounceTimer);
    applyFilters();
  }

  // Apply URL params on load
  function applyUrlFilters() {
    const params = new URLSearchParams(window.location.search);
    const map = { source: 'ecSourceFilter', status: 'ecStatusFilter', id: null };
    Object.entries(map).forEach(([param, id]) => {
      if (!id) {
        return;
      }
      const val = params.get(param);
      const el = byId(id);
      if (val && el) {
        el.value = val;
      }
    });
    const idParam = params.get('id');
    if (idParam) {
      setTimeout(() => openDetail(idParam), 400);
    }
  }

  // ── Detail modal ───────────────────────────────────────────────────────────
  async function openDetail(id) {
    const modal = byId('ecDetailModal');
    const body = byId('ecDetailBody');
    if (!modal || !body) {
      return;
    }

    if (modal.hidden) {
      detailTrigger = document.activeElement;
    }
    const request = ++detailRequest;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    byId('ecCloseModal').focus();
    body.innerHTML = '<div class="skeleton" style="height:200px;border-radius:8px;"></div>';

    try {
      const data = await AdminShared.api(`/api/admin/external-contacts/${encodeURIComponent(id)}`);
      if (request !== detailRequest || modal.hidden) {
        return;
      }
      let contact = data.contact;
      if (!contact) {
        throw new Error('Not found');
      }

      const src = SOURCE_COLOURS[contact.source] || {
        bg: '#f0eee9',
        color: '#3d4955',
        label: esc(contact.source),
      };
      const pageHref = safeExternalHref(contact.pageUrl);

      body.innerHTML = `
        <!-- Source banner -->
        <div style="padding:12px 16px;background:${src.bg};border-radius:10px;margin-bottom:16px;display:flex;align-items:center;gap:8px;">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${src.color}" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          <strong style="color:${src.color};font-size:13px;">From ${src.label}</strong>
          <span style="margin-left:auto;font-size:12px;color:#566176;">${fmtDate(contact.receivedAt || contact.createdAt)}</span>
        </div>

        <!-- Details grid -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;margin-bottom:16px;">
          <div><div class="ud-info-label">Name</div><div class="ud-info-value">${esc(contact.name || '—')}</div></div>
          <div><div class="ud-info-label">Email</div><div class="ud-info-value"><a href="mailto:${esc(contact.email)}">${esc(contact.email || '—')}</a></div></div>
          ${contact.phone ? `<div><div class="ud-info-label">Phone</div><div class="ud-info-value">${esc(contact.phone)}</div></div>` : ''}
          ${contact.company ? `<div><div class="ud-info-label">Company</div><div class="ud-info-value">${esc(contact.company)}</div></div>` : ''}
          ${pageHref ? `<div style="grid-column:1/-1"><div class="ud-info-label">Page URL</div><div class="ud-info-value"><a href="${esc(pageHref)}" target="_blank" rel="noopener noreferrer">${esc(contact.pageUrl)}</a></div></div>` : ''}
        </div>

        ${contact.subject ? `<div style="margin-bottom:12px;"><div class="ud-info-label">Subject</div><div class="ud-info-value">${esc(contact.subject)}</div></div>` : ''}

        <!-- Message -->
        <div style="margin-bottom:16px;">
          <div class="ud-info-label">Message</div>
          <div style="background:#f7f6f3;border:1px solid #e8e5de;border-radius:8px;padding:12px 14px;font-size:13px;line-height:1.65;color:#17202f;white-space:pre-wrap;margin-top:4px;">${esc(contact.message || '')}</div>
        </div>

        <!-- Status + notes -->
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
          <label for="ecStatusSelect" style="font-size:13px;font-weight:600;">Status:</label>
          <select id="ecStatusSelect" class="uc-filter-select" style="font-size:13px;">
            <option value="new"       ${contact.status === 'new' ? 'selected' : ''}>New</option>
            <option value="in_review" ${contact.status === 'in_review' ? 'selected' : ''}>In review</option>
            <option value="replied"   ${contact.status === 'replied' ? 'selected' : ''}>Replied</option>
            <option value="archived"  ${contact.status === 'archived' ? 'selected' : ''}>Archived</option>
          </select>
          <button type="button" class="btn btn-primary btn-sm" id="ecSaveStatusBtn">Save status</button>
          <p id="ecStatusFeedback" role="status" class="small"></p>
        </div>

        ${contact.adminNotes ? `<div style="margin-bottom:12px;padding:10px 12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;font-size:13px;">${esc(contact.adminNotes)}</div>` : ''}
      `;

      // Status save: preserve the selected value on refusal, and use only a
      // confirmed server record to update the list.
      byId('ecSaveStatusBtn').addEventListener('click', async () => {
        const selector = byId('ecStatusSelect');
        const feedback = byId('ecStatusFeedback');
        const saveButton = byId('ecSaveStatusBtn');
        const newStatus = selector.value;
        saveButton.disabled = true;
        selector.disabled = true;
        try {
          const result = await AdminShared.api(
            `/api/admin/external-contacts/${encodeURIComponent(id)}`,
            'PATCH',
            {
              status: newStatus,
              expectedUpdatedAt: contact.updatedAt ?? null,
            }
          );
          if (!result.contact || result.contact.id !== id || result.contact.status !== newStatus) {
            throw new Error('Could not confirm saved status.');
          }
          applyStatusChange(id, result.contact.status);
          if (request !== detailRequest || modal.hidden) {
            return;
          }
          contact = result.contact;
          feedback.textContent = result.changed ? 'Status updated.' : 'Status unchanged.';
          AdminShared.showToast(feedback.textContent, result.changed ? 'success' : 'info');
        } catch (err) {
          if (request !== detailRequest || modal.hidden) {
            return;
          }
          feedback.textContent = err.message;
          AdminShared.showToast(`Failed: ${err.message}`, 'error');
          try {
            const fresh = await AdminShared.api(
              `/api/admin/external-contacts/${encodeURIComponent(id)}`
            );
            if (request !== detailRequest || modal.hidden) {
              return;
            }
            if (fresh.contact?.id === id) {
              contact = fresh.contact;
              applyStatusChange(id, contact.status);
              feedback.textContent += ` Current status: ${STATUS_COLOURS[contact.status]?.label || contact.status}. Review your selected status before retrying.`;
            }
          } catch {
            if (request === detailRequest) {
              feedback.textContent += ' Current status unavailable.';
            }
          }
        } finally {
          saveButton.disabled = false;
          selector.disabled = false;
        }
      });
    } catch (err) {
      if (request !== detailRequest || modal.hidden) {
        return;
      }
      body.innerHTML = `<p class="small">Failed to load: ${esc(err.message)}</p>`;
    }
  }

  // A confirmed status receipt updates the current view with one bounded page
  // refresh. Keep the executed mutation and modal draft/revision logic intact.
  function applyStatusChange() {
    loadData();
  }

  let started = false;

  // The number of new enquiries, on the tab itself
  function showTabBadge(count) {
    const badge = byId('externalContactsBadge');
    if (!badge) {
      return;
    }
    const waiting = typeof count === 'number' ? count : summaryData?.new;
    if (!Number.isSafeInteger(waiting) || waiting < 0) {
      badge.textContent = '!';
      badge.style.display = '';
      badge.title = 'Enquiry count unavailable';
      return;
    }
    badge.textContent = String(waiting);
    badge.removeAttribute('title');
    badge.style.display = waiting > 0 ? '' : 'none';
  }

  // Before the tab is opened nothing of ours is loaded, so the badge uses the count the navbar
  // already fetched for the menu; once the list loads, its own summary takes over.
  function showNavbarCount(pending) {
    if (!started && pending && typeof pending.externalContacts === 'number') {
      showTabBadge(pending.externalContacts);
    }
  }
  document.addEventListener('admin:pending-counts', event => showNavbarCount(event.detail));

  // ── Data loading ───────────────────────────────────────────────────────────
  function nonnegativeCount(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }

  function confirmedPage(data, page, size) {
    if (data?.ok !== true || !Array.isArray(data.items) || !nonnegativeCount(data.total)) {
      return false;
    }
    const expected = Math.min(size, Math.max(0, data.total - (page - 1) * size));
    const ids = data.items.map(row => row?.id);
    return (
      data.items.length === expected &&
      ids.every(id => typeof id === 'string' && id.trim()) &&
      new Set(ids).size === ids.length
    );
  }

  async function readPage(filters, page, size = CONTACT_PAGE_SIZE) {
    const data = await AdminShared.api(
      `/api/admin/external-contacts?${listQuery(filters, page, size)}`
    );
    if (!confirmedPage(data, page, size)) {
      throw new Error('Enquiries unavailable.');
    }
    return data;
  }

  function confirmedSummary(data) {
    const summary = data?.summary;
    const keys = ['total', 'new', 'in_review', 'replied', 'archived', 'vexi', 'chlo'];
    return summary &&
      summary.total === data.total &&
      keys.every(key => nonnegativeCount(summary[key]) && summary[key] <= data.total)
      ? summary
      : null;
  }

  function displaySummary(summary) {
    summaryData = summary;
    if (summaryData) {
      renderSummaryCards(summaryData);
    } else {
      byId('ecSummaryGrid').innerHTML = '<p role="status">Enquiry totals unavailable.</p>';
    }
    showTabBadge();
  }

  function displayLoading() {
    displayedKey = null;
    byId('ecFilterStatus').textContent = 'Loading…';
    byId('ecTableBody').innerHTML =
      '<tr><td colspan="6" class="uc-empty-cell">Loading enquiries…</td></tr>';
    if (pagerElement) {
      pagerElement.style.display = 'none';
    }
  }

  function displayFailure() {
    displayedKey = null;
    displaySummary(null);
    byId('ecFilterStatus').textContent = 'Unavailable';
    byId('ecTableBody').innerHTML =
      '<tr><td colspan="6" class="uc-empty-cell">Failed to load. Please refresh.</td></tr>';
    if (pagerElement) {
      pagerElement.style.display = 'none';
    }
    AdminShared.showToast('Failed to load external contacts.', 'error');
  }

  function drawPage(data, page, filters) {
    currentPage = page;
    displayedKey = listQuery(filters, page);
    const total = data.total;
    if (summaryData && total > summaryData.total) {
      displaySummary(null);
    }
    const noun = `enquir${total !== 1 ? 'ies' : 'y'}`;
    byId('ecFilterStatus').textContent =
      summaryData && total !== summaryData.total
        ? `${total} of ${summaryData.total}`
        : `${total} ${isFiltered(filters) ? 'matching ' : ''}${noun}`;
    renderTable(data.items);
    contactPager.update({ page, size: CONTACT_PAGE_SIZE, total, noun: 'enquiries' });
    if (pagerElement) {
      pagerElement.style.display = '';
    }
  }

  async function readCurrentPage(filters, page, token) {
    let data = await readPage(filters, page);
    if (token !== listSequence) {
      return null;
    }
    const clamped = AdminPager.range(page, CONTACT_PAGE_SIZE, data.total).page;
    if (clamped !== page) {
      // The list shrank since this page was selected; request the corrected
      // window once, without presenting its old empty page as no results.
      data = await readPage(filters, clamped);
      if (AdminPager.range(clamped, CONTACT_PAGE_SIZE, data.total).page !== clamped) {
        throw new Error('Enquiries changed. Please refresh.');
      }
    }
    return { data, page: clamped };
  }

  function readGlobalSummary(filters, refreshSummary) {
    if (!isFiltered(filters) || (!refreshSummary && summaryData)) {
      return null;
    }
    return readPage({}, 1, 1).catch(() => null);
  }

  function applyGlobalSummary(filters, summaryPending, pageData, globalData) {
    if (!isFiltered(filters)) {
      displaySummary(confirmedSummary(pageData));
    } else if (summaryPending) {
      displaySummary(confirmedSummary(globalData));
    }
  }

  async function loadList(filters, page, refreshSummary, token) {
    const summaryPending = readGlobalSummary(filters, refreshSummary);
    try {
      const result = await readCurrentPage(filters, page, token);
      if (!result) {
        return;
      }
      const global = summaryPending ? await summaryPending : null;
      if (token !== listSequence) {
        return;
      }
      applyGlobalSummary(filters, summaryPending, result.data, global);
      drawPage(result.data, result.page, filters);
    } catch {
      if (token === listSequence) {
        displayFailure();
      }
    }
  }

  function requestList(refreshSummary) {
    const filters = selectedFilters();
    const page = currentPage;
    const key = listQuery(filters, page);
    if (activeList?.key === key && (!refreshSummary || activeList.refreshSummary)) {
      return activeList.promise;
    }
    if (!refreshSummary && displayedKey === key) {
      return Promise.resolve();
    }
    const token = ++listSequence;
    if (refreshSummary) {
      summaryData = null;
      byId('ecSummaryGrid').innerHTML = '<p role="status">Checking enquiry totals…</p>';
      showTabBadge();
    }
    displayLoading();
    const promise = loadList(filters, page, refreshSummary, token).finally(() => {
      if (activeList?.token === token) {
        activeList = null;
      }
    });
    activeList = { key, token, refreshSummary, promise };
    return promise;
  }

  function loadData() {
    clearTimeout(debounceTimer);
    return requestList(true);
  }

  // ── Initialise ─────────────────────────────────────────────────────────────
  // These enquiries are the "External" tab of the Enquiries page (/admin-tickets?tab=external).
  // Nothing is loaded until that tab is first opened: the list and the detail share a limit of 50
  // requests every five minutes, so it should not be spent by people who only look at tickets.
  function start() {
    if (started) {
      return;
    }
    started = true;
    const tableWrapper = byId('ecTableBody').closest('table').parentElement;
    contactPager = AdminPager.mount({
      after: tableWrapper,
      onChange(page) {
        currentPage = page;
        applyFilters({ keepPage: true });
      },
    });
    pagerElement = tableWrapper.nextElementSibling;
    applyUrlFilters();

    byId('ecRefreshBtn') && byId('ecRefreshBtn').addEventListener('click', loadData);
    byId('ecClearFilters') && byId('ecClearFilters').addEventListener('click', clearFilters);
    byId('ecCloseModal')?.addEventListener('click', closeDetail);
    byId('ecModalBackdrop')?.addEventListener('click', closeDetail);

    document.addEventListener('keydown', e => {
      if (
        (e.key === 'Escape' || e.key === 'Esc') &&
        byId('ecDetailModal') &&
        !byId('ecDetailModal').hidden
      ) {
        closeDetail();
      }
      if (e.key === 'Tab' && !byId('ecDetailModal').hidden) {
        const controls = [
          ...byId('ecDetailModal').querySelectorAll(
            'button:not([disabled]), select:not([disabled]), a[href]'
          ),
        ];
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    ['ecSearch', 'ecSourceFilter', 'ecStatusFilter'].forEach(id => {
      const el = byId(id);
      if (!el) {
        return;
      }
      const change = () => {
        clearTimeout(debounceTimer);
        applyFilters();
      };
      if (id === 'ecSearch') {
        el.addEventListener('input', () => {
          clearTimeout(debounceTimer);
          // Invalidate a prior in-flight search immediately, including the
          // debounce gap before the next server-filtered page is requested.
          listSequence++;
          activeList = null;
          currentPage = 1;
          displayLoading();
          debounceTimer = setTimeout(change, 250);
        });
      }
      el.addEventListener('change', change);
    });

    loadData();
  }

  showNavbarCount(window.AdminPendingCounts);
  window.AdminExternalContacts = { start };
})();
