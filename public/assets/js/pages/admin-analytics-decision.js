'use strict';
(function () {
  const SUMMARY_ENDPOINT = '/api/v1/analytics/behaviour/admin/summary';
  const HOMEPAGE_MANAGER_ENDPOINT = '/api/v1/admin/homepage/manager';
  const state = {
    current: null,
    previous: null,
    status: null,
    manager: null,
    report: null,
    currentCoverage: null,
    previousCoverage: null,
    comparisonTiming: null,
  };
  // Separate server summaries are cached independently for 15s. Allow a
  // small disclosed boundary drift, but never compare materially shifted windows.
  const MAX_COMPARISON_DRIFT_MS = 30000;

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function knownMetric(value) {
    return Number.isFinite(value) && value >= 0;
  }

  function formatNumber(value) {
    return knownMetric(value) ? new Intl.NumberFormat('en-GB').format(value) : '—';
  }

  function formatDuration(seconds) {
    if (!knownMetric(seconds)) {
      return '—';
    }
    const total = Math.round(seconds);
    if (total < 60) {
      return `${total}s`;
    }
    const minutes = Math.floor(total / 60);
    const remainder = total % 60;
    return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
  }

  function formatPercent(value) {
    return knownMetric(value) ? `${value.toFixed(1)}%` : '—';
  }

  function reportingDays() {
    return Number(document.getElementById('behaviourAnalyticsRange')?.value) || 30;
  }

  function requestedPreviousWindow() {
    if (state.previous?.window) {
      return state.previous.window;
    }
    const end = Date.parse(state.current.window.start);
    return {
      start: new Date(end - state.current.periodDays * 86400000).toISOString(),
      end: new Date(end).toISOString(),
    };
  }

  function coverageRange(label, window, coverage, confirmed = true) {
    const fmt = state.report.coverageDate;
    const requested = `${label}: requested ${fmt(window.start)} to ${fmt(window.end)} UTC`;
    if (!confirmed) {
      return `${requested} · report not confirmed`;
    }
    if (coverage.state === 'unknown' || coverage.state === 'none') {
      return `${requested} · ${coverage.state === 'none' ? 'no confirmed retained coverage' : 'retained coverage unknown'}`;
    }
    return `${requested} · retained ${fmt(coverage.start)} to ${fmt(coverage.end)} UTC (${coverage.state})`;
  }

  function comparisonTiming(current, previous) {
    if (!previous) {
      return { state: 'unavailable', gapMs: null, usable: false };
    }
    const gapMs = Date.parse(current.window.start) - Date.parse(previous.window.end);
    if (!Number.isFinite(gapMs)) {
      return { state: 'unavailable', gapMs: null, usable: false };
    }
    const usable = Math.abs(gapMs) <= MAX_COMPARISON_DRIFT_MS;
    return {
      state: usable ? (gapMs === 0 ? 'adjacent' : 'near-adjacent') : 'misaligned',
      gapMs,
      usable,
    };
  }

  function timingNote(timing) {
    if (!timing.gapMs) {
      return '';
    }
    const seconds = Math.abs(timing.gapMs) / 1000;
    const boundary = `${seconds}s ${timing.gapMs < 0 ? 'overlap' : 'gap'}`;
    return timing.usable
      ? `Comparison windows near-adjacent: ${boundary} (actual report boundaries shown).`
      : `Previous reporting window is not adjacent: ${boundary}; comparison withheld.`;
  }

  function canCompare() {
    return (
      state.currentCoverage?.state === 'full' &&
      state.previousCoverage?.state === 'full' &&
      state.comparisonTiming?.usable === true
    );
  }

  function buildSection() {
    const section = document.createElement('section');
    section.id = 'analyticsDecisionSection';
    section.className = 'container analytics-decision-section';
    section.setAttribute('aria-labelledby', 'analyticsDecisionTitle');
    section.innerHTML = `
      <div class="analytics-decision-header">
        <div><h2 id="analyticsDecisionTitle">Period comparison</h2><p id="analyticsReportWindow" aria-live="polite"></p><div id="analyticsCoverageSummary" aria-live="polite"></div></div>
        <button id="analyticsExportCsv" disabled type="button" class="btn-secondary">Export current period CSV</button>
      </div>
      <div id="analyticsComparisonGrid" class="analytics-comparison-grid" aria-label="Current versus previous period"><div class="analytics-decision-empty">Loading period comparison…</div></div>
      <div class="analytics-decision-grid analytics-decision-grid--two">
        <article class="analytics-decision-card">
          <div class="analytics-decision-card__header"><div><h3>Completed actions by type</h3></div><strong id="analyticsConversionRate">—</strong></div>
          <p class="analytics-decision-card__intro">Actions and unique converting sessions are counted separately.</p>
          <div id="analyticsConversionBreakdown" class="analytics-decision-list"><div class="analytics-decision-empty">Loading conversions…</div></div>
        </article>
        <article class="analytics-decision-card">
          <div class="analytics-decision-card__header"><div><h3>Live and preview homepages</h3></div><strong id="analyticsActiveHomepage">—</strong></div>
          <p class="analytics-decision-card__intro">Preview paths identify the version. Historic live visits stay labelled live, even when the active version changes.</p>
          <div id="analyticsHomepageTable" class="analytics-decision-table-wrap"><div class="analytics-decision-empty">Loading homepage performance…</div></div>
        </article>
      </div>
      <div class="analytics-decision-grid analytics-decision-grid--two">
        <article class="analytics-decision-card"><div class="analytics-decision-card__header"><div><h3>Trade business signals</h3></div></div><div id="analyticsSupplierPerformance" class="analytics-decision-table-wrap"><div class="analytics-decision-empty">Loading supplier signals…</div></div></article>
        <article class="analytics-decision-card"><div class="analytics-decision-card__header"><div><h3>Service signals</h3></div></div><div id="analyticsPackagePerformance" class="analytics-decision-table-wrap"><div class="analytics-decision-empty">Loading package signals…</div></div></article>
      </div>
      <article class="analytics-decision-card analytics-definition-card"><div class="analytics-decision-card__header"><div><h3>Definitions and limits</h3></div></div><div id="analyticsDefinitions" class="analytics-definition-grid"><div class="analytics-decision-empty">Loading definitions…</div></div></article>`;
    return section;
  }

  function ensureSection() {
    let section = document.getElementById('analyticsDecisionSection');
    if (section) {
      return section;
    }
    const behaviour = document.getElementById('behaviourAnalyticsSection');
    if (!behaviour?.parentNode) {
      return null;
    }
    section = buildSection();
    behaviour.insertAdjacentElement('afterend', section);
    document.getElementById('analyticsExportCsv')?.addEventListener('click', exportCsv);
    return section;
  }

  function delta(current, previous, lowerIsBetter) {
    const currentValue = current;
    const previousValue = previous;
    if (previousValue === 0) {
      return {
        label: currentValue === 0 ? 'No change' : 'New activity',
        tone: currentValue === 0 ? 'neutral' : lowerIsBetter ? 'warning' : 'positive',
      };
    }
    const change = ((currentValue - previousValue) / Math.abs(previousValue)) * 100;
    const improved = lowerIsBetter ? change < 0 : change > 0;
    return {
      label: `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`,
      tone: Math.abs(change) < 0.05 ? 'neutral' : improved ? 'positive' : 'warning',
    };
  }

  function comparisonCard(label, current, previous, formatter, lowerIsBetter, comparisonAvailable) {
    const currentKnown = knownMetric(current);
    const comparable = comparisonAvailable && currentKnown && knownMetric(previous);
    const change = comparable ? delta(current, previous, lowerIsBetter) : null;
    return `<article class="analytics-comparison-card" data-tone="${change?.tone || 'neutral'}"><span>${escapeHtml(label)}</span><strong>${currentKnown ? escapeHtml(formatter(current)) : '—'}</strong><small>${
      comparable
        ? `<b>${escapeHtml(change.label)}</b> vs previous period · ${escapeHtml(formatter(previous))}`
        : comparisonAvailable
          ? 'Metric unavailable for comparison'
          : 'Comparison unavailable'
    }</small></article>`;
  }

  function comparisonUnavailableReason(currentCoverage) {
    if (currentCoverage === 'partial') {
      return 'Current figures reflect partial retained history only.';
    }
    if (currentCoverage !== 'full') {
      return 'Current retained coverage is unavailable; summary figures are withheld.';
    }
    if (state.comparisonTiming.state === 'misaligned') {
      return 'Previous reporting window is not adjacent; comparison withheld.';
    }
    return 'Previous retained coverage is incomplete or unavailable.';
  }

  function renderComparisons(current, previous) {
    const grid = document.getElementById('analyticsComparisonGrid');
    if (!grid) {
      return;
    }
    const days = current.periodDays;
    const currentCoverage = state.currentCoverage.state;
    const comparisonAvailable = canCompare();
    const currentTotals = current.totals || {};
    const previousTotals = previous?.totals || {};
    const currentConversions = current.decision?.conversions || {};
    const previousConversions = previous?.decision?.conversions || {};
    const currentUsable = currentCoverage === 'full' || currentCoverage === 'partial';
    const warning = comparisonAvailable
      ? ''
      : `<div class="analytics-decision-empty analytics-comparison-warning"><strong>Previous ${days}-day comparison unavailable.</strong> ${comparisonUnavailableReason(currentCoverage)}</div>`;
    if (!currentUsable) {
      grid.innerHTML = warning;
      return;
    }
    grid.innerHTML =
      warning +
      [
        comparisonCard(
          'Sessions',
          currentTotals.sessions,
          previousTotals.sessions,
          formatNumber,
          false,
          comparisonAvailable
        ),
        comparisonCard(
          'Page views',
          currentTotals.pageViews,
          previousTotals.pageViews,
          formatNumber,
          false,
          comparisonAvailable
        ),
        comparisonCard(
          'Average active time',
          currentTotals.avgActiveSecondsPerSession,
          previousTotals.avgActiveSecondsPerSession,
          formatDuration,
          false,
          comparisonAvailable
        ),
        comparisonCard(
          'Engaged sessions',
          currentTotals.engagedSessionRate,
          previousTotals.engagedSessionRate,
          formatPercent,
          false,
          comparisonAvailable
        ),
        comparisonCard(
          'Converting sessions',
          currentConversions.uniqueSessions,
          previousConversions.uniqueSessions,
          formatNumber,
          false,
          comparisonAvailable
        ),
        comparisonCard(
          'Browser errors',
          currentTotals.clientErrors,
          previousTotals.clientErrors,
          formatNumber,
          true,
          comparisonAvailable
        ),
      ].join('');
  }

  function renderConversions(decision) {
    const conversions = decision?.conversions || {};
    const rate = document.getElementById('analyticsConversionRate');
    if (rate) {
      rate.textContent = `${formatNumber(conversions.uniqueSessions)} sessions · ${formatPercent(conversions.sessionRate)}`;
    }
    const container = document.getElementById('analyticsConversionBreakdown');
    if (!container) {
      return;
    }
    if (!Array.isArray(conversions.byType)) {
      container.textContent = 'Conversion data unavailable for this period.';
      return;
    }
    const rows = conversions.byType;
    container.innerHTML = rows.length
      ? rows
          .map(
            row =>
              `<div class="analytics-decision-list__row"><span>${escapeHtml(row.label)}</span><strong>${formatNumber(row.count)}</strong></div>`
          )
          .join('')
      : '<div class="analytics-decision-empty">No completed conversion actions in this period.</div>';
  }

  function renderHomepage(decision) {
    const active =
      state.manager?.manager?.activeVersion || state.manager?.activeVersion || 'unknown';
    const badge = document.getElementById('analyticsActiveHomepage');
    if (badge) {
      badge.textContent =
        active === 'unknown'
          ? 'Active version unavailable'
          : `${String(active).toUpperCase()} currently live`;
    }
    const container = document.getElementById('analyticsHomepageTable');
    if (!container) {
      return;
    }
    if (!Array.isArray(decision?.homepagePerformance)) {
      container.textContent = 'Homepage behaviour data unavailable for this period.';
      return;
    }
    const rows = decision.homepagePerformance;
    container.innerHTML = rows.length
      ? `<table class="analytics-decision-table"><thead><tr><th>Homepage path</th><th>Views</th><th>Sessions</th><th>Avg active</th><th>Engaged</th><th>Exit</th><th>Bounce</th></tr></thead><tbody>${rows.map(row => `<tr><td><strong>${escapeHtml(row.label)}</strong><small>${escapeHtml((row.paths || []).join(', '))}</small></td><td>${formatNumber(row.views)}</td><td>${formatNumber(row.sessions)}</td><td>${formatDuration(row.avgActiveSeconds)}</td><td>${formatPercent(row.engagedRate)}</td><td>${formatPercent(row.exitRate)}</td><td>${formatPercent(row.bounceRate)}</td></tr>`).join('')}</tbody></table>`
      : '<div class="analytics-decision-empty">No homepage behaviour data in this period.</div>';
  }

  function entityLink(type, id) {
    return type === 'supplier'
      ? `/admin-supplier-detail?id=${encodeURIComponent(id)}`
      : `/package/${encodeURIComponent(id)}`;
  }

  function renderEntities(elementId, rows, type) {
    const container = document.getElementById(elementId);
    if (!container) {
      return;
    }
    if (!Array.isArray(rows)) {
      container.textContent = `Measured ${type} data unavailable for this period.`;
      return;
    }
    const data = rows;
    container.innerHTML = data.length
      ? `<table class="analytics-decision-table"><thead><tr><th>${type === 'supplier' ? 'Supplier' : 'Package'}</th><th>Views</th><th>Saves</th><th>Enquiries</th><th>Rate</th></tr></thead><tbody>${data.map(row => `<tr><td><a href="${escapeHtml(entityLink(type, row.id))}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.id)}</a><small>${formatNumber(row.sessions)} measured sessions</small></td><td>${formatNumber(row.views)}</td><td>${formatNumber(row.saves)}</td><td>${formatNumber(row.enquiries)}</td><td>${formatPercent(row.enquiryRate)}</td></tr>`).join('')}</tbody></table>`
      : `<div class="analytics-decision-empty">No ${escapeHtml(type)} IDs were attached to measured actions in this period.</div>`;
  }

  function renderDefinitions(decision) {
    const container = document.getElementById('analyticsDefinitions');
    if (!container) {
      return;
    }
    const labels = {
      conversions: 'Conversions',
      sessions: 'Sessions',
      homepage: 'Homepage versions',
      consent: 'Traffic coverage',
      marketplace: 'Marketplace rates',
    };
    container.innerHTML = Object.entries(decision?.definitions || {})
      .map(
        ([key, value]) =>
          `<div><strong>${escapeHtml(labels[key] || key)}</strong><p>${escapeHtml(value)}</p></div>`
      )
      .join('');
  }

  function csvCell(value) {
    let text = String(value === undefined || value === null ? '' : value);
    if (/^\s*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) {
      text = `'${text}`;
    }
    return `"${text.replace(/"/g, '""')}"`;
  }

  function exportCsv() {
    if (
      !state.current ||
      state.report !== window.AdminBehaviourReport ||
      state.current.periodDays !== reportingDays() ||
      !['full', 'partial'].includes(state.currentCoverage?.state)
    ) {
      return;
    }
    const { periodDays, window: period } = state.current;
    const rows = [
      ['section', 'label', 'value', 'secondary_value'],
      ['period', 'days', periodDays, ''],
      ['period', 'start_utc_inclusive', period.start, ''],
      ['period', 'end_utc_exclusive', period.end, ''],
      ['period', 'retained_coverage_state', state.currentCoverage.state, ''],
      [
        'period',
        'available_start_utc_inclusive',
        new Date(state.currentCoverage.start).toISOString(),
        '',
      ],
      [
        'period',
        'available_end_utc_exclusive',
        new Date(state.currentCoverage.end).toISOString(),
        '',
      ],
      [
        'period',
        'coverage_note',
        'Observed retained records only; collection continuity not verified',
        '',
      ],
      ['previous_period', 'requested_start_utc_inclusive', requestedPreviousWindow().start, ''],
      ['previous_period', 'requested_end_utc_exclusive', requestedPreviousWindow().end, ''],
      ['previous_period', 'report_confirmed', Boolean(state.previous), ''],
      ['previous_period', 'comparison_alignment', state.comparisonTiming.state, ''],
      ['previous_period', 'boundary_gap_ms', state.comparisonTiming.gapMs ?? '', ''],
      ['previous_period', 'comparison_available', canCompare(), ''],
      ['previous_period', 'retained_coverage_state', state.previousCoverage.state, ''],
      [
        'previous_period',
        'available_start_utc_inclusive',
        state.previousCoverage.start === null
          ? ''
          : new Date(state.previousCoverage.start).toISOString(),
        '',
      ],
      [
        'previous_period',
        'available_end_utc_exclusive',
        state.previousCoverage.end === null
          ? ''
          : new Date(state.previousCoverage.end).toISOString(),
        '',
      ],
    ];
    Object.entries(state.current.totals || {}).forEach(([key, value]) =>
      rows.push(['totals', key, value, ''])
    );
    (state.current.decision?.conversions?.byType || []).forEach(row =>
      rows.push(['conversion', row.label, row.count, row.event])
    );
    (state.current.decision?.homepagePerformance || []).forEach(row =>
      rows.push(['homepage', row.label, row.sessions, row.views])
    );
    (state.current.decision?.entities?.suppliers || []).forEach(row =>
      rows.push(['supplier', row.id, row.enquiries, row.views])
    );
    (state.current.decision?.entities?.packages || []).forEach(row =>
      rows.push(['package', row.id, row.enquiries, row.views])
    );
    const blob = new Blob([rows.map(row => row.map(csvCell).join(',')).join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `nowtrades-analytics-${periodDays}-days-${state.currentCoverage.state === 'partial' ? 'partial-' : ''}${period.end.slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function render() {
    if (!state.current) {
      return;
    }
    renderComparisons(state.current, state.previous);
    const covered = ['full', 'partial'].includes(state.currentCoverage.state);
    if (!covered) {
      clearDetails('Retained coverage unavailable for this period.');
      return;
    }
    renderConversions(state.current.decision);
    renderHomepage(state.current.decision);
    renderEntities(
      'analyticsSupplierPerformance',
      state.current.decision?.entities?.suppliers,
      'supplier'
    );
    renderEntities(
      'analyticsPackagePerformance',
      state.current.decision?.entities?.packages,
      'package'
    );
    renderDefinitions(state.current.decision);
  }

  function clearResults(label) {
    state.current = null;
    state.previous = null;
    state.currentCoverage = null;
    state.previousCoverage = null;
    state.comparisonTiming = null;
    const button = document.getElementById('analyticsExportCsv');
    button.disabled = true;
    button.removeAttribute('title');
    document.getElementById('analyticsReportWindow').textContent = label;
    document.getElementById('analyticsCoverageSummary').textContent = '';
    document.getElementById('analyticsComparisonGrid').textContent = label;
    clearDetails(label);
  }

  function clearDetails(label) {
    [
      'analyticsConversionBreakdown',
      'analyticsHomepageTable',
      'analyticsSupplierPerformance',
      'analyticsPackagePerformance',
      'analyticsDefinitions',
    ].forEach(id => {
      document.getElementById(id).textContent = label;
    });
    document.getElementById('analyticsConversionRate').textContent = '—';
    document.getElementById('analyticsActiveHomepage').textContent = '—';
  }

  async function load(report) {
    if (
      !report ||
      state.report === report ||
      window.AdminOverviewActive === false ||
      document.visibilityState !== 'visible' ||
      !ensureSection()
    ) {
      return;
    }
    state.report = report;
    const { days } = report;
    clearResults('Loading selected period…');
    const section = document.getElementById('analyticsDecisionSection');
    section.dataset.freshness = 'unknown';
    section.classList.add('is-loading');
    document.dispatchEvent(new Event('analytics:freshness'));
    try {
      const [current, previousPayload, manager] = await Promise.all([
        report.read,
        report
          .fetchJson(
            `${SUMMARY_ENDPOINT}?days=${encodeURIComponent(days)}&offsetDays=${encodeURIComponent(days)}`
          )
          .catch(() => null),
        report.fetchJson(HOMEPAGE_MANAGER_ENDPOINT).catch(() => null),
      ]);
      if (report !== window.AdminBehaviourReport) {
        return;
      }
      try {
        state.previous = report.confirmedSummary(previousPayload, days, days);
      } catch {
        state.previous = null;
      }
      state.current = current.summary;
      state.status = current.status;
      state.manager = manager;
      const reportEnd = state.current.window.end;
      state.currentCoverage = report.retainedCoverage(
        state.current.window,
        current.status.status,
        reportEnd
      );
      state.previousCoverage = state.previous
        ? report.retainedCoverage(state.previous.window, current.status.status, reportEnd)
        : { state: 'unknown', start: null, end: null };
      state.comparisonTiming = comparisonTiming(state.current, state.previous);
      render();
      const button = document.getElementById('analyticsExportCsv');
      section.dataset.freshness = manager && canCompare() ? 'available' : 'partial';
      button.disabled = !['full', 'partial'].includes(state.currentCoverage.state);
      const { start, end } = state.current.window;
      const dateTime = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      document.getElementById('analyticsReportWindow').textContent =
        `${state.current.periodDays} days: ${dateTime.format(new Date(start))} to ${dateTime.format(new Date(end))} UTC`;
      button.title = `${start} to ${end} (UTC, end exclusive; ${state.currentCoverage.state} retained coverage)`;
      const coverageSummary = document.getElementById('analyticsCoverageSummary');
      coverageSummary.textContent = [
        coverageRange('Current', state.current.window, state.currentCoverage),
        coverageRange(
          'Previous',
          requestedPreviousWindow(),
          state.previousCoverage,
          Boolean(state.previous)
        ),
        timingNote(state.comparisonTiming),
        'Retained records do not establish uninterrupted collection.',
      ]
        .filter(Boolean)
        .join('\n');
      button.textContent =
        state.currentCoverage.state === 'partial'
          ? 'Export partial period CSV'
          : 'Export current period CSV';
    } catch (error) {
      if (report !== window.AdminBehaviourReport) {
        return;
      }
      clearResults('Not available for the selected period.');
      section.dataset.freshness = 'unavailable';
      const grid = document.getElementById('analyticsComparisonGrid');
      if (grid) {
        // A raw TypeError means the fetch itself never completed — commonly an
        // ad blocker or privacy extension blocking a same-origin "/analytics/"
        // path, not an application error, so give the admin something actionable
        // instead of the browser's generic "Failed to fetch" message.
        const message =
          error instanceof TypeError
            ? 'Could not reach the analytics service. If you use an ad blocker or privacy extension, try allowing this site and refresh.'
            : error.message || 'Decision analytics could not be loaded.';
        grid.innerHTML = `<div class="analytics-decision-empty analytics-decision-error">${escapeHtml(message)}</div>`;
      }
    } finally {
      if (report === window.AdminBehaviourReport) {
        section.classList.remove('is-loading');
        document.dispatchEvent(new Event('analytics:freshness'));
      }
    }
  }

  function bind() {
    const activate = () => {
      if (!ensureSection()) {
        return false;
      }
      document.addEventListener('analytics:period', event => load(event.detail));
      load(window.AdminBehaviourReport);
      return true;
    };
    if (activate()) {
      return;
    }
    const observer = new MutationObserver(() => {
      if (activate()) {
        observer.disconnect();
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
