/**
 * Admin SEO Insights page initialisation
 * Fetches Search Console / keyword-gap data and renders the dashboard.
 */
'use strict';

(function () {
  function formatNumber(value) {
    if (value === null || value === undefined) {
      return '—';
    }
    return Number(value).toLocaleString('en-GB');
  }

  function formatPercent(value) {
    if (value === null || value === undefined) {
      return '—';
    }
    return `${(Number(value) * 100).toFixed(1)}%`;
  }

  function formatGBP(value) {
    if (value === null || value === undefined) {
      return '—';
    }
    return `£${Number(value).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(
      /[&<>"']/g,
      ch =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        })[ch]
    );
  }

  function sourceBadge(source) {
    const labels = {
      gsc: 'Search Console',
      keyword_planner_api: 'Google Ads API',
      keyword_csv: 'CSV fallback',
    };
    const states = {
      not_configured: 'Not configured',
      never_synced:
        source.id === 'keyword_csv' ? 'Not imported' : 'Configured · no successful read recorded',
      last_attempt_failed: 'Last attempt failed',
      running: 'Sync in progress',
      unavailable: 'Status unavailable',
      scope_unverified: 'Previous sync · current property unverified',
      stale: 'Stale sync',
      legacy_recorded: 'Previous result · storage unverified',
      fresh: source.id === 'keyword_csv' ? 'Recent import' : 'Last sync verified',
    };
    const date = value =>
      value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('en-GB') : null;
    const last = date(source.lastSuccessAt);
    const attempt = date(source.lastAttemptAt);
    const details = [
      last
        ? `${source.lastSuccessVerified === true ? 'Last successful sync' : 'Previous result recorded'}: ${last}`
        : 'No confirmed success time',
      source.periodStart && source.periodEnd
        ? `Period: ${source.periodStart}–${source.periodEnd}`
        : '',
      source.state === 'last_attempt_failed' && attempt ? `Failed: ${attempt}` : '',
      source.state === 'stale' ? `Freshness window: ${source.freshnessDays} days` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return `<span class="seo-source-badge ${source.state === 'fresh' ? 'ok' : 'warn'}"><strong>${escapeHtml(labels[source.id] || 'Source')}: ${escapeHtml(states[source.state] || 'Status unavailable')}</strong><br>${escapeHtml(details)}</span>`;
  }

  async function loadStatus() {
    const bar = document.getElementById('seoSourceBar');
    try {
      const { data } = await AdminShared.api('/api/v2/admin/seo/status');
      if (!Array.isArray(data?.sources) || data.sources.length !== 3) {
        throw new Error('Unconfirmed source status');
      }
      bar.innerHTML = data.sources.map(sourceBadge).join(' ');
    } catch {
      bar.textContent = 'Data source status unavailable. CSV fallback remains available.';
    }
  }

  async function loadOverview() {
    try {
      const { data } = await AdminShared.api('/api/v2/admin/seo/overview');
      const period = document.getElementById('seoPeriodStatus');
      period.textContent =
        data.periodStart && data.periodEnd
          ? `Reported Search Console period: ${data.periodStart}–${data.periodEnd}`
          : 'No confirmed Search Console period.';
      document.getElementById('seo-totalQueries').textContent = formatNumber(
        data.totalNonBrandedQueries
      );
      document.getElementById('seo-totalImpressions').textContent = formatNumber(
        data.totalImpressions
      );
      document.getElementById('seo-strikingCount').textContent = formatNumber(
        data.strikingDistanceCount
      );
      document.getElementById('seo-lowCtrCount').textContent = formatNumber(data.lowCtrCount);
      document.getElementById('seo-gapCount').textContent = formatNumber(data.contentGapCount);
    } catch (error) {
      [
        'seo-totalQueries',
        'seo-totalImpressions',
        'seo-strikingCount',
        'seo-lowCtrCount',
        'seo-gapCount',
      ].forEach(id => {
        document.getElementById(id).textContent = '—';
      });
      document.getElementById('seoPeriodStatus').textContent = 'Search Console report unavailable.';
      AdminShared.showToast(`Could not load overview: ${error.message}`, 'error');
    }
  }

  async function loadFinancialEstimate() {
    try {
      const { data } = await AdminShared.api('/api/v2/admin/seo/financial-estimate');
      const el = document.getElementById('seo-financialEstimate');
      el.textContent =
        data.dataAvailable === false
          ? '—'
          : data.needsValuePerClick
            ? 'Set value/click below'
            : formatGBP(data.estimatedMonthlyValue);
    } catch {
      document.getElementById('seo-financialEstimate').textContent = '—';
    }
  }

  async function loadSettings() {
    try {
      const { data } = await AdminShared.api('/api/v2/admin/seo/settings');
      const input = document.getElementById('seo-valuePerClick');
      if (data.valuePerClick !== null && data.valuePerClick !== undefined) {
        input.value = data.valuePerClick;
      }
    } catch {
      // Non-fatal — leave the field blank
    }
  }

  function renderTable(tableEl, columns, rows, emptyMessage) {
    if (!rows || rows.length === 0) {
      tableEl.innerHTML = `<tr><td class="seo-empty">${escapeHtml(emptyMessage)}</td></tr>`;
      return;
    }
    const head = `<thead><tr>${columns.map(c => `<th>${escapeHtml(c.label)}</th>`).join('')}</tr></thead>`;
    const body = `<tbody>${rows
      .map(
        row =>
          `<tr>${columns.map(c => `<td class="${c.wrap ? 'wrap' : ''}">${c.render ? c.render(row) : escapeHtml(row[c.key])}</td>`).join('')}</tr>`
      )
      .join('')}</tbody>`;
    tableEl.innerHTML = head + body;
  }

  async function loadStrikingDistance() {
    const table = document.getElementById('seo-strikingTable');
    try {
      const { data } = await AdminShared.api('/api/v2/admin/seo/striking-distance');
      renderTable(
        table,
        [
          { key: 'query', label: 'Query', wrap: true },
          { key: 'position', label: 'Position', render: r => Number(r.position).toFixed(1) },
          { key: 'impressions', label: 'Impressions', render: r => formatNumber(r.impressions) },
          { key: 'ctr', label: 'CTR', render: r => formatPercent(r.ctr) },
          {
            key: 'opportunityScore',
            label: 'Opportunity score',
            render: r => formatNumber(r.opportunityScore),
          },
        ],
        data.rows,
        data.periodStart
          ? 'No striking-distance queries in this period.'
          : 'No confirmed Search Console period.'
      );
    } catch (error) {
      table.innerHTML = `<tr><td class="seo-empty">${escapeHtml(error.message)}</td></tr>`;
    }
  }

  async function loadLowCtr() {
    const table = document.getElementById('seo-lowCtrTable');
    try {
      const { data } = await AdminShared.api('/api/v2/admin/seo/low-ctr');
      renderTable(
        table,
        [
          { key: 'query', label: 'Query', wrap: true },
          { key: 'position', label: 'Position', render: r => Number(r.position).toFixed(1) },
          { key: 'ctr', label: 'Actual CTR', render: r => formatPercent(r.ctr) },
          { key: 'expectedCtr', label: 'Expected CTR', render: r => formatPercent(r.expectedCtr) },
          { key: 'impressions', label: 'Impressions', render: r => formatNumber(r.impressions) },
        ],
        data.rows,
        data.periodStart
          ? 'No low-CTR opportunities in this period.'
          : 'No confirmed Search Console period.'
      );
    } catch (error) {
      table.innerHTML = `<tr><td class="seo-empty">${escapeHtml(error.message)}</td></tr>`;
    }
  }

  async function loadContentGaps() {
    const table = document.getElementById('seo-gapsTable');
    try {
      const { data } = await AdminShared.api('/api/v2/admin/seo/content-gaps');
      renderTable(
        table,
        [
          { key: 'keyword', label: 'Keyword', wrap: true },
          {
            key: 'avgMonthlySearches',
            label: 'Avg. monthly searches',
            render: r =>
              `${formatNumber(r.avgMonthlySearches)}${r.volumeIsBucketed ? ' (range)' : ''}`,
          },
          { key: 'competition', label: 'Competition' },
          { key: 'source', label: 'Source' },
        ],
        data.rows,
        data.dataAvailable === false
          ? 'Content gaps require confirmed query and keyword demand data.'
          : 'No content gaps found in the reported data.'
      );
    } catch (error) {
      table.innerHTML = `<tr><td class="seo-empty">${escapeHtml(error.message)}</td></tr>`;
    }
  }

  // Hiding or restoring a query changes every report built from the queries, including the
  // estimated monthly value and the content gaps
  async function reloadNoiseDependentReports() {
    await Promise.all([
      loadQueries(),
      loadOverview(),
      loadFinancialEstimate(),
      loadStrikingDistance(),
      loadLowCtr(),
      loadContentGaps(),
      loadNoise(),
    ]);
  }

  async function markNoise(query) {
    // Hiding a query removes it from every report, so ask first
    const confirmed = await AdminShared.showConfirmModal({
      title: 'Hide this query?',
      message: `"${query}" will be hidden from every report on this page. You can put it back from "Hidden as noise" at the bottom.`,
      confirmText: 'Hide it',
    });
    if (confirmed !== true) {
      return;
    }
    try {
      await AdminShared.api('/api/v2/admin/seo/noise', 'POST', {
        query,
        reason: 'Marked from dashboard',
      });
      AdminShared.showToast(`Marked "${query}" as noise`, 'success');
      await reloadNoiseDependentReports();
    } catch (error) {
      AdminShared.showToast(`Could not mark as noise: ${error.message}`, 'error');
    }
  }

  async function restoreNoise(query) {
    try {
      await AdminShared.api(`/api/v2/admin/seo/noise/${encodeURIComponent(query)}`, 'DELETE');
      AdminShared.showToast(`Put "${query}" back in the reports`, 'success');
      await reloadNoiseDependentReports();
    } catch (error) {
      AdminShared.showToast(`Could not put it back: ${error.message}`, 'error');
    }
  }

  async function loadNoise() {
    const table = document.getElementById('seo-noiseTable');
    try {
      const { data } = await AdminShared.api('/api/v2/admin/seo/noise');
      renderTable(
        table,
        [
          { key: 'query', label: 'Query', wrap: true },
          { key: 'markedBy', label: 'Hidden by' },
          {
            key: 'actions',
            label: '',
            render: r =>
              `<button class="seo-btn-link" data-restore-query="${escapeHtml(r.query || r.id)}">Put back</button>`,
          },
        ],
        data.items,
        'Nothing is hidden.'
      );
      table.querySelectorAll('[data-restore-query]').forEach(btn => {
        btn.addEventListener('click', () => restoreNoise(btn.getAttribute('data-restore-query')));
      });
    } catch (error) {
      table.innerHTML = `<tr><td class="seo-empty">${escapeHtml(error.message)}</td></tr>`;
    }
  }

  async function loadQueries() {
    const table = document.getElementById('seo-queriesTable');
    try {
      const { data } = await AdminShared.api('/api/v2/admin/seo/queries');
      renderTable(
        table,
        [
          { key: 'query', label: 'Query', wrap: true },
          { key: 'clicks', label: 'Clicks', render: r => formatNumber(r.clicks) },
          { key: 'impressions', label: 'Impressions', render: r => formatNumber(r.impressions) },
          { key: 'ctr', label: 'CTR', render: r => formatPercent(r.ctr) },
          { key: 'position', label: 'Position', render: r => Number(r.position).toFixed(1) },
          {
            key: 'actions',
            label: '',
            render: r =>
              `<button class="seo-btn-link" data-noise-query="${escapeHtml(r.query)}">Mark as noise</button>`,
          },
        ],
        data.rows,
        data.periodStart
          ? 'No queries in this confirmed period.'
          : 'No confirmed Search Console period.'
      );
      table.querySelectorAll('[data-noise-query]').forEach(btn => {
        btn.addEventListener('click', () => markNoise(btn.getAttribute('data-noise-query')));
      });
    } catch (error) {
      table.innerHTML = `<tr><td class="seo-empty">${escapeHtml(error.message)}</td></tr>`;
    }
  }

  async function loadAll() {
    await Promise.all([
      loadStatus(),
      loadOverview(),
      loadFinancialEstimate(),
      loadSettings(),
      loadStrikingDistance(),
      loadLowCtr(),
      loadContentGaps(),
      loadQueries(),
      loadNoise(),
    ]);
  }

  function wireActions() {
    document.getElementById('seo-runGsc').addEventListener('click', async event => {
      event.target.disabled = true;
      try {
        const { data } = await AdminShared.api('/api/v2/admin/seo/ingest/gsc', 'POST');
        AdminShared.showToast(
          `Pulled ${data.rowsWritten} query rows from Search Console`,
          'success'
        );
        await loadAll();
      } catch (error) {
        AdminShared.showToast(`Search Console pull failed: ${error.message}`, 'error');
        await loadStatus();
      } finally {
        event.target.disabled = false;
      }
    });

    document.getElementById('seo-runKeywordPlanner').addEventListener('click', async event => {
      event.target.disabled = true;
      try {
        const { data } = await AdminShared.api('/api/v2/admin/seo/ingest/keyword-planner', 'POST');
        AdminShared.showToast(
          `Pulled ${data.rowsWritten} keyword ideas from Google Ads`,
          'success'
        );
        await loadAll();
      } catch (error) {
        AdminShared.showToast(
          `Google Ads pull failed: ${error.message} — try the CSV import instead`,
          'error'
        );
        await loadStatus();
      } finally {
        event.target.disabled = false;
      }
    });

    document.getElementById('seo-csvInput').addEventListener('change', async event => {
      const file = event.target.files[0];
      if (!file) {
        return;
      }
      const formData = new FormData();
      formData.append('file', file);
      try {
        const response = await fetch('/api/v2/admin/seo/ingest/keyword-csv', {
          method: 'POST',
          credentials: 'include',
          headers: window.__CSRF_TOKEN__ ? { 'X-CSRF-Token': window.__CSRF_TOKEN__ } : {},
          body: formData,
        });
        const result = await response.json();
        if (!response.ok || !result.success) {
          throw new Error(result.error || 'Import failed');
        }
        AdminShared.showToast(
          `Imported ${result.data.rowsWritten} keyword rows from CSV`,
          'success'
        );
        await loadAll();
      } catch (error) {
        AdminShared.showToast(`CSV import failed: ${error.message}`, 'error');
      } finally {
        event.target.value = '';
      }
    });

    document.getElementById('seo-saveValuePerClick').addEventListener('click', async () => {
      const raw = document.getElementById('seo-valuePerClick').value.trim();
      const valuePerClick = raw === '' ? null : Number(raw);
      if (valuePerClick === null) {
        const clear = await AdminShared.showConfirmModal({
          title: 'Clear the value per click?',
          message: 'The estimated monthly value will be hidden until you enter a value again.',
          confirmText: 'Clear it',
        });
        if (clear !== true) {
          return;
        }
      } else if (!Number.isFinite(valuePerClick) || valuePerClick < 0 || valuePerClick > 100) {
        AdminShared.showToast('Enter an amount from £0 to £100.', 'error');
        return;
      }
      try {
        await AdminShared.api('/api/v2/admin/seo/settings', 'PUT', { valuePerClick });
        AdminShared.showToast('Saved', 'success');
        await loadFinancialEstimate();
      } catch (error) {
        AdminShared.showToast(`Could not save: ${error.message}`, 'error');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    wireActions();
    loadAll();
  });
})();
