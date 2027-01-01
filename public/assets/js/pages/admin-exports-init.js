/**
 * Admin Exports Page — Initializer
 *
 * Wires up the three export buttons on /admin-exports:
 *   - Users CSV       → GET /api/v1/admin/users-export
 *   - Marketing CSV   → GET /api/v1/admin/marketing-export
 *   - Full JSON       → GET /api/v1/admin/export/all  (with confirmation)
 *
 * Uses AdminShared helpers for confirmation modals, toast notifications, and
 * the Back-to-Dashboard button so behaviour is consistent with other admin pages.
 */

'use strict';
(function () {
  // Mapping from data-export attribute → { label, url, fileType, confirmRequired }
  const EXPORTS = {
    'users-csv': {
      label: 'Users CSV',
      url: '/api/v1/admin/users-export',
      fileType: 'CSV',
      confirmRequired: false,
      metaId: 'usersExportMeta',
      metaText: 'All registered users.',
    },
    'marketing-csv': {
      label: 'Marketing Contacts CSV',
      url: '/api/v1/admin/marketing-export',
      fileType: 'CSV',
      confirmRequired: false,
      metaId: 'marketingExportMeta',
      metaText: 'Users with marketing opt-in only.',
    },
    'all-json': {
      label: 'Selected data JSON',
      url: '/api/v1/admin/export/all',
      fileType: 'JSON',
      confirmRequired: true,
      metaId: 'fullExportMeta',
      metaText: '⚠︎ This export can be large and may take a moment to generate.',
    },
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
    Object.keys(EXPORTS).forEach(key => {
      const cfg = EXPORTS[key];
      const el = document.getElementById(cfg.metaId);
      if (el) {
        el.textContent = cfg.metaText;
      }
    });
  }

  function initExportButtons() {
    const buttons = document.querySelectorAll('.export-btn[data-export]');
    buttons.forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-export');
        const cfg = EXPORTS[key];
        if (!cfg) {
          return;
        }

        if (cfg.confirmRequired) {
          triggerWithConfirm(btn, cfg);
        } else {
          triggerDownload(btn, cfg);
        }
      });
    });
  }

  function triggerWithConfirm(btn, cfg) {
    if (typeof AdminShared === 'undefined' || typeof AdminShared.confirm !== 'function') {
      // AdminShared is loaded synchronously before this script; if it's missing
      // something is seriously wrong — disable the button to prevent an unconfirmed download.
      btn.disabled = true;
      btn.textContent = 'Unavailable (page error)';
      showToast('Unable to confirm export — please reload the page.', 'error');
      return;
    }

    AdminShared.confirm(
      'Export the eight listed collections as a JSON file? This is not a complete backup.\n\nThis file may be large. Continue?'
    ).then(confirmed => {
      if (confirmed) {
        triggerDownload(btn, cfg);
      }
    });
  }

  function triggerDownload(btn, cfg) {
    btn.disabled = true;
    btn.textContent = 'Downloading…';

    showToast(`Starting ${cfg.label} download…`, 'info');

    // Navigate to the export URL — the browser will handle the file download
    window.location.href = cfg.url;

    // Re-enable after a short delay to allow repeat downloads
    setTimeout(() => {
      btn.disabled = false;
      btn.innerHTML = ` Download ${cfg.fileType}`;
    }, 3000);
  }

  function showToast(message, type) {
    if (typeof AdminShared !== 'undefined' && typeof AdminShared.showToast === 'function') {
      AdminShared.showToast(message, type || 'info');
    }
  }
})();
