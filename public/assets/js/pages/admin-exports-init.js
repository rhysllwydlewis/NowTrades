/**
 * Admin Exports Page — Initializer
 *
 * Wires up the three export buttons on /admin-exports:
 *   - Users CSV       → GET /api/v1/admin/users-export
 *   - Marketing CSV   → GET /api/v1/admin/marketing-export
 *   - Selected JSON   → GET /api/v1/admin/export/all  (with confirmation)
 *
 * Uses AdminShared helpers for confirmation modals, toast notifications, and
 * the Back-to-Dashboard button so behaviour is consistent with other admin pages.
 */

'use strict';
(function () {
  const EXPORT_META = {
    usersExportMeta: 'All registered users, unfiltered.',
    marketingExportMeta: 'Eligible opted-in account users only.',
    fullExportMeta: 'Eight selected collections, not a full backup.',
  };

  document.addEventListener('DOMContentLoaded', () => {
    initBackButton();
    initMetaTexts();
    initExportButtons();
    document.getElementById('refreshExportHistory')?.addEventListener('click', loadExportHistory);
    loadExportHistory();
  });

  const historyLabels = {
    'users-export': 'Users CSV',
    'marketing-export': 'Marketing Contacts CSV',
    'export-all': 'Selected data JSON',
  };

  const HISTORY_LIMIT = 20;

  function historyItem(log) {
    const item = document.createElement('li');
    const label = Object.hasOwn(historyLabels, log.targetId)
      ? historyLabels[log.targetId]
      : 'Other export';
    const rawDate = log.timestamp || log.createdAt;
    const date = typeof rawDate === 'string' && rawDate.trim() ? new Date(rawDate) : null;
    const time = date && Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Date unavailable';
    item.textContent = `${label} · ${time}`;
    return item;
  }

  async function loadExportHistory() {
    const container = document.getElementById('exportHistoryContainer');
    const button = document.getElementById('refreshExportHistory');
    if (!container || !button) {
      return;
    }
    button.disabled = true;
    container.textContent = 'Loading recent audit records…';
    try {
      const result = await AdminShared.adminFetch(
        `/api/admin/audit-logs?targetType=export&action=data_export&limit=${HISTORY_LIMIT}`
      );
      if (
        !Array.isArray(result?.logs) ||
        !Number.isSafeInteger(result.total) ||
        result.total < 0 ||
        result.logs.length !== Math.min(result.total, HISTORY_LIMIT)
      ) {
        throw new Error('Invalid export history');
      }
      if (result.logs.length === 0) {
        container.textContent = 'No recorded exports found.';
        return;
      }
      const summary = document.createElement('p');
      summary.className = 'small';
      summary.textContent = `Latest ${result.logs.length} of ${result.total} recorded exports`;
      const list = document.createElement('ul');
      list.append(...result.logs.map(historyItem));
      container.replaceChildren(summary, list);
    } catch {
      container.textContent = 'Export history unavailable. Try Refresh.';
    } finally {
      button.disabled = false;
    }
  }

  function initBackButton() {
    const btn = document.getElementById('backToDashboard');
    if (btn) {
      btn.addEventListener('click', () => {
        window.location.href = '/admin';
      });
    }
  }

  function initMetaTexts() {
    Object.entries(EXPORT_META).forEach(([id, text]) => {
      const element = document.getElementById(id);
      if (element) {
        element.textContent = text;
      }
    });
  }

  function initExportButtons() {
    const status = document.getElementById('exportDownloadStatus');
    document.querySelectorAll('.export-btn[data-export]').forEach(button => {
      if (window.AdminReportExport) {
        window.AdminReportExport.bind(button, button.dataset.export, status);
      } else {
        button.disabled = true;
      }
    });
  }
})();
