/**
 * Admin Debug — Background Jobs tab
 * Read-only operational visibility for scheduled NowTrades processes.
 */
'use strict';
(function () {
  const API_URL = '/api/admin/background-jobs?limit=6';
  const HEALTH_LABELS = {
    healthy: ['Healthy', '✓'],
    warning: ['Warning', '⚠︎'],
    failed: ['Failed', '✗'],
    overdue: ['Overdue', ''],
    unknown: ['Unconfirmed', ''],
    unavailable: ['Telemetry unavailable', ''],
    disabled: ['Disabled', ''],
  };

  const NEWSLETTER_OUTCOMES = {
    'not-due': 'No send due',
    'email-disabled': 'Email disabled',
    skipped: 'Skipped',
    'check-failed': 'Scheduler error',
    'all-failed': 'All recipients failed',
    accepted: 'All accepted by provider',
    'no-recipients': 'No eligible recipients',
    attention: 'Not all accepted',
    unconfirmed: 'Batch outcome unconfirmed',
  };

  function newsletterOutcomeLabel(outcome) {
    return Object.hasOwn(NEWSLETTER_OUTCOMES, outcome) ? NEWSLETTER_OUTCOMES[outcome] : '—';
  }

  function newsletterBatchLabel(batch) {
    if (batch === undefined) {
      return 'Batch outcome unconfirmed';
    }
    if (!batch) {
      return 'No batch outcome recorded';
    }
    const label = newsletterOutcomeLabel(batch.outcome);
    const { accepted, total, failed } = batch.metrics || {};
    return batch.outcome !== 'unconfirmed' &&
      [accepted, total, failed].every(value => Number.isSafeInteger(value) && value >= 0)
      ? `${label} · ${accepted}/${total} accepted, ${failed} failed`
      : label;
  }

  const listEl = document.getElementById('bj-jobs-list');
  const statsEl = document.getElementById('bj-stats-bar');
  const generatedEl = document.getElementById('bj-generated-at');
  const refreshBtn = document.getElementById('bj-refresh-btn');
  let activeFilter = 'all';
  let currentData = null;
  let loaded = false;
  let refreshing = false;
  let refreshFailed = false;

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatDate(value) {
    if (!value) {
      return '—';
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return '—';
    }
    return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  }

  function formatDuration(value) {
    if (!Number.isFinite(value)) {
      return '—';
    }
    if (value < 1000) {
      return `${value}ms`;
    }
    if (value < 60000) {
      return `${(value / 1000).toFixed(1)}s`;
    }
    return `${(value / 60000).toFixed(1)}m`;
  }

  function metricRows(metrics) {
    const entries = Object.entries(metrics || {});
    if (!entries.length) {
      return '<span class="bj-muted">No metrics recorded</span>';
    }
    return entries
      .map(
        ([key, value]) =>
          `<span class="bj-metric"><strong>${escapeHtml(key)}</strong> ${escapeHtml(value)}</span>`
      )
      .join('');
  }

  function renderStats(summary) {
    if (!statsEl) {
      return;
    }
    const values = [
      ['Total', summary.total, 'total'],
      ['Healthy', summary.healthy, 'healthy'],
      ['Needs attention', summary.attention, 'attention'],
      ['Failed', summary.failed, 'failed'],
      ['Overdue', summary.overdue, 'overdue'],
      ['Limited telemetry', summary.limitedTelemetry, 'limited'],
    ];
    statsEl.innerHTML = values
      .map(
        ([label, value, type]) => `
        <div class="bj-stat bj-stat--${type}">
          <span class="bj-stat-value">${escapeHtml(value)}</span>
          <span class="bj-stat-label">${escapeHtml(label)}</span>
        </div>`
      )
      .join('');
  }

  function historyMarkup(history) {
    if (!Array.isArray(history) || !history.length) {
      return '<p class="bj-muted">No execution history is available yet.</p>';
    }
    return `
      <div class="bj-history-wrap">
        <table class="bj-history-table">
          <thead><tr><th>Status</th><th>Finished</th><th>Duration</th><th>Trigger</th><th>Source</th></tr></thead>
          <tbody>${history
            .map(run => {
              const label = run.newsletterOutcome
                ? [newsletterOutcomeLabel(run.newsletterOutcome), '']
                : HEALTH_LABELS[run.status === 'success' ? 'healthy' : run.status] || [
                    run.status,
                    '•',
                  ];
              return `<tr>
                <td>${label[1]} ${escapeHtml(label[0])}</td>
                <td>${escapeHtml(formatDate(run.finishedAt || run.startedAt))}</td>
                <td>${escapeHtml(formatDuration(run.durationMs))}</td>
                <td>${escapeHtml(run.trigger || 'scheduler')}</td>
                <td>${escapeHtml(run.source || 'background_job_runs')}</td>
              </tr>`;
            })
            .join('')}</tbody>
        </table>
      </div>`;
  }

  function renderJobs() {
    if (!listEl || !currentData) {
      return;
    }
    let persistent = refreshFailed
      ? '<div class="sc-info-banner sc-info-banner--error" role="alert">Refresh failed. Showing last confirmed response, not current job status.</div>'
      : currentData.evidenceState === 'partial'
        ? '<div class="sc-info-banner sc-info-banner--error" role="alert">Some telemetry sources are unavailable.</div>'
        : '';
    if (currentData.unattributedDigest?.length) {
      persistent += `<div class="sc-info-banner sc-info-banner--error" role="alert">Historical community digest runs lack a daily/weekly label. They are not used to claim either cadence is healthy.${historyMarkup(currentData.unattributedDigest)}</div>`;
    }
    const jobs = (currentData.jobs || []).filter(job => {
      if (activeFilter === 'attention') {
        return ['failed', 'overdue', 'warning', 'unknown', 'unavailable'].includes(job.health);
      }
      if (activeFilter === 'disabled') {
        return job.health === 'disabled';
      }
      if (activeFilter === 'healthy') {
        return job.health === 'healthy';
      }
      return true;
    });

    if (!jobs.length) {
      listEl.innerHTML = `${persistent}<div class="sc-empty"><p>No jobs match this filter.</p></div>`;
      return;
    }

    listEl.innerHTML =
      persistent +
      jobs
        .map(job => {
          const [label, icon] = HEALTH_LABELS[job.health] || [job.health, '•'];
          const newsletter = job.key === 'newsletter-cadence';
          const telemetryLabel =
            job.telemetry === 'full'
              ? 'Full telemetry'
              : job.telemetry === 'partial'
                ? 'Partial telemetry'
                : 'Configuration only';
          return `
          <article class="bj-job-card bj-job-card--${escapeHtml(job.health)}">
            <div class="bj-job-header">
              <div>
                <div class="bj-job-title-row">
                  <h3>${escapeHtml(job.name)}</h3>
                  <span class="bj-health-pill bj-health-pill--${escapeHtml(job.health)}">${icon} ${escapeHtml(label)}</span>
                  <span class="bj-telemetry-pill bj-telemetry-pill--${escapeHtml(job.telemetry)}">${escapeHtml(telemetryLabel)}</span>
                </div>
                <p>${escapeHtml(job.description)}</p>
              </div>
              <span class="bj-enabled">${job.enabled ? 'Enabled' : 'Disabled'}</span>
            </div>
            <div class="bj-job-grid">
              <div><span>Schedule</span><strong>${escapeHtml(job.schedule || '—')}</strong><small>${escapeHtml([job.scheduleSource, job.timezone].filter(Boolean).join(' · '))}</small></div>
              <div><span>Next expected run</span><strong>${escapeHtml(formatDate(job.nextRun))}</strong></div>
              <div><span>${newsletter ? 'Last cadence check' : 'Last attempt'}</span><strong>${escapeHtml(formatDate(job.lastAttempt))}</strong>${newsletter ? `<small>${escapeHtml(newsletterOutcomeLabel(job.latestNewsletterCheck))}</small>` : ''}</div>
              <div><span>${newsletter ? 'Last batch receipt' : 'Last success'}</span><strong>${escapeHtml(formatDate(newsletter ? job.latestNewsletterBatch?.finishedAt : job.lastSuccess))}</strong>${newsletter ? `<small>${escapeHtml(job.evidenceState === 'unavailable' ? 'Batch telemetry unavailable' : newsletterBatchLabel(job.latestNewsletterBatch))}</small>` : ''}</div>
              <div><span>${newsletter ? 'Last scheduler error' : 'Last failure'}</span><strong>${escapeHtml(formatDate(job.lastFailure))}</strong></div>
              <div><span>Latest duration</span><strong>${escapeHtml(formatDuration(job.latestDurationMs))}</strong></div>
            </div>
            <div class="bj-metrics">${metricRows(job.latestMetrics)}</div>
            ${job.latestError ? `<div class="bj-error" role="alert">${escapeHtml(job.latestError)}</div>` : ''}
            ${job.evidenceState === 'unavailable' ? '<div class="bj-limited-note">Telemetry could not be read. Retry to confirm current status.</div>' : job.evidenceState === 'not-recorded' ? '<div class="bj-limited-note">No execution recorded yet.</div>' : ''}
            ${job.telemetry !== 'full' ? `<div class="bj-limited-note">This legacy job does not yet persist every execution. The status uses the best available operational evidence${job.legacyTelemetry ? ` (${escapeHtml(job.legacyTelemetry)})` : ''}.</div>` : ''}
            <details class="bj-history">
              <summary>Recent execution evidence</summary>
              ${historyMarkup(job.history)}
            </details>
            <div class="bj-source">Source: <code>${escapeHtml(job.evidenceSource || job.source)}</code> · Checked ${escapeHtml(formatDate(job.evidenceConfirmedAt))}</div>
          </article>`;
        })
        .join('');
  }

  async function loadBackgroundJobs(force) {
    if (refreshing || (loaded && !force)) {
      return;
    }
    if (!listEl) {
      return;
    }
    refreshing = true;
    if (!currentData) {
      listEl.innerHTML = '<div class="sc-empty"><p>Loading background jobs…</p></div>';
    }
    if (refreshBtn) {
      refreshBtn.disabled = true;
    }
    try {
      const incoming = await AdminShared.api(API_URL);
      if (!Array.isArray(incoming?.jobs) || !incoming.summary || !incoming.generatedAt) {
        throw new Error('Invalid telemetry response');
      }
      currentData = incoming;
      refreshFailed = false;
      loaded = true;
      renderStats(currentData.summary || {});
      renderJobs();
      if (generatedEl) {
        generatedEl.textContent = `Updated ${formatDate(currentData.generatedAt)}`;
      }
    } catch {
      refreshFailed = true;
      if (currentData) {
        renderJobs();
        if (generatedEl) {
          generatedEl.textContent = `Stale · Last response ${formatDate(currentData.generatedAt)}`;
        }
      } else {
        listEl.innerHTML =
          '<div class="sc-info-banner sc-info-banner--error" role="alert">Could not load job telemetry. Retry using Refresh.</div>';
      }
    } finally {
      refreshing = false;
      if (refreshBtn) {
        refreshBtn.disabled = false;
      }
    }
  }

  document.querySelectorAll('.bj-filter-btn').forEach(button => {
    button.addEventListener('click', () => {
      activeFilter = button.dataset.filter || 'all';
      document
        .querySelectorAll('.bj-filter-btn')
        .forEach(item => item.setAttribute('aria-pressed', 'false'));
      button.setAttribute('aria-pressed', 'true');
      renderJobs();
    });
  });

  const tabButton = document.getElementById('tab-btn-background-jobs');
  document.addEventListener('debug-tab-selected', event => {
    if (event.detail?.name === 'background-jobs') {
      loadBackgroundJobs(false);
    }
  });
  if (tabButton?.getAttribute('aria-selected') === 'true') {
    loadBackgroundJobs(false);
  }
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadBackgroundJobs(true));
  }
})();

(function loadAdminDebugMobileImprovements() {
  const stylesheetPath = '/assets/css/admin-debug-mobile-improvements.css?v=fff38d47d358';
  const scriptPath = '/assets/js/pages/admin-debug-mobile-improvements.js?v=4dfeb13e5890';

  if (!document.querySelector('link[data-admin-debug-mobile-improvements]')) {
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = stylesheetPath;
    stylesheet.dataset.adminDebugMobileImprovements = 'true';
    stylesheet.addEventListener('load', () => {
      document.querySelector('.sc-tab-btn[aria-selected="true"]')?.scrollIntoView({
        block: 'nearest',
        inline: 'center',
      });
    });
    document.head.appendChild(stylesheet);
  }

  if (!document.querySelector('script[data-admin-debug-mobile-improvements]')) {
    const script = document.createElement('script');
    script.src = scriptPath;
    script.defer = true;
    script.dataset.adminDebugMobileImprovements = 'true';
    document.head.appendChild(script);
  }
})();
