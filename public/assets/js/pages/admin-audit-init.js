'use strict';
(function () {
  const PAGE_SIZE = 100;
  let currentPage = 1;
  let totalEntries = 0;
  let allLogs = [];
  let listSequence = 0;
  let detailSequence = 0;
  let confirmedFilters = null;
  let exportPending = false;
  let filterTimer = null;
  let filterVersion = 0;

  const field = elementId => document.getElementById(elementId);

  // "partner_credits_adjusted" → "Partner credits adjusted"
  function labelFor(value) {
    const text = String(value || '')
      .replace(/_/g, ' ')
      .toLowerCase();
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  // Short, readable summary of what an entry recorded (reason, amounts, from → to, ...)
  function summarise(details) {
    if (!details || typeof details !== 'object') {
      return '';
    }
    const parts = Object.entries(details)
      .filter(([, value]) => value !== null && value !== undefined && value !== '')
      .map(([key, value]) => {
        const shown = typeof value === 'object' ? JSON.stringify(value) : String(value);
        return `${labelFor(key.replace(/([a-z])([A-Z])/g, '$1 $2'))}: ${shown}`;
      });
    const text = parts.join(' · ');
    return text.length > 160 ? `${text.slice(0, 157)}…` : text;
  }

  function fillSelect(select, values, selected) {
    if (!select) {
      return;
    }
    const first = select.options[0];
    select.innerHTML = '';
    select.appendChild(first);
    for (const value of values) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = labelFor(value);
      select.appendChild(option);
    }
    select.value = values.includes(selected) ? selected : '';
  }

  function fillActors(actors) {
    const select = field('actorFilter');
    const chosen = select.value;
    const first = select.options[0];
    select.replaceChildren(first);
    for (const actor of actors) {
      const option = document.createElement('option');
      option.value = actor.key;
      const duplicateEmail =
        actor.email &&
        actors.filter(item => item.email?.toLowerCase() === actor.email.toLowerCase()).length > 1;
      option.textContent = actor.email
        ? actor.id
          ? duplicateEmail
            ? `${actor.email} · ${actor.id}`
            : actor.email
          : `${actor.email} (by email)`
        : actor.id;
      select.append(option);
    }
    select.value = actors.some(actor => actor.key === chosen) ? chosen : '';
  }

  // The lists come from the server, so every action the system can record is offered
  async function loadFilterOptions() {
    try {
      const options = await AdminShared.api('/api/admin/audit-logs/filters');
      fillSelect(field('actionFilter'), options.actions || [], field('actionFilter')?.value);
      fillSelect(
        field('targetTypeFilter'),
        options.targetTypes || [],
        field('targetTypeFilter')?.value
      );
      fillActors(options.actors || []);
    } catch (error) {
      console.error('Error loading audit filters:', error);
    }
  }

  // Filters shared by the list and the export. Dates are plain days: the server treats the
  // "to" day as included.
  function currentFilters() {
    const params = new URLSearchParams();
    const action = field('actionFilter')?.value;
    const targetType = field('targetTypeFilter')?.value;
    const actor = field('actorFilter')?.value;
    const targetId = field('targetIdFilter')?.value.trim();
    if (actor?.startsWith('id:')) {
      params.set('adminId', actor.slice(3));
    }
    if (actor?.startsWith('email:')) {
      params.set('adminEmail', actor.slice(6));
    }
    if (targetId) {
      params.set('targetId', targetId);
    }
    const startDate = field('startDateFilter')?.value;
    const endDate = field('endDateFilter')?.value;
    if (action) {
      params.set('action', action);
    }
    if (targetType) {
      params.set('targetType', targetType);
    }
    if (startDate) {
      params.set('startDate', startDate);
    }
    if (endDate) {
      params.set('endDate', endDate);
    }
    return params;
  }

  function datesAreInOrder() {
    const startDate = field('startDateFilter')?.value;
    const endDate = field('endDateFilter')?.value;
    return !startDate || !endDate || startDate <= endDate;
  }

  function updateExportState() {
    const button = field('exportAuditBtn');
    if (button) {
      button.disabled =
        exportPending ||
        confirmedFilters === null ||
        totalEntries === 0 ||
        currentFilters().toString() !== confirmedFilters;
      button.setAttribute('aria-busy', String(exportPending));
    }
  }

  function invalidateAuditList(message) {
    confirmedFilters = null;
    allLogs = [];
    totalEntries = 0;
    field('auditCount').textContent = message;
    renderPager();
    updateExportState();
  }

  function showAuditListError(message) {
    invalidateAuditList(message);
    const container = field('auditContainer');
    container.innerHTML =
      '<div class="data-section"><p class="small">Audit entries unavailable. <button type="button" id="auditRetryList" class="ef-cta btn btn-secondary">Retry</button></p></div>';
    field('auditRetryList')?.addEventListener('click', () => loadAuditLogs());
  }

  function auditFilterKey(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
  }

  function matchesAuditIdentity(row, filters) {
    return (
      (!filters.has('adminId') || String(row.adminId ?? '') === filters.get('adminId')) &&
      (!filters.has('adminEmail') ||
        auditFilterKey(row.adminEmail) === auditFilterKey(filters.get('adminEmail'))) &&
      (!filters.has('action') ||
        auditFilterKey(row.action) === auditFilterKey(filters.get('action'))) &&
      (!filters.has('targetType') ||
        filters
          .get('targetType')
          .split(',')
          .map(auditFilterKey)
          .includes(auditFilterKey(row.targetType))) &&
      (!filters.has('targetId') || String(row.targetId ?? '') === filters.get('targetId'))
    );
  }

  function matchesAuditDates(row, filters) {
    const time = Date.parse(row.timestamp);
    if (
      filters.has('startDate') &&
      !(time >= Date.parse(`${filters.get('startDate')}T00:00:00.000Z`))
    ) {
      return false;
    }
    if (
      filters.has('endDate') &&
      !(time <= Date.parse(`${filters.get('endDate')}T23:59:59.999Z`))
    ) {
      return false;
    }
    return true;
  }

  function auditRowOrder(row) {
    const parsed = Date.parse(row.timestamp);
    return Number.isFinite(parsed) ? parsed : -Infinity;
  }

  function hasAuditOrder(rows) {
    return rows.every((row, index) => {
      if (index === 0) {
        return true;
      }
      const prior = rows[index - 1];
      const previousTime = auditRowOrder(prior);
      const currentTime = auditRowOrder(row);
      return (
        previousTime > currentTime ||
        (previousTime === currentTime &&
          String(prior.id ?? '').localeCompare(String(row.id ?? '')) <= 0)
      );
    });
  }

  function validateAuditPage(data, page, filters) {
    if (
      !Array.isArray(data?.logs) ||
      !Number.isSafeInteger(data.total) ||
      data.total < 0 ||
      data.page !== page ||
      data.limit !== PAGE_SIZE ||
      data.count !== data.logs.length
    ) {
      throw new Error('Invalid audit page');
    }
    const expected = Math.min(PAGE_SIZE, Math.max(0, data.total - (page - 1) * PAGE_SIZE));
    if (
      data.logs.length !== expected ||
      data.logs.some(
        row =>
          !row ||
          typeof row !== 'object' ||
          !matchesAuditIdentity(row, filters) ||
          !matchesAuditDates(row, filters)
      ) ||
      !hasAuditOrder(data.logs)
    ) {
      throw new Error('Audit page could not be confirmed');
    }
  }

  async function loadAuditLogs({ allowClamp = true } = {}) {
    const container = field('auditContainer');
    const requestId = ++listSequence;
    const filters = currentFilters();
    const filterKey = filters.toString();
    const requestedPage = currentPage;
    invalidateAuditList('Loading audit entries…');
    container.innerHTML = '<p class="small">Loading audit logs…</p>';
    if (!datesAreInOrder()) {
      invalidateAuditList('The "to" date is before the "from" date.');
      container.textContent = 'Choose a valid date range.';
      AdminShared.showToast('The "to" date is before the "from" date.', 'error');
      return;
    }
    try {
      const params = new URLSearchParams(filters);
      params.set('page', String(requestedPage));
      params.set('limit', String(PAGE_SIZE));
      const data = await AdminShared.api(`/api/admin/audit-logs?${params.toString()}`);
      if (requestId !== listSequence || currentFilters().toString() !== filterKey) {
        return;
      }
      validateAuditPage(data, requestedPage, filters);
      const lastPage = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
      if (requestedPage > lastPage) {
        if (!allowClamp) {
          throw new Error('Audit entries changed during paging');
        }
        currentPage = lastPage;
        await loadAuditLogs({ allowClamp: false });
        return;
      }
      allLogs = data.logs;
      totalEntries = data.total;
      currentPage = requestedPage;
      confirmedFilters = filterKey;
      renderAuditLogs();
      updateExportState();
    } catch (error) {
      if (requestId !== listSequence) {
        return;
      }
      console.error('Error loading audit logs:', error);
      showAuditListError('Audit entries unavailable.');
    }
  }

  function renderPager() {
    const pager = field('auditPager');
    const count = field('auditCount');
    const first = totalEntries ? (currentPage - 1) * PAGE_SIZE + 1 : 0;
    const last = (currentPage - 1) * PAGE_SIZE + allLogs.length;
    if (count && confirmedFilters !== null) {
      count.textContent = totalEntries
        ? `Showing ${first}–${last} of ${totalEntries} entries, newest first`
        : '0 matching entries';
    }
    if (pager) {
      pager.hidden = confirmedFilters === null || totalEntries <= PAGE_SIZE;
      pager.style.display = pager.hidden ? 'none' : '';
      field('auditPrev').disabled = confirmedFilters === null || currentPage <= 1;
      field('auditNext').disabled = confirmedFilters === null || last >= totalEntries;
    }
  }

  function actorLabel(log) {
    return log.adminEmail || log.adminId || 'Not recorded';
  }

  function statusLabel(log) {
    return log.statusFrom && log.statusTo
      ? `${labelFor(log.statusFrom)} → ${labelFor(log.statusTo)}`
      : labelFor(log.status || log.statusTo);
  }

  function appendDetail(body, label, value) {
    if (!value) {
      return;
    }
    const block = document.createElement('div');
    block.className = 'audit-case-field';
    const heading = document.createElement('strong');
    heading.textContent = label;
    const content = document.createElement('p');
    content.textContent = value;
    block.append(heading, content);
    body.append(block);
  }

  async function openAuditDetail(log) {
    const dialog = field('auditDetailDialog');
    const body = field('auditDetailBody');
    const requestId = ++detailSequence;
    body.textContent = 'Loading audit entry…';
    dialog.showModal();
    try {
      const data = await AdminShared.api(`/api/admin/audit-logs/${encodeURIComponent(log.id)}`);
      if (!dialog.open || requestId !== detailSequence) {
        return;
      }
      const entry = data?.entry;
      if (!entry || String(entry.id) !== String(log.id) || !Array.isArray(entry.reasons)) {
        throw new Error('Audit detail did not match this entry');
      }
      body.replaceChildren();
      appendDetail(body, 'Actor', actorLabel(entry));
      appendDetail(body, 'Action', labelFor(entry.action));
      appendDetail(
        body,
        'Target',
        [labelFor(entry.targetType), entry.targetId].filter(Boolean).join(' · ')
      );
      appendDetail(body, 'Status', statusLabel(entry));
      if (
        String(entry.action).toLowerCase() === 'partner_credits_adjusted' &&
        String(entry.targetType).toLowerCase() === 'partner'
      ) {
        for (const [key, label] of [
          ['amount', 'Credit adjustment'],
          ['balanceBefore', 'Balance before'],
          ['balanceAfter', 'Balance after'],
        ]) {
          const value = entry.details?.[key];
          if (typeof value === 'number' && Number.isFinite(value)) {
            appendDetail(body, label, `${value.toLocaleString('en-GB')} points`);
          }
        }
      }
      appendDetail(
        body,
        'Time',
        entry.timestamp ? AdminShared.formatDate(entry.timestamp) : 'Not recorded'
      );
      for (const reason of entry.reasons) {
        if (typeof reason.label === 'string' && typeof reason.text === 'string') {
          appendDetail(body, reason.label, reason.text);
        }
      }
      if (!entry.reasons.length) {
        appendDetail(body, 'Reason', 'Not recorded');
      }
    } catch (error) {
      if (dialog.open && requestId === detailSequence) {
        body.textContent = 'Could not load this audit entry. Close and try again.';
      }
    }
  }
  field('auditDetailClose')?.addEventListener('click', () => field('auditDetailDialog').close());
  field('auditDetailDialog')?.addEventListener('close', () => {
    detailSequence += 1;
    field('auditDetailBody').replaceChildren();
  });

  function renderAuditLogs() {
    const container = field('auditContainer');
    if (!container) {
      return;
    }
    renderPager();

    if (!allLogs.length) {
      container.innerHTML = `
        <div class="text-center-pad">
          <h3 class="h3-mb-05">No audit logs found</h3>
          <p style="color:#566176;">Audit logs will appear here as admins perform actions.</p>
        </div>
      `;
      return;
    }

    let html =
      '<div class="table-wrapper audit-table-wrap"><table class="audit-table"><thead><tr><th>Actor</th><th>Action</th><th>Target</th><th>Target ID</th><th>Details</th><th>Timestamp</th></tr></thead><tbody>';

    allLogs.forEach((log, index) => {
      const timestamp = log.timestamp ? AdminShared.formatDate(log.timestamp) : 'Not recorded';
      const targetClass = String(log.targetType || 'unknown').replace(/[^a-z0-9_-]/gi, '');
      const status = statusLabel(log);
      const details = Object.fromEntries(
        Object.entries(log.details || {}).filter(
          ([key]) =>
            !status ||
            ![
              'status',
              'statusFrom',
              'statusTo',
              'outcome',
              'previousStatus',
              'newStatus',
              'state',
            ].includes(key)
        )
      );
      html += `
        <tr>
          <td>${AdminShared.escapeHtml(actorLabel(log))}${log.actorRole ? `<div class="small">${AdminShared.escapeHtml(labelFor(log.actorRole))}</div>` : ''}</td>
          <td><span class="badge">${AdminShared.escapeHtml(labelFor(log.action) || 'Not recorded')}</span></td>
          <td><span class="badge badge-${targetClass}">${AdminShared.escapeHtml(labelFor(log.targetType || 'unknown'))}</span></td>
          <td class="small audit-target-id">${AdminShared.escapeHtml(log.targetId || 'Not recorded')}</td>
          <td class="small audit-summary">
            ${status ? `<div><strong>${AdminShared.escapeHtml(status)}</strong></div>` : ''}
            ${AdminShared.escapeHtml(summarise(details))}
            ${log.hasReason && log.id !== null && log.id !== undefined ? `<button class="ef-cta btn btn-secondary audit-reason-button" type="button" data-audit-index="${index}" aria-label="View reason for ${AdminShared.escapeHtml(labelFor(log.action))}">View reason</button>` : ''}
          </td>
          <td class="small">${AdminShared.escapeHtml(timestamp)}</td>
        </tr>
      `;
    });

    html += '</tbody></table></div>';
    container.innerHTML = html;
    container.querySelectorAll('[data-audit-index]').forEach(button => {
      button.addEventListener('click', () => {
        const log = allLogs[Number(button.dataset.auditIndex)];
        if (log) {
          openAuditDetail(log);
        }
      });
    });
  }

  // Changing a filter starts again from the newest entries
  function applyFilters() {
    clearTimeout(filterTimer);
    filterVersion += 1;
    if (!exportPending) {
      field('auditExportStatus').textContent = '';
    }
    currentPage = 1;
    loadAuditLogs();
  }

  field('actionFilter')?.addEventListener('change', applyFilters);
  field('targetTypeFilter')?.addEventListener('change', applyFilters);
  field('actorFilter')?.addEventListener('change', applyFilters);
  field('targetIdFilter')?.addEventListener('input', () => {
    clearTimeout(filterTimer);
    filterVersion += 1;
    if (!exportPending) {
      field('auditExportStatus').textContent = '';
    }
    listSequence += 1;
    invalidateAuditList('Filters changed. Loading audit entries…');
    field('auditContainer').textContent = 'Loading audit logs…';
    filterTimer = setTimeout(applyFilters, 250);
  });
  field('targetIdFilter')?.addEventListener('change', applyFilters);
  field('startDateFilter')?.addEventListener('change', applyFilters);
  field('endDateFilter')?.addEventListener('change', applyFilters);

  field('auditPrev')?.addEventListener('click', () => {
    currentPage = Math.max(1, currentPage - 1);
    loadAuditLogs();
  });
  field('auditNext')?.addEventListener('click', () => {
    currentPage += 1;
    loadAuditLogs();
  });

  // Clear filters
  field('clearFilters')?.addEventListener('click', () => {
    field('actionFilter').value = '';
    field('targetTypeFilter').value = '';
    field('actorFilter').value = '';
    field('targetIdFilter').value = '';
    field('startDateFilter').value = '';
    field('endDateFilter').value = '';
    applyFilters();
  });

  // Back button
  field('backToDashboard')?.addEventListener('click', () => {
    window.location.href = '/admin';
  });

  // All matches for the confirmed filter scope, not merely the displayed page.
  async function exportAuditLogs() {
    if (
      exportPending ||
      confirmedFilters === null ||
      totalEntries === 0 ||
      currentFilters().toString() !== confirmedFilters
    ) {
      return;
    }
    const requestedFilters = confirmedFilters;
    const requestedFilterVersion = filterVersion;
    const params = new URLSearchParams(requestedFilters);
    params.set('format', 'csv');
    const status = field('auditExportStatus');
    exportPending = true;
    updateExportState();
    status.textContent = 'Preparing CSV…';
    try {
      const url = `/api/admin/audit/export?${params.toString()}`;
      const options = { credentials: 'include', headers: { Accept: 'text/csv' } };
      const response = AdminShared.fetchWithTimeout
        ? await AdminShared.fetchWithTimeout(url, options, 20000)
        : await fetch(url, options);
      if (
        !response.ok ||
        !/^text\/csv(?:\s*;|$)/i.test(response.headers.get('content-type') || '') ||
        !/^attachment(?:\s*;|$)/i.test(response.headers.get('content-disposition') || '')
      ) {
        throw new Error('Unconfirmed CSV response');
      }
      const blob = await response.blob();
      if (!blob.size) {
        throw new Error('Empty CSV response');
      }
      if (
        requestedFilterVersion !== filterVersion ||
        currentFilters().toString() !== requestedFilters
      ) {
        status.textContent = 'Filters changed before download. No file opened.';
        return;
      }
      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = `audit-logs-${Date.now()}.csv`;
      link.hidden = true;
      try {
        document.body.appendChild(link);
        link.click();
      } finally {
        link.remove();
        setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1000);
      }
      status.textContent = 'Matching entries CSV download started.';
    } catch (error) {
      console.error('Export error:', error);
      status.textContent = 'Could not start the audit CSV download.';
      AdminShared.showToast('Failed to export audit logs', 'error');
    } finally {
      exportPending = false;
      updateExportState();
    }
  }
  field('exportAuditBtn')?.addEventListener('click', exportAuditLogs);

  // Initialize
  loadFilterOptions();
  loadAuditLogs();
})();
