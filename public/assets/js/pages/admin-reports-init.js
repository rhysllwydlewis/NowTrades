'use strict';
(function () {
  // The API returns 20 reports per page unless asked otherwise, so ask for 100 at a time and
  // keep fetching until every page is loaded (MAX_PAGES stops a runaway loop).
  const PAGE_SIZE = 100;
  const MAX_PAGES = 50;
  let allReports = [];
  let totalReports = 0;
  let loadGeneration = 0;
  let rowsReady = false;
  const openStatuses = new Set(['pending', 'reviewing', 'open']);
  const failedDrafts = new Map();
  const draftOwners = new Map();

  function isOpenReport(report) {
    return report && openStatuses.has(report.status);
  }

  function reviewedVersion(report) {
    return { expectedStatus: report.status, expectedUpdatedAt: report.updatedAt ?? null };
  }

  function requireDecisionReceipt(data, id, status, resolution, previous) {
    const report = data?.report;
    const revision = typeof report?.updatedAt === 'string' ? Date.parse(report.updatedAt) : NaN;
    if (report?.id !== id || report.status !== status || report.resolution !== resolution ||
        !Number.isFinite(revision) || (previous !== null && revision <= Date.parse(previous))) {
      throw new Error('Report decision was not confirmed.');
    }
    return report;
  }

  async function fetchAllReports() {
    const items = [];
    let total = 0;
    let totalPages = 1;
    for (let page = 1; page <= totalPages && page <= MAX_PAGES; page++) {
      const data = await AdminShared.api(`/api/admin/reports?perPage=${PAGE_SIZE}&page=${page}`);
      items.push(...(data.items || []));
      total = data.pagination?.total ?? items.length;
      totalPages = data.pagination?.totalPages || 1;
    }
    return { items, total };
  }

  async function loadReports() {
    const generation = ++loadGeneration;
    rowsReady = false;
    allReports = [];
    totalReports = 0;
    document.getElementById('reportsContainer').textContent = 'Loading reports…';
    try {
      const { items, total } = await fetchAllReports();
      if (generation !== loadGeneration) {
        return;
      }
      allReports = items;
      totalReports = total;
      rowsReady = true;
      renderReports();
    } catch (error) {
      if (generation !== loadGeneration) {
        return;
      }
      console.error('Error loading reports:', error);
      document.getElementById('reportsContainer').innerHTML =
        '<div class="data-section"><p class="small" style="color:#dc2626;">Failed to load reports. Please try again.</p></div>';
    }
  }

  function buildResolutionInfo(report) {
    if (report.status !== 'resolved' && report.status !== 'dismissed') {
      return '<span class="small">—</span>';
    }
    return `<div class="small" style="color:#566176;margin-top:0.25rem;">
      ${report.resolvedBy ? `By: ${AdminShared.escapeHtml(report.resolvedBy)}<br>` : ''}
      ${report.resolvedAt ? `At: ${AdminShared.formatDate(report.resolvedAt)}<br>` : ''}
      ${report.resolution ? `Case resolution: ${AdminShared.escapeHtml(report.resolution)}<br>` : ''}

    </div>`;
  }

  function renderReports() {
    const container = document.getElementById('reportsContainer');
    if (!container || !rowsReady) {
      return;
    }

    const statusFilter = document.getElementById('statusFilter')?.value || '';
    const typeFilter = document.getElementById('typeFilter')?.value || '';

    const filtered = allReports.filter(report => {
      if (statusFilter && report.status !== statusFilter) {
        return false;
      }
      if (typeFilter && report.type !== typeFilter) {
        return false;
      }
      return true;
    });

    if (!filtered.length) {
      container.innerHTML = `
        <div class="text-center-pad">
          <h3 class="h3-mb-05">No reports found</h3>
          <p style="color:#566176;">
            ${allReports.length === 0 ? 'Content reports will appear here when users flag content.' : 'No reports match your filters.'}
          </p>
        </div>`;
      return;
    }

    const countNote =
      totalReports > allReports.length
        ? `Showing ${filtered.length} of the newest ${allReports.length} reports (${totalReports} in total)`
        : `Showing ${filtered.length} of ${allReports.length} report${allReports.length === 1 ? '' : 's'}`;
    let html = `<p class="small" style="color:#566176;margin:0 0 0.5rem;">${countNote}</p>`;
    html +=
      '<div class="table-wrapper table-wrapper--sticky-actions"><table><thead><tr><th>Type</th><th>Reason</th><th>Reported By</th><th>Status</th><th>Date</th><th>Case resolution</th><th>Actions</th></tr></thead><tbody>';

    filtered.forEach(report => {
      const createdAt = AdminShared.formatDate(report.createdAt);
      const resolutionInfo = buildResolutionInfo(report);

      html += `
        <tr>
          <td><span class="badge">${AdminShared.escapeHtml(report.type || 'unknown')}</span></td>
          <td class="col-wrap">
            <div>${AdminShared.escapeHtml(report.reason || 'No reason')}</div>

          </td>
          <td class="col-wrap">${AdminShared.escapeHtml(report.reportedBy || 'Unknown')}</td>
          <td><span class="badge badge-${report.status || 'pending'}">${report.status || 'pending'}</span></td>
          <td class="small" style="white-space:nowrap;">${createdAt}</td>
          <td class="small">${resolutionInfo}</td>
          <td>
            <button class="ef-cta btn-sm btn-secondary" data-action="view-report" data-id="${report.id}">View case</button>
            ${
              isOpenReport(report)
                ? `<button class="ef-cta btn-sm btn-success" data-action="resolve" data-id="${report.id}">Resolve</button>
                 <button class="ef-cta btn-sm btn-quiet" data-action="dismiss" data-id="${report.id}">Dismiss</button>`
                : '<span class="small">—</span>'
            }
          </td>
        </tr>`;
    });

    html += '</tbody></table></div>';
    container.innerHTML = html;
  }

  function recordedActionLabel(action) {
    if (typeof action !== 'string' || !action.trim()) {
      return 'No action record available';
    }
    const labels = new Map([
      ['no_action', 'No action (recorded decision)'],
      ['content_removed', 'Content removal recorded'],
      ['user_warned', 'User warning recorded'],
      ['user_suspended', 'User suspension recorded'],
    ]);
    return labels.get(action) || `Other recorded action: ${action}`;
  }

  async function showReportCase(reportId) {
    const modal = document.createElement('div');
    modal.className = 'modal-overlay active';
    modal.style.cssText =
      'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;z-index:9999;padding:8px;box-sizing:border-box;';
    modal.innerHTML = `
      <div class="modal modal-medium" style="max-height:calc(100dvh - 16px);overflow:auto;min-width:0;width:min(600px,100%);">
        <h3 id="reportCaseTitle">Report case</h3>
        <div id="reportCaseBody" role="status" class="small">Loading case…</div>
        <button type="button" class="ef-cta btn btn-secondary" id="closeReportCase">Close</button>
      </div>
    `;
    document.body.appendChild(modal);
    window.EFModalA11y?.enhance(modal, { labelledBy: 'reportCaseTitle' });
    modal.querySelector('#closeReportCase').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', event => {
      if (event.target === modal) {
        modal.remove();
      }
    });
    const body = modal.querySelector('#reportCaseBody');
    try {
      const data = await AdminShared.api(`/api/admin/reports/${encodeURIComponent(reportId)}`);
      if (!data.report || data.report.id !== reportId) {
        throw new Error('Report case unavailable.');
      }
      if (!modal.isConnected) {
        return;
      }
      const report = data.report;
      const evidence = report.targetData || {};
      const hasRecordedDecision = ['resolved', 'dismissed'].includes(report.status) || Boolean(report.action);
      const fields = [
        ['Case', report.id],
        ['Type', report.type],
        ['Reason', report.reason],
        ['Status', report.status],
        ['Reporter reference', report.reportedBy],
        ['Reporter email', report.reporterEmail],
        ['Target reference', report.targetId],
        ['Name', evidence.name],
        ['Category', evidence.category],
        ['Description excerpt', evidence.description],
        ['Role', evidence.role],
        ['Supplier reference', evidence.supplierId],
        ['Author reference', evidence.authorId],
        ['Sender reference', evidence.senderId],
        ['Conversation reference', evidence.conversationId],
        ['Rating', evidence.rating],
        ['Review title', evidence.title],
        ['Review excerpt', evidence.text],
        ['Message type', evidence.messageType],
        ['Attachment count', evidence.attachmentCount],
        ['Photo reference', evidence.photoId],
        ['Photo caption', evidence.caption],
        ['Historical message excerpt', report.historicalMessageExcerpt],
        ['Current message excerpt', report.currentMessageExcerpt],
        [
          'Current message evidence',
          report.currentMessageStatus === 'not_found'
            ? 'Original message no longer available'
            : report.currentMessageStatus === 'unavailable'
              ? 'Current message unavailable'
              : report.currentMessageStatus,
        ],
        ['Report details', report.details],
        ['Case resolution', report.resolution],
        ...(
          hasRecordedDecision
            ? [
                ['Recorded action', recordedActionLabel(report.action)],
                ['Moderation performed', 'Not confirmed by this report record'],
                ['Verified resulting state', 'Not verified by this report record'],
              ]
            : []
        ),
        ['Resolution notes', report.resolutionNotes],
      ].filter(
        ([, value]) => (typeof value === 'string' && value.trim()) || typeof value === 'number'
      );
      body.innerHTML = `<dl>${fields.map(([label, value]) => `<div style="margin-bottom:0.5rem;overflow-wrap:anywhere;"><dt><strong>${AdminShared.escapeHtml(label)}</strong></dt><dd style="white-space:pre-wrap;margin:0;">${AdminShared.escapeHtml(String(value))}</dd></div>`).join('')}</dl>`;
    } catch (error) {
      if (modal.isConnected) {
        body.textContent = error.message || 'Report case unavailable.';
      }
    }
  }

  function showResolveModal(reportId, reviewed) {
    const version = reviewedVersion(reviewed);
    const owner = Symbol('report draft');
    draftOwners.set(reportId, owner);
    const restoredDraft = failedDrafts.get(reportId);
    let preserveDraft = Boolean(restoredDraft);
    const modal = document.createElement('div');
    modal.className = 'modal-overlay active admin-case-overlay';
    modal.innerHTML = `
      <div class="modal admin-case-form-panel">
        <div class="admin-case-header">
          <h3 id="resolveDialogTitle">Resolve Report</h3>
          <button type="button" class="ef-cta modal-close" id="closeResolve" aria-label="Close resolve report">&times;</button>
        </div>
        <form id="resolveForm" action="#">
          <div class="form-row">
            <label for="resolveResolution">Resolution</label>
            <select id="resolveResolution">
              <option value="valid">Valid — content violates policy</option>
              <option value="invalid">Invalid — report is unfounded</option>
              <option value="duplicate">Duplicate — already reported</option>
            </select>
          </div>
          <div class="form-row">
            <label for="resolveAction">Record action</label>
            <select id="resolveAction" aria-describedby="resolveActionHelp">
              <option value="no_action">No action (record only)</option>
              <option value="content_removed">Content removal (record only)</option>
              <option value="user_warned">User warning (record only)</option>
              <option value="user_suspended">User suspension (record only)</option>
            </select>
            <p class="small" id="resolveActionHelp">This form records a decision only. It does not remove content, warn or suspend users.</p>
          </div>
          <div class="form-row">
            <label for="resolveNotes">Notes (optional)</label>
            <textarea id="resolveNotes" rows="3" placeholder="Any additional notes for audit trail..."></textarea>
          </div>
          <p class="small" id="resolveDecisionStatus" role="status" aria-live="polite"></p>
          <div class="action-buttons">
            <button type="submit" class="ef-cta btn btn-success">Save report decision</button>
            <button type="button" class="ef-cta btn btn-secondary" id="cancelResolve">Cancel</button>
          </div>
        </form>
      </div>`;
    document.body.appendChild(modal);
    window.EFModalA11y?.enhance(modal, {
      labelledBy: 'resolveDialogTitle',
      containFocus: true,
      restoreFocus: () => {
        const buttons = Array.from(document.querySelectorAll('#reportsContainer button[data-id]'));
        return (
          buttons.find(
            button => button.dataset.id === reportId && button.dataset.action === 'resolve'
          ) ||
          buttons.find(
            button => button.dataset.id === reportId && button.dataset.action === 'view-report'
          ) ||
          document.getElementById('statusFilter')
        );
      },
    });
    if (restoredDraft) {
      modal.querySelector('#resolveResolution').value = restoredDraft.resolution;
      modal.querySelector('#resolveAction').value = restoredDraft.action;
      modal.querySelector('#resolveNotes').value = restoredDraft.notes;
      modal.querySelector('#resolveDecisionStatus').textContent =
        'Previous draft restored. Review this current case before submitting.';
    }
    modal.querySelector('#closeResolve').addEventListener('click', () => modal.remove());
    modal.querySelector('#cancelResolve').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', e => {
      if (e.target === modal) {
        modal.remove();
      }
    });
    const form = modal.querySelector('#resolveForm');
    const rememberDraft = () => {
      if (preserveDraft && draftOwners.get(reportId) === owner) {
        failedDrafts.set(reportId, {
          resolution: modal.querySelector('#resolveResolution').value,
          action: modal.querySelector('#resolveAction').value,
          notes: modal.querySelector('#resolveNotes').value,
        });
      }
    };
    form.addEventListener('input', rememberDraft);
    form.addEventListener('change', rememberDraft);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const resolution = modal.querySelector('#resolveResolution').value;
      const action = modal.querySelector('#resolveAction').value;
      const draftNotes = modal.querySelector('#resolveNotes').value;
      const notes = draftNotes.trim();
      const submitBtn = modal.querySelector('button[type="submit"]');
      if (submitBtn.disabled) {
        return;
      }
      const status = modal.querySelector('#resolveDecisionStatus');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting decision…';
      status.textContent = 'Confirming the report decision…';
      try {
        const result = await AdminShared.api(`/api/admin/reports/${encodeURIComponent(reportId)}/resolve`, 'POST', {
          resolution,
          action,
          notes,
          ...version,
        });
        requireDecisionReceipt(result, reportId, 'resolved', resolution, version.expectedUpdatedAt);
        if (draftOwners.get(reportId) === owner) {
          failedDrafts.delete(reportId);
          draftOwners.delete(reportId);
        }
        AdminShared.showToast('Report decision recorded. No moderation performed here.', 'success');
        await loadReports();
        modal.remove();
      } catch (error) {
        const message = error.message || 'Failed to resolve report';
        AdminShared.showToast(message, 'error');
        // Keep the failed draft only in this page and only for this case.
        // A slower, superseded dialog cannot overwrite a newer draft.
        preserveDraft = true;
        rememberDraft();
        status.textContent = `${message} Your draft is retained for this case. Close and review the current case before trying again.`;
        submitBtn.textContent = 'Review case before retrying';
        await loadReports();
      }
    });
  }

  // Event delegation for buttons
  document.body.addEventListener('click', async e => {
    const button = e.target.closest('button[data-action]');
    if (!button) {
      return;
    }

    const action = button.getAttribute('data-action');
    const id = button.getAttribute('data-id');

    if (action === 'view-report' && id) {
      await showReportCase(id);
    } else if (action === 'resolve' && id) {
      const reviewed = rowsReady && allReports.find(report => report.id === id);
      if (isOpenReport(reviewed)) {
        showResolveModal(id, reviewed);
      }
    } else if (action === 'dismiss' && id) {
      const reviewed = rowsReady && allReports.find(report => report.id === id);
      if (!isOpenReport(reviewed)) {
        return;
      }
      const version = reviewedVersion(reviewed);
      const confirmed = await AdminShared.showConfirmModal({
        title: 'Dismiss Report',
        message: 'Are you sure you want to dismiss this report? This action cannot be undone.',
        confirmText: 'Dismiss',
      });
      if (!confirmed) {
        return;
      }
      try {
        button.disabled = true;
        const result = await AdminShared.api(`/api/admin/reports/${encodeURIComponent(id)}/dismiss`, 'POST', version);
        requireDecisionReceipt(result, id, 'dismissed', 'invalid', version.expectedUpdatedAt);
        AdminShared.showToast('Report dismissed', 'success');
        await loadReports();
      } catch (error) {
        AdminShared.showToast(error.message || 'Failed to dismiss report', 'error');
        await loadReports();
      }
    }
  });

  document.getElementById('statusFilter')?.addEventListener('change', renderReports);
  document.getElementById('typeFilter')?.addEventListener('change', renderReports);
  document.getElementById('backToDashboard')?.addEventListener('click', () => {
    window.location.href = '/admin';
  });

  // Reports is a tab of the Moderation page: load the list the first time the tab is opened.
  let started = false;
  window.AdminReports = {
    start() {
      if (started) {
        return;
      }
      started = true;
      const linkedReport = new URLSearchParams(window.location.search).get('report');
      if (linkedReport) {
        showReportCase(linkedReport);
      }
      loadReports();
    },
  };
})();
