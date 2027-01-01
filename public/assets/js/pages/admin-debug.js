/**
 * Admin Debug Page — System Checks + Account Tools
 *
 * Fetches the check catalog and run history from the admin API and renders:
 *   - Overview tab: latest run summary + per-check breakdown
 *   - Coverage tab: full list of pages/APIs with last known status + filter bar
 *   - History tab: run history table with expandable check rows and triggeredBy
 *   - Account Tools tab: emergency auth debug tools (gated by debug status endpoint)
 *
 * New features:
 *   - Better error states (409 = already running, 403 = CSRF, 500 = server error)
 *   - View failures and refresh saved results without running new checks
 *   - "Copy/Download latest run as JSON" button
 *   - Shows redirect warnings for admin page checks
 *   - Shows triggeredBy in history table
 *   - Account Tools tab with all emergency debug endpoints
 */
'use strict';
(function () {
  const API_URL = '/api/admin/system-checks';
  const RUN_URL = '/api/admin/system-checks/run';
  const CATALOG_URL = '/api/admin/system-checks/catalog';
  const DEBUG_STATUS_URL = '/api/v1/admin/debug/status';
  const DEBUG_BASE_URL = '/api/v1/admin/debug';

  /* ── DOM refs ──────────────────────────────────────────────────────────── */
  const summaryEl = document.getElementById('sc-summary');
  const checksListEl = document.getElementById('sc-checks-list');
  const historyBody = document.getElementById('sc-history-body');
  const runBtn = document.getElementById('sc-run-btn');
  const runStatus = document.getElementById('sc-run-status');
  const statsBar = document.getElementById('sc-stats-bar');
  const coverageEl = document.getElementById('sc-coverage-list');
  const coverageRunTime = document.getElementById('sc-coverage-run-time');
  const copyBtn = document.getElementById('sc-copy-btn');
  const failuresBtn = document.getElementById('sc-view-failures-btn');
  const refreshBtn = document.getElementById('sc-refresh-btn');
  const dataStatus = document.getElementById('sc-data-status');

  /* ── State ─────────────────────────────────────────────────────────────── */
  let _catalog = [];
  let _latestRun = null;
  let _activeFilter = 'all';
  let _readState = 'loading';
  let _lastKnownRunAt = null;
  let _reading = false;
  let _running = false;

  /* ── Formatting helpers ─────────────────────────────────────────────────── */
  function fmtDate(dateStr) {
    if (!dateStr) {
      return '—';
    }
    try {
      const date = new Date(dateStr);
      return Number.isFinite(date.getTime())
        ? date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
        : 'Unknown time';
    } catch {
      return dateStr;
    }
  }

  function fmtDuration(ms) {
    if (ms === null || ms === undefined) {
      return '—';
    }
    return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
  }

  function escHtml(str) {
    if (str === null || str === undefined) {
      return '';
    }
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ── Tab switching ──────────────────────────────────────────────────────── */
  const tabBtns = Array.from(document.querySelectorAll('.sc-tab-btn'));
  const tabStorageKey = 'eventflow-admin-debug-tab';

  function tabForName(name) {
    return tabBtns.find(button => button.getAttribute('aria-controls') === `tab-${name}`);
  }

  function tabInAddress() {
    const query = new URLSearchParams(window.location.search).get('tab');
    const fragment = window.location.hash.slice(1);
    const deepLinked = tabForName(query) || tabForName(fragment);
    if (deepLinked || query) {
      return deepLinked || tabBtns[0];
    }
    try {
      const stored = window.sessionStorage.getItem(tabStorageKey);
      return tabBtns.find(button => button.getAttribute('aria-controls') === stored) || tabBtns[0];
    } catch {
      return tabBtns[0];
    }
  }

  function rememberTab(name) {
    try {
      const address = new URL(window.location.href);
      address.searchParams.set('tab', name);
      if (tabForName(address.hash.slice(1))) {
        address.hash = name;
      }
      window.history.replaceState(null, '', address);
    } catch {
      // Tab switching still works if address updates are unavailable.
    }
    try {
      window.sessionStorage.setItem(tabStorageKey, `tab-${name}`);
    } catch {
      // Private browsing may disallow session storage.
    }
  }

  function selectDebugTab(chosen, { focus = false } = {}) {
    if (!chosen) {
      return;
    }
    const targetId = chosen.getAttribute('aria-controls');
    tabBtns.forEach(button => {
      const active = button === chosen;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      const panel = document.getElementById(button.getAttribute('aria-controls'));
      if (panel) {
        panel.hidden = !active;
        panel.classList.toggle('active', active);
      }
    });
    if (focus) {
      chosen.focus({ preventScroll: true });
    }
    chosen.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' });
    const name = targetId.replace(/^tab-/, '');
    rememberTab(name);
    document.dispatchEvent(new CustomEvent('debug-tab-selected', { detail: { name } }));
  }

  function nextTabIndex(key, index) {
    if (key === 'Home') {
      return 0;
    }
    if (key === 'End') {
      return tabBtns.length - 1;
    }
    const step = key === 'ArrowRight' ? 1 : -1;
    return (index + step + tabBtns.length) % tabBtns.length;
  }

  tabBtns.forEach((button, index) => {
    button.addEventListener('click', () => selectDebugTab(button));
    button.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        return;
      }
      event.preventDefault();
      selectDebugTab(tabBtns[nextTabIndex(event.key, index)], { focus: true });
    });
  });

  selectDebugTab(tabInAddress());
  window.addEventListener('popstate', () => selectDebugTab(tabInAddress()));
  window.addEventListener('hashchange', () => selectDebugTab(tabInAddress()));

  /* ── Stats bar ──────────────────────────────────────────────────────────── */
  function renderStats(run, total) {
    if (!statsBar) {
      return;
    }
    if (!run) {
      statsBar.innerHTML = '';
      return;
    }
    const checks = Array.isArray(run.checks) ? run.checks : [];
    const passed = checks.filter(c => c.ok).length;
    const failed = checks.filter(c => !c.ok).length;
    const warned = checks.filter(c => c.ok && c.warning).length;
    const untested = total - checks.length;

    statsBar.innerHTML = `
      <div class="sc-stat sc-stat--total">
        <span class="sc-stat-value">${escHtml(String(total))}</span>
        <span class="sc-stat-label">Total</span>
      </div>
      <div class="sc-stat sc-stat--pass">
        <span class="sc-stat-value">${escHtml(String(passed))}</span>
        <span class="sc-stat-label">Passing</span>
      </div>
      <div class="sc-stat sc-stat--fail">
        <span class="sc-stat-value">${escHtml(String(failed))}</span>
        <span class="sc-stat-label">Failing</span>
      </div>
      ${
        warned > 0
          ? `
      <div class="sc-stat sc-stat--warn">
        <span class="sc-stat-value">${escHtml(String(warned))}</span>
        <span class="sc-stat-label">Warnings</span>
      </div>`
          : ''
      }
      ${
        untested > 0
          ? `
      <div class="sc-stat sc-stat--skip">
        <span class="sc-stat-value">${escHtml(String(untested))}</span>
        <span class="sc-stat-label">Untested</span>
      </div>`
          : ''
      }`;
  }

  /* ── Summary card ───────────────────────────────────────────────────────── */
  function renderSummary(run) {
    if (!summaryEl) {
      return;
    }
    if (!run) {
      summaryEl.innerHTML = `
        <div class="sc-summary-card">
          <div class="sc-summary-meta">
            <p class="sc-summary-title">No runs recorded yet</p>
            <p class="sc-summary-subtitle">Select "Run all checks" to perform the first system check.</p>
          </div>
        </div>`;
      return;
    }

    const isPassed = run.status === 'pass';
    const badgeCls = isPassed ? 'sc-badge--pass' : 'sc-badge--fail';
    const icon = isPassed ? '✓' : '✗';
    const label = isPassed ? 'PASS' : 'FAIL';
    const checks = Array.isArray(run.checks) ? run.checks : [];
    const failed = checks.filter(c => !c.ok).length;
    const warned = checks.filter(c => c.ok && c.warning).length;
    const subtitle = isPassed
      ? `All ${checks.length} checks passed${warned > 0 ? ` (${warned} with warnings)` : ''} · ${fmtDate(run.startedAt)} · ${fmtDuration(run.durationMs)}`
      : `${failed} of ${checks.length} checks failed · ${fmtDate(run.startedAt)} · ${fmtDuration(run.durationMs)}`;

    const triggeredByHtml = run.triggeredBy
      ? `<div class="sc-summary-triggered">Triggered by: ${escHtml(run.triggeredBy.email || run.triggeredBy.id || 'unknown')}</div>`
      : '';

    summaryEl.innerHTML = `
      <div class="sc-summary-card">
        <div class="sc-badge ${escHtml(badgeCls)}" aria-hidden="true">${icon}</div>
        <div class="sc-summary-meta">
          <p class="sc-summary-title">${label}</p>
          <p class="sc-summary-subtitle">${escHtml(subtitle)}</p>
          ${triggeredByHtml}
        </div>
        <div class="sc-summary-env">${escHtml(run.environment || '')} &bull; ${escHtml(run.baseUrl || '')}</div>
      </div>`;
  }

  // Older stored runs have ok:false but no error string. Use the recorded
  // status, not the absence of error text, in every view of the same run.
  function presentResult(check) {
    if (!check.ok) {
      const http = Number.isInteger(check.statusCode) ? `HTTP ${check.statusCode}` : '';
      const reason = [http, check.error && check.error !== http ? check.error : '']
        .filter(Boolean)
        .join(': ');
      const label = reason ? `Failed: ${reason}` : 'Failed';
      return { icon: '✗', label, note: `<span class="sc-check-err">${escHtml(label)}</span>` };
    }
    if (check.warning) {
      return {
        icon: '⚠︎',
        label: 'Warning',
        note: `<span class="sc-check-warn" title="${escHtml(check.warning)}">WARN</span>`,
      };
    }
    return { icon: '✓', label: 'Pass', note: '<span class="sc-check-ok">OK</span>' };
  }

  /* ── Check detail list (overview tab) ──────────────────────────────────── */
  function renderChecks(run) {
    if (!checksListEl) {
      return;
    }
    if (!run || !Array.isArray(run.checks) || run.checks.length === 0) {
      checksListEl.innerHTML = `
        <div class="sc-empty">
          <p>No check details available</p>
        </div>`;
      return;
    }

    checksListEl.innerHTML = run.checks
      .map(c => {
        const codeStr =
          c.statusCode !== null && c.statusCode !== undefined ? String(c.statusCode) : '—';
        const result = presentResult(c);
        const redirectHtml =
          c.redirected && c.redirectUrl
            ? `<span class="sc-check-redirect" title="Redirected to: ${escHtml(c.redirectUrl)}">↪ redirect</span>`
            : '';
        return `
        <div class="sc-check-row${c.warning && c.ok ? ' sc-check-row--warn' : ''}"${c.ok && c.details?.authGate ? ' data-expected-auth-gate' : ''}>
          <span class="sc-check-status" role="img" aria-label="${escHtml(result.label)}">${result.icon}</span>
          <span class="sc-check-name">${escHtml(c.name)}</span>
          <span class="sc-check-type">${escHtml(c.type)}</span>
          <span class="sc-check-code">${escHtml(codeStr)}</span>
          <span class="sc-check-dur">${fmtDuration(c.durationMs)}</span>
          ${result.note}
          ${redirectHtml}
        </div>`;
      })
      .join('');
  }

  /* ── Coverage tab ───────────────────────────────────────────────────────── */
  const GROUP_LABELS = {
    infrastructure: 'Infrastructure',
    public: 'Public Pages',
    protected: 'Protected Pages',
    admin: 'Admin Pages',
    'api-public': 'Public APIs',
    'api-auth': 'Auth-Required APIs',
  };

  function coverageResultHtml(checkResult, result) {
    if (!checkResult) {
      return '<span class="sc-check-untested">Not yet tested</span>';
    }
    if (!checkResult.ok) {
      return result.note;
    }
    const codeStr =
      checkResult.statusCode !== null && checkResult.statusCode !== undefined
        ? String(checkResult.statusCode)
        : '—';
    if (checkResult.warning) {
      return `<span class="sc-check-warn" title="${escHtml(checkResult.warning)}">${escHtml(codeStr)} · ${fmtDuration(checkResult.durationMs)} · WARN</span>`;
    }
    return `<span class="sc-check-ok">${escHtml(codeStr)} · ${fmtDuration(checkResult.durationMs)}</span>`;
  }

  function renderCoverage() {
    if (!coverageEl || _readState !== 'confirmed') {
      return;
    }
    if (coverageRunTime) {
      coverageRunTime.textContent = _latestRun
        ? `Last run: ${fmtDate(_latestRun.startedAt)}.`
        : 'No run recorded yet — select "Run all checks" to test all.';
    }

    // Build result map from latest run
    const resultMap = {};
    if (_latestRun && Array.isArray(_latestRun.checks)) {
      _latestRun.checks.forEach(c => {
        resultMap[c.name] = c;
      });
    }

    // Apply filter
    const filtered = _catalog.filter(item => {
      if (_activeFilter === 'page') {
        return item.type === 'page';
      }
      if (_activeFilter === 'api') {
        return item.type === 'api';
      }
      if (_activeFilter === 'fail') {
        const checkResult = resultMap[item.name];
        return checkResult && !checkResult.ok;
      }
      if (_activeFilter === 'warn') {
        const checkResult = resultMap[item.name];
        return checkResult?.ok && checkResult.warning;
      }
      if (_activeFilter === 'untested') {
        return !resultMap[item.name];
      }
      return true;
    });

    if (filtered.length === 0) {
      coverageEl.innerHTML = `
        <div class="sc-empty">
          <p>No items match this filter.</p>
        </div>`;
      return;
    }

    // Group by group
    const groups = {};
    filtered.forEach(item => {
      if (!groups[item.group]) {
        groups[item.group] = [];
      }
      groups[item.group].push(item);
    });

    const ORDER = ['infrastructure', 'public', 'protected', 'admin', 'api-public', 'api-auth'];
    const orderIndex = grp => {
      const i = ORDER.indexOf(grp);
      return i === -1 ? 99 : i;
    };
    const sortedGroups = Object.keys(groups).sort((a, b) => orderIndex(a) - orderIndex(b));

    let html = '';
    sortedGroups.forEach(grp => {
      const label = GROUP_LABELS[grp] || escHtml(grp);
      const items = groups[grp];
      html += `<div class="sc-group-header">${label} <span style="font-weight:400;color:#566176;">(${items.length})</span></div>`;
      items.forEach(item => {
        const checkResult = resultMap[item.name];
        const result = checkResult ? presentResult(checkResult) : null;
        const resultHtml = coverageResultHtml(checkResult, result);
        html += `
          <div class="sc-check-row${checkResult?.warning && checkResult.ok ? ' sc-check-row--warn' : ''}">
            <span class="sc-check-status" role="img" aria-label="${escHtml(result ? result.label : 'Untested')}">${result ? result.icon : ''}</span>
            <span class="sc-check-name">${escHtml(item.name)}</span>
            <span class="sc-check-path">${escHtml(item.path)}</span>
            <span class="sc-check-group">${escHtml(item.group)}</span>
            ${resultHtml}
          </div>`;
      });
    });

    coverageEl.innerHTML = html;
  }

  /* ── Filter bar ─────────────────────────────────────────────────────────── */
  function setCoverageFilter(filter) {
    _activeFilter = filter;
    document
      .querySelectorAll('.sc-filter-btn')
      .forEach(button =>
        button.setAttribute('aria-pressed', String(button.dataset.filter === filter))
      );
    renderCoverage();
  }

  document.querySelectorAll('.sc-filter-btn').forEach(button => {
    button.addEventListener('click', () => setCoverageFilter(button.dataset.filter || 'all'));
  });

  /* ── History table ──────────────────────────────────────────────────────── */
  function renderHistory(runs) {
    if (!historyBody) {
      return;
    }
    if (!runs || runs.length === 0) {
      historyBody.innerHTML = `
        <tr><td colspan="7" class="sc-empty">
          <p>No run history yet</p>
        </td></tr>`;
      return;
    }

    historyBody.innerHTML = runs
      .map((run, idx) => {
        const checks = Array.isArray(run.checks) ? run.checks : [];
        const failed = checks.filter(c => !c.ok).length;
        const warned = checks.filter(c => c.ok && c.warning).length;
        const pillCls = run.status === 'pass' ? 'sc-pill--pass' : 'sc-pill--fail';
        const rowId = `sc-detail-${idx}`;
        const triggeredBy = run.triggeredBy
          ? escHtml(run.triggeredBy.email || run.triggeredBy.id || 'unknown')
          : '<span style="color:#566176;">scheduler</span>';

        const detailRows = checks
          .map(c => {
            const result = presentResult(c);
            const code =
              c.statusCode !== null && c.statusCode !== undefined ? String(c.statusCode) : '—';
            return `<tr>
          <td><span role="img" aria-label="${escHtml(result.label)}">${result.icon}</span> ${escHtml(c.name)}</td>
          <td>${escHtml(c.type)}</td>
          <td>${escHtml(code)}</td>
          <td>${fmtDuration(c.durationMs)}</td>
          <td>${result.note}</td>
        </tr>`;
          })
          .join('');

        return `
        <tr>
          <td><span class="sc-pill ${escHtml(pillCls)}">${escHtml((run.status || '').toUpperCase())}</span></td>
          <td>${escHtml(fmtDate(run.startedAt))}</td>
          <td>${fmtDuration(run.durationMs)}</td>
          <td>${escHtml(run.environment || '—')}</td>
          <td>${checks.length - failed}/${checks.length}${warned > 0 ? ` <span class="sc-check-warn">(${warned}⚠)</span>` : ''}</td>
          <td>${triggeredBy}</td>
          <td>
            <button class="ef-cta sc-expand-btn" type="button" aria-expanded="false" aria-controls="${escHtml(rowId)}" data-target="${escHtml(rowId)}">
              ▼ Details
            </button>
          </td>
        </tr>
        <tr id="${escHtml(rowId)}" class="sc-details-row hidden">
          <td colspan="7">
            <table style="width:100%;border-collapse:collapse;font-size:.8rem;">
              <thead><tr>
                <th style="text-align:left;padding:.25rem .5rem;">Check</th>
                <th>Type</th><th>Status</th><th>Duration</th><th>Result</th>
              </tr></thead>
              <tbody>${detailRows}</tbody>
            </table>
          </td>
        </tr>`;
      })
      .join('');
  }

  /* ── Copy/Download JSON ─────────────────────────────────────────────────── */
  function setupCopyBtn() {
    if (!copyBtn) {
      return;
    }
    copyBtn.addEventListener('click', () => {
      if (copyBtn.disabled || _readState !== 'confirmed' || !_latestRun) {
        return;
      }
      const exportedRun = _latestRun;
      const json = JSON.stringify(exportedRun, null, 2);
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(json)
          .then(() => {
            copyBtn.textContent = 'Copied!';
            setTimeout(() => {
              copyBtn.innerHTML =
                '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg> Copy JSON';
            }, 2000);
          })
          .catch(() => {
            if (!copyBtn.disabled && _latestRun === exportedRun) {
              downloadJson(json);
            }
          });
      } else {
        downloadJson(json);
      }
    });
  }

  function downloadJson(json) {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const downloadLink = document.createElement('a');
    downloadLink.href = url;
    downloadLink.download = `system-check-run-${Date.now()}.json`;
    document.body.appendChild(downloadLink);
    downloadLink.click();
    document.body.removeChild(downloadLink);
    URL.revokeObjectURL(url);
  }

  /* ── Results navigation and confirmed reads ─────────────────────────────── */
  if (failuresBtn) {
    failuresBtn.addEventListener('click', () => {
      if (failuresBtn.disabled) {
        return;
      }
      setCoverageFilter('fail');
      selectDebugTab(tabForName('coverage'), { focus: true });
    });
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadData());
  }

  function updateDataActions() {
    const current = _readState === 'confirmed' && !_running;
    if (copyBtn) {
      copyBtn.style.display = _latestRun || _lastKnownRunAt ? '' : 'none';
      copyBtn.disabled = !current || !_latestRun;
    }
    if (failuresBtn) {
      const failed = current && _latestRun?.checks.some(check => !check.ok);
      failuresBtn.style.display = failed ? '' : 'none';
      failuresBtn.disabled = !failed;
    }
    if (refreshBtn) {
      refreshBtn.disabled = _reading || _running;
    }
    if (runBtn) {
      runBtn.disabled = _reading || _running;
    }
  }

  function unavailableRead(state) {
    _readState = state;
    _catalog = [];
    _latestRun = null;
    renderStats(null);
    const pending = state === 'loading';
    const title = pending ? 'Loading saved results…' : 'Results unavailable';
    const lastKnown = _lastKnownRunAt
      ? `Last confirmed run: ${fmtDate(_lastKnownRunAt)}.`
      : 'No previously confirmed run.';
    const message = pending ? title : `${title}. ${lastKnown} Refresh results to retry.`;
    if (dataStatus) {
      dataStatus.textContent = message;
    }
    if (summaryEl) {
      summaryEl.innerHTML = `<div class="sc-summary-card"><div class="sc-summary-meta"><p class="sc-summary-title">${title}</p><p class="sc-summary-subtitle">${escHtml(lastKnown)}</p></div></div>`;
    }
    if (checksListEl) {
      checksListEl.innerHTML = `<div class="sc-empty"><p>${title}</p></div>`;
    }
    if (historyBody) {
      historyBody.innerHTML = `<tr><td colspan="7" class="sc-empty"><p>${title}</p></td></tr>`;
    }
    if (coverageEl) {
      coverageEl.innerHTML = `<div class="sc-empty"><p>${title}</p></div>`;
    }
    if (coverageRunTime) {
      coverageRunTime.textContent = message;
    }
    updateDataActions();
  }

  function validChecks(checks) {
    return (
      Array.isArray(checks) &&
      checks.every(
        check => check && typeof check.name === 'string' && typeof check.ok === 'boolean'
      )
    );
  }

  function validRun(run) {
    return (
      run &&
      ['pass', 'fail'].includes(run.status) &&
      typeof run.startedAt === 'string' &&
      Number.isFinite(Date.parse(run.startedAt)) &&
      validChecks(run.checks)
    );
  }

  function validResults(catalogData, runsData) {
    return (
      Array.isArray(catalogData?.catalog) &&
      Array.isArray(runsData?.runs) &&
      catalogData.catalog.every(item => item && typeof item.name === 'string') &&
      runsData.runs.every(validRun)
    );
  }

  async function loadData() {
    if (_reading) {
      return false;
    }
    _reading = true;
    unavailableRead('loading');
    let confirmed = false;
    try {
      const [catalogData, runsData] = await Promise.all([
        AdminShared.api(CATALOG_URL),
        AdminShared.api(`${API_URL}?limit=30`),
      ]);
      if (!validResults(catalogData, runsData)) {
        throw new Error('Invalid saved results response');
      }
      _catalog = catalogData.catalog;
      const runs = runsData.runs;
      _latestRun = runs[0] || null;
      _readState = 'confirmed';
      if (dataStatus) {
        dataStatus.textContent = '';
      }
      renderStats(_latestRun, _catalog.length);
      renderSummary(_latestRun);
      renderChecks(_latestRun);
      renderCoverage();
      renderHistory(runs);
      _lastKnownRunAt = _latestRun?.startedAt || null;
      confirmed = true;
    } catch {
      unavailableRead('unavailable');
    } finally {
      _reading = false;
      updateDataActions();
    }
    return confirmed;
  }

  function setRunStatus(msg, isError) {
    if (!runStatus) {
      return;
    }
    runStatus.textContent = msg;
    runStatus.style.color = isError ? 'var(--color-danger, #dc2626)' : '';
  }

  async function triggerRun() {
    if (!runBtn || _running || _reading) {
      return;
    }
    _running = true;
    runBtn.disabled = true;
    updateDataActions();
    setRunStatus('Running checks…', false);

    try {
      const result = await AdminShared.adminFetch(RUN_URL, { method: 'POST' });

      if (result && result.status === 409) {
        setRunStatus('A run is already in progress — please wait and refresh.', true);
        return;
      }

      if (result && result.status === 403) {
        setRunStatus('CSRF token missing or invalid. Please refresh the page and try again.', true);
        return;
      }

      setRunStatus('Run complete. Refreshing…', false);
      const confirmed = await loadData();
      setRunStatus(
        confirmed ? '' : 'Latest results could not be confirmed. Refresh results to retry.',
        !confirmed
      );
    } catch (err) {
      const status = err?.status;
      if (status === 409) {
        setRunStatus('A run is already in progress — please wait and refresh.', true);
      } else if (status === 403) {
        setRunStatus('CSRF token missing or invalid. Please refresh the page and try again.', true);
      } else {
        setRunStatus(`✗ Error: ${err.message || 'Run failed. Check server logs.'}`, true);
      }
    } finally {
      _running = false;
      runBtn.disabled = false;
      updateDataActions();
    }
  }

  /* ── Account Tools tab ──────────────────────────────────────────────────── */

  async function initAcctTools() {
    const statusEl = document.getElementById('sc-acct-status');
    const bodyEl = document.getElementById('sc-acct-body');
    if (!statusEl) {
      return;
    }

    statusEl.innerHTML = '<p style="color:#566176;">Checking debug route status…</p>';

    try {
      const status = await AdminShared.api(DEBUG_STATUS_URL);

      if (status.enabled) {
        statusEl.innerHTML = `
          <div class="sc-info-banner sc-info-banner--ok" role="status">
            ✓ Emergency account tools are <strong>enabled</strong> (${escHtml(status.environment)} environment).
          </div>`;
        if (bodyEl) {
          bodyEl.hidden = false;
          wireAcctForms();
        }
      } else {
        statusEl.innerHTML = `
          <div class="sc-info-banner sc-info-banner--disabled" role="status">
            <strong>Account tools are disabled.</strong><br>
            ${escHtml(status.disabledReason || '')}<br>
            <span style="color:#3d4955;">${escHtml(status.enableInstructions || '')}</span>
          </div>`;
      }
    } catch (err) {
      statusEl.innerHTML = `
        <div class="sc-info-banner sc-info-banner--error" role="alert">
          ⚠︎ Could not check debug route status: ${escHtml(err.message || 'Unknown error')}
        </div>`;
    }
  }

  function showResult(el, data, isError) {
    if (!el) {
      return;
    }
    if (isError) {
      el.innerHTML = `<div class="sc-acct-result--error" role="alert">✗ ${escHtml(typeof data === 'string' ? data : JSON.stringify(data))}</div>`;
    } else {
      el.innerHTML = `<pre class="sc-acct-json">${escHtml(JSON.stringify(data, null, 2))}</pre>`;
    }
  }

  async function acctPost(path, body) {
    const res = await AdminShared.adminFetch(`${DEBUG_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res;
  }

  function wireAcctForms() {
    // Lookup
    const lookupForm = document.getElementById('sc-form-lookup');
    const lookupResult = document.getElementById('sc-lookup-result');
    if (lookupForm) {
      lookupForm.addEventListener('submit', async e => {
        e.preventDefault();
        const email = lookupForm.querySelector('[name="email"]').value.trim();
        if (!email) {
          return;
        }
        lookupResult.textContent = 'Looking up…';
        try {
          const data = await AdminShared.api(
            `${DEBUG_BASE_URL}/user?email=${encodeURIComponent(email)}`
          );
          showResult(lookupResult, data, false);
        } catch (err) {
          showResult(lookupResult, err.message || 'Lookup failed', true);
        }
      });
    }

    // Verify user
    const verifyForm = document.getElementById('sc-form-verify');
    const verifyResult = document.getElementById('sc-verify-result');
    if (verifyForm) {
      verifyForm.addEventListener('submit', async e => {
        e.preventDefault();
        const email = verifyForm.querySelector('[name="email"]').value.trim();
        if (!email) {
          return;
        }
        const confirmed = await AdminShared.confirm(
          `Force-verify the email address for "${email}"?\n\nThis will mark the account as verified and clear any verification token. This action is audit-logged.`
        );
        if (!confirmed) {
          return;
        }
        verifyResult.textContent = 'Verifying…';
        try {
          const data = await acctPost('/verify-user', { email });
          showResult(verifyResult, data, false);
        } catch (err) {
          showResult(verifyResult, err.message || 'Verify failed', true);
        }
      });
    }

    // Fix password
    const fixpwForm = document.getElementById('sc-form-fixpw');
    const fixpwResult = document.getElementById('sc-fixpw-result');
    if (fixpwForm) {
      fixpwForm.addEventListener('submit', async e => {
        e.preventDefault();
        const email = fixpwForm.querySelector('[name="email"]').value.trim();
        const newPassword = fixpwForm.querySelector('[name="newPassword"]').value;
        if (!email || !newPassword) {
          return;
        }
        if (newPassword.length < 8) {
          showResult(fixpwResult, 'Password must be at least 8 characters.', true);
          return;
        }
        const confirmed = await AdminShared.confirm(
          `Set a new password for "${email}"?\n\nThis is an emergency operation and is audit-logged. The user will need to use this new password to log in.`
        );
        if (!confirmed) {
          return;
        }
        fixpwResult.textContent = 'Updating password…';
        try {
          // Send email and password; never log password client-side
          const data = await acctPost('/fix-password', { email, newPassword });
          // Clear the password field immediately after submission
          fixpwForm.querySelector('[name="newPassword"]').value = '';
          showResult(fixpwResult, { ok: data.ok, message: data.message, email: data.email }, false);
        } catch (err) {
          fixpwForm.querySelector('[name="newPassword"]').value = '';
          showResult(fixpwResult, err.message || 'Fix password failed', true);
        }
      });
    }

    // Test email
    const emailForm = document.getElementById('sc-form-email');
    const emailResult = document.getElementById('sc-email-result');
    if (emailForm) {
      emailForm.addEventListener('submit', async e => {
        e.preventDefault();
        const email = emailForm.querySelector('[name="email"]').value.trim();
        if (!email) {
          return;
        }
        emailResult.textContent = 'Sending test email…';
        try {
          const data = await acctPost('/test-email', { email });
          showResult(emailResult, data, false);
        } catch (err) {
          showResult(emailResult, err.message || 'Email test failed', true);
        }
      });
    }

    // Login test
    const loginForm = document.getElementById('sc-form-login');
    const loginResult = document.getElementById('sc-login-result');
    if (loginForm) {
      loginForm.addEventListener('submit', async e => {
        e.preventDefault();
        const email = loginForm.querySelector('[name="email"]').value.trim();
        const password = loginForm.querySelector('[name="password"]').value;
        if (!email || !password) {
          return;
        }
        loginResult.textContent = 'Testing login…';
        try {
          const data = await acctPost('/login-test', { email, password });
          // Clear password immediately; never show it in output
          loginForm.querySelector('[name="password"]').value = '';
          // Strip password from any response before display (defensive)
          const safe = { ...data };
          delete safe.password;
          showResult(loginResult, safe, false);
        } catch (err) {
          loginForm.querySelector('[name="password"]').value = '';
          showResult(loginResult, err.message || 'Login test failed', true);
        }
      });
    }

    // Audit users
    const auditBtn = document.getElementById('sc-audit-users-btn');
    const auditResult = document.getElementById('sc-audit-result');
    if (auditBtn) {
      auditBtn.addEventListener('click', async () => {
        const confirmed = await AdminShared.confirm(
          'Run a full user audit? This will scan all user records for issues and is audit-logged.'
        );
        if (!confirmed) {
          return;
        }
        auditBtn.disabled = true;
        if (auditResult) {
          auditResult.textContent = 'Running audit…';
        }
        try {
          const data = await acctPost('/audit-users', {});
          showResult(auditResult, data, false);
        } catch (err) {
          showResult(auditResult, err.message || 'Audit failed', true);
        } finally {
          auditBtn.disabled = false;
        }
      });
    }
  }

  /* ── Bootstrap ──────────────────────────────────────────────────────────── */
  if (runBtn) {
    runBtn.addEventListener('click', () => triggerRun());
  }

  setupCopyBtn();

  // Delegated expand/collapse for history rows
  if (historyBody) {
    historyBody.addEventListener('click', e => {
      const btn = e.target.closest('.sc-expand-btn');
      if (!btn) {
        return;
      }
      const targetId = btn.getAttribute('data-target');
      const row = targetId ? document.getElementById(targetId) : null;
      if (!row) {
        return;
      }
      const isOpen = row.classList.toggle('hidden') === false;
      btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      btn.textContent = isOpen ? '▲ Hide' : '▼ Details';
    });
  }

  // ---------------------------------------------------------------------------
  // Webhooks tab — "Test All Webhooks"
  // ---------------------------------------------------------------------------

  /**
   * Icons / badge colours for webhook test results.
   */
  const WEBHOOK_ICONS = {
    pass: '✓',
    warn: '⚠︎',
    fail: '✗',
    unconfigured: '',
  };

  function webhookSummaryText(summary, allOk, unconfiguredCount) {
    if (allOk && summary && summary.configured === 0) {
      return `No webhooks configured (${summary.total} integration${summary.total !== 1 ? 's' : ''} in catalog)`;
    }
    if (allOk) {
      const suffix = unconfiguredCount > 0 ? ` (${unconfiguredCount} not configured)` : '';
      return `✓ All ${summary.configured} configured webhook${summary.configured !== 1 ? 's' : ''} passed${suffix}`;
    }
    const suffix = unconfiguredCount > 0 ? ` — ${unconfiguredCount} not configured` : '';
    return `${summary.passed} / ${summary.configured} configured webhook${summary.configured !== 1 ? 's' : ''} passed${suffix}`;
  }

  /**
   * Render the webhook test results into #sc-webhooks-result.
   * @param {Array} results - Array of { name, label, path, configured, ok, status, details } objects.
   * @param {Object} summary - { total, configured, passed }
   * @param {boolean} serverOk - The top-level ok flag returned by the server.
   */
  function renderWebhookResults(results, summary, serverOk) {
    const el = document.getElementById('sc-webhooks-result');
    if (!el) {
      return;
    }

    const rows = results
      .map(r => {
        let icon = WEBHOOK_ICONS.pass;
        let statusLabel = 'OK';
        if (!r.configured) {
          icon = WEBHOOK_ICONS.unconfigured;
          statusLabel = 'Not configured';
        } else if (r.ok === false) {
          icon = WEBHOOK_ICONS.fail;
          statusLabel = 'Failed';
        } else if (r.ok === null) {
          icon = WEBHOOK_ICONS.warn;
          statusLabel = 'Skipped';
        }

        // Prefer label over name; show path as a hint when available
        const displayName = escHtml(r.label || r.name);
        const pathHint = r.path
          ? `<br><span style="font-weight:normal;color:#566176;font-size:.8em;">${escHtml(r.path)}</span>`
          : '';
        const detail = escHtml(r.details || r.error || '');
        return `
          <tr>
            <td style="white-space:nowrap;">${icon} <strong>${displayName}</strong>${pathHint}</td>
            <td>${statusLabel}</td>
            <td style="color:var(--color-text-muted,#566176);font-size:.875em;">${detail}</td>
          </tr>`;
      })
      .join('');

    // Use the server-provided ok flag when available; fall back to local calculation
    const allOk =
      typeof serverOk === 'boolean'
        ? serverOk
        : summary && (summary.configured === 0 || summary.passed === summary.configured);
    const summaryClass = allOk ? 'sc-info-banner--ok' : 'sc-info-banner--error';
    const unconfiguredCount =
      summary && summary.total !== null && summary.configured !== null
        ? summary.total - summary.configured
        : 0;
    const summaryText = webhookSummaryText(summary, allOk, unconfiguredCount);

    el.innerHTML = `
      <div class="sc-info-banner ${summaryClass}" role="status" style="margin-bottom:1rem;">
        ${summaryText}
      </div>
      <div class="card" style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;">
          <thead>
            <tr>
              <th style="text-align:left;padding:.5rem .75rem;border-bottom:1px solid var(--color-border,#e8e5de);">Integration</th>
              <th style="text-align:left;padding:.5rem .75rem;border-bottom:1px solid var(--color-border,#e8e5de);">Status</th>
              <th style="text-align:left;padding:.5rem .75rem;border-bottom:1px solid var(--color-border,#e8e5de);">Details</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  /**
   * Initialise the Webhooks tab — wire the "Test All Webhooks" button.
   */
  function initWebhooksTab() {
    const btn = document.getElementById('sc-test-webhooks-btn');
    const resultEl = document.getElementById('sc-webhooks-result');
    if (!btn) {
      return;
    }

    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Testing…';
      if (resultEl) {
        resultEl.innerHTML = '<p style="color:#566176;">Running webhook tests…</p>';
      }

      try {
        const data = await AdminShared.adminFetch(`${DEBUG_BASE_URL}/test-webhooks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        // Guard against unexpected non-object responses
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('Unexpected response from server — please try again.');
        }
        renderWebhookResults(data.results || [], data.summary || {}, data.ok);
      } catch (err) {
        if (resultEl) {
          // Produce a friendly message; avoid secondary TypeError if err.message is empty
          const msg = err?.message || 'Webhook test failed — please try again.';
          resultEl.innerHTML = `<div class="sc-info-banner sc-info-banner--error" role="alert">⚠︎ ${escHtml(msg)}</div>`;
        }
      } finally {
        btn.disabled = false;
        btn.innerHTML =
          '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg> Test All Webhooks';
      }
    });
  }

  function init() {
    loadData();
    initAcctTools();
    initWebhooksTab();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
