'use strict';
(function () {
  const PAGE_SIZE = 100;
  let currentPage = 1;
  let totalEntries = 0;
  let allLogs = [];
  let listSequence = 0;
  let detailSequence = 0;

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

  async function loadAuditLogs() {
    const container = field('auditContainer');
    const requestId = ++listSequence;
    if (!datesAreInOrder()) {
      AdminShared.showToast('The "to" date is before the "from" date.', 'error');
      return;
    }
    try {
      const params = currentFilters();
      params.set('page', String(currentPage));
      params.set('limit', String(PAGE_SIZE));
      const data = await AdminShared.api(`/api/admin/audit-logs?${params.toString()}`);
      // Response is { logs: [...], count, total, page, limit }
      if (requestId !== listSequence) {
        return;
      }
      if (
        !Array.isArray(data.logs) ||
        !Number.isInteger(data.total) ||
        data.total < data.logs.length
      ) {
        throw new Error('Invalid audit response');
      }
      allLogs = data.logs;
      totalEntries = data.total;
      renderAuditLogs();
    } catch (error) {
      if (requestId !== listSequence) {
        return;
      }
      allLogs = [];
      totalEntries = 0;
      renderPager();
      console.error('Error loading audit logs:', error);
      container.innerHTML =
        '<div class="data-section"><p class="small" style="color:#dc2626;">Failed to load audit logs. Please try again.</p></div>';
    }
  }

  function renderPager() {
    const pager = field('auditPager');
    const count = field('auditCount');
    const first = totalEntries ? (currentPage - 1) * PAGE_SIZE + 1 : 0;
    const last = (currentPage - 1) * PAGE_SIZE + allLogs.length;
    if (count) {
      count.textContent = totalEntries
        ? `Showing ${first}–${last} of ${totalEntries} entries, newest first`
        : '';
    }
    if (pager) {
      pager.hidden = totalEntries <= PAGE_SIZE;
      field('auditPrev').disabled = currentPage <= 1;
      field('auditNext').disabled = last >= totalEntries;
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
    currentPage = 1;
    loadAuditLogs();
  }

  field('actionFilter')?.addEventListener('change', applyFilters);
  field('targetTypeFilter')?.addEventListener('change', applyFilters);
  field('actorFilter')?.addEventListener('change', applyFilters);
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

  // Export button: the file holds everything the current filters match, not just this page
  field('exportAuditBtn')?.addEventListener('click', async () => {
    if (!datesAreInOrder()) {
      AdminShared.showToast('The "to" date is before the "from" date.', 'error');
      return;
    }
    const params = currentFilters();
    params.set('format', 'csv');

    try {
      const response = await fetch(`/api/admin/audit/export?${params.toString()}`, {
        credentials: 'include',
      });

      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `audit-logs-${Date.now()}.csv`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        a.remove();
      } else {
        AdminShared.showToast('Failed to export audit logs', 'error');
      }
    } catch (error) {
      console.error('Export error:', error);
      AdminShared.showToast('Failed to export audit logs', 'error');
    }
  });

  // Initialize
  loadFilterOptions();
  loadAuditLogs();
})();
