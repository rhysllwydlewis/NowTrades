'use strict';
(function () {
  const reports = Object.freeze({
    'users-csv': {
      label: 'Users CSV',
      url: '/api/v1/admin/users-export',
      type: 'text/csv',
      filename: 'ef-users.csv',
    },
    'marketing-csv': {
      label: 'Marketing contacts CSV',
      url: '/api/v1/admin/marketing-export',
      type: 'text/csv',
      filename: 'ef-marketing.csv',
    },
    'all-json': {
      label: 'Selected data JSON',
      url: '/api/v1/admin/export/all',
      type: 'application/json',
      filename: 'ef-export.json',
      confirm: true,
    },
  });

  function reportStatus(status, message, type) {
    if (status) {
      status.textContent = message;
    }
    window.AdminShared?.showToast?.(message, type);
  }

  function confirmedAttachment(response, report) {
    return (
      response.ok &&
      response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === report.type &&
      /^attachment(?:;|$)/i.test((response.headers.get('Content-Disposition') || '').trim())
    );
  }

  async function beginDownload(report) {
    const response = await fetch(report.url, { credentials: 'same-origin', cache: 'no-store' });
    if (!confirmedAttachment(response, report)) {
      throw new Error('Report unavailable');
    }
    const blob = await response.blob();
    if (!blob.size) {
      throw new Error('Empty report response');
    }
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = report.filename;
      document.body.appendChild(link);
      try {
        link.click();
      } finally {
        link.remove();
      }
    } finally {
      // Do not revoke before the browser has had a chance to claim the download.
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  }

  async function requestDownload(button, report, status) {
    if (button.disabled) {
      return;
    }
    const focused = document.activeElement === button;
    button.disabled = true;
    try {
      if (report.confirm) {
        if (typeof window.AdminShared?.confirm !== 'function') {
          reportStatus(status, 'Export confirmation unavailable. No download started.', 'error');
          return;
        }
        const confirmed = await window.AdminShared.confirm(
          'Export the eight listed collections as JSON? This is not a complete backup.'
        );
        if (!confirmed) {
          if (status) {
            status.textContent = 'Export cancelled.';
          }
          return;
        }
      }
      if (status) {
        status.textContent = `Preparing ${report.label}…`;
      }
      await beginDownload(report);
      reportStatus(status, `${report.label} download started.`, 'info');
    } catch {
      reportStatus(status, `${report.label} unavailable. No download started.`, 'error');
    } finally {
      button.disabled = false;
      if (focused && document.activeElement === document.body && button.isConnected) {
        button.focus();
      }
    }
  }

  function bind(button, key, status) {
    if (!button || !Object.hasOwn(reports, key)) {
      return;
    }
    button.addEventListener('click', () => requestDownload(button, reports[key], status));
  }

  window.AdminReportExport = Object.freeze({ bind });
})();
