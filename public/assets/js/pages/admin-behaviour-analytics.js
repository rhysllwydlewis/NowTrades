'use strict';
(function () {
  const SUMMARY_ENDPOINT = '/api/v1/analytics/behaviour/admin/summary';
  const DAY_MS = 86400000;
  const STATUS_ENDPOINT = '/api/v1/analytics/behaviour/admin/status';
  const STYLE_PATH = '/assets/css/admin-behaviour-analytics.css?v=85ef9ca0c24e';

  const EVENT_LABELS = {
    page_view: 'Page views',
    page_engagement: 'Engagement updates',
    scroll_depth: 'Scroll milestones',
    outbound_click: 'Outbound clicks',
    form_submit: 'Form submissions',
    web_vital: 'Performance readings',
    client_error: 'Browser errors',
    search_performed: 'Searches',
    filter_changed: 'Filter changes',
    result_clicked: 'Search result clicks',
    shortlist_add: 'Items shortlisted',
    shortlist_remove: 'Items removed',
    quote_request_started: 'Quote requests started',
    quote_request_submitted: 'Quote response signals',
    supplier_profile_view: 'Supplier profile views',
    package_view: 'Package views',
    package_add_to_plan: 'Packages added to plan',
    enquiry_started: 'Enquiries started',
    enquiry_submitted: 'Enquiries sent',
    registration_started: 'Registrations started',
    registration_completed: 'Registrations completed',
    supplier_registration_started: 'Supplier registrations started',
    supplier_profile_completed: 'Supplier profiles completed',
    package_created: 'Packages created',
    package_published: 'Packages published',
    checkout_started: 'Checkout starts',
    conversion_completed: 'Completed conversions',
    toc_click: 'Guide section clicks',
    share_click: 'Share clicks',
  };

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

  function formatPercent(value) {
    return knownMetric(value) ? `${value.toFixed(1)}%` : '—';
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
    if (minutes < 60) {
      return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
    }
    const hours = Math.floor(minutes / 60);
    const minuteRemainder = minutes % 60;
    return minuteRemainder ? `${hours}h ${minuteRemainder}m` : `${hours}h`;
  }

  function formatDateTime(value) {
    if (!value) {
      return 'No events yet';
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return 'Unknown';
    }
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  }

  function formatShortDate(value) {
    const date = new Date(`${value}T12:00:00Z`);
    if (Number.isNaN(date.getTime())) {
      return value;
    }
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    }).format(date);
  }

  function friendlyKey(value) {
    const raw = String(value || 'other');
    return EVENT_LABELS[raw] || raw.replace(/_/g, ' ').replace(/\b\w/g, char => char.toUpperCase());
  }

  const inFlightReads = new Map();

  function fetchJson(url) {
    if (inFlightReads.has(url)) {
      return inFlightReads.get(url);
    }
    const read = (async () => {
      const response = await fetch(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || `Request failed (${response.status})`);
      }
      return response.json();
    })().finally(() => inFlightReads.delete(url));
    inFlightReads.set(url, read);
    return read;
  }

  function overviewActive() {
    if (window.AdminOverviewRefreshManaged === true) {
      return window.AdminOverviewActive === true;
    }
    return (
      document.visibilityState === 'visible' &&
      document.getElementById('panel-payments')?.hidden !== false
    );
  }

  function ensureStyles() {
    if (document.querySelector(`link[href^="${STYLE_PATH.split('?')[0]}"]`)) {
      return;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = STYLE_PATH;
    document.head.appendChild(link);
  }

  function buildKpi(icon, tone, label, valueId, note) {
    return `
      <article class="behaviour-kpi" data-tone="${tone}">
        <div class="behaviour-kpi__topline">
          <span class="behaviour-kpi__icon" aria-hidden="true">${icon}</span>
          <span class="behaviour-kpi__label">${label}</span>
        </div>
        <strong id="${valueId}" class="behaviour-kpi__value">—</strong>
        <span class="behaviour-kpi__note">${note}</span>
      </article>`;
  }

  function buildSection() {
    const section = document.createElement('section');
    section.id = 'behaviourAnalyticsSection';
    section.className = 'container behaviour-analytics-section';
    section.setAttribute('aria-labelledby', 'behaviourAnalyticsTitle');
    section.innerHTML = `
      <div class="behaviour-overview">
        <div class="behaviour-overview__main">
          <h2 id="behaviourAnalyticsTitle">Behaviour analytics</h2>
          <div class="behaviour-overview__controls">
            <label class="behaviour-range-control">
              <span>Reporting period</span>
              <select id="behaviourAnalyticsRange" aria-label="Behaviour analytics reporting period">
                <option value="7">Last 7 days</option>
                <option value="30" selected>Last 30 days</option>
                <option value="90">Last 90 days</option>
              </select>
            </label>
            <span id="behaviourAnalyticsStatus" class="analytics-provider-status" data-state="loading">
              <span class="analytics-provider-status__dot" aria-hidden="true"></span>
              <span>Checking analytics…</span>
            </span>
            <a id="behaviourPosthogLink" class="btn-secondary behaviour-posthog-link" href="#" target="_blank" rel="noopener noreferrer" hidden>Open PostHog ↗</a>
          </div>
        </div>
        <div class="behaviour-coverage" role="group" aria-label="Analytics data coverage">
          <span><strong>Retention</strong><span id="baRetention">—</span></span>
          <span><strong>Latest event</strong><span id="baLatestEvent">Checking…</span></span>
          <span><strong>Report through</strong><span id="baLastRefreshed">—</span></span>
        </div>
      </div>

      <p id="baCoverageStatus" class="behaviour-period-coverage" aria-live="polite">Checking retained coverage…</p>
      <div class="behaviour-kpi-grid" aria-label="Behaviour analytics headline metrics">
        ${buildKpi('↗', 'teal', 'Page views', 'baPageViews', 'Consented page views')}
        ${buildKpi('◎', 'blue', 'Sessions', 'baSessions', 'Unique browser sessions')}
        ${buildKpi('◷', 'purple', 'Average active time', 'baActiveTime', 'Visible and focused time')}
        ${buildKpi('✓', 'green', 'Engaged sessions', 'baEngaged', '10 seconds or 2+ pages')}
        ${buildKpi('★', 'amber', 'Conversions', 'baConversions', 'Measured action signals')}
        ${buildKpi('!', 'red', 'Browser errors', 'baErrors', 'Client-side error signals')}
      </div>

      <details class="behaviour-coverage-help">
        <summary>How metrics are counted</summary>
        <p>Only consented visitor traffic is counted. Active time requires a visible, focused browser; admin traffic is excluded.</p>
        <p><strong>Measurement:</strong> <span id="baHeartbeat">—</span></p>
      </details>

      <div class="behaviour-analytics-grid behaviour-analytics-grid--lead">
        <article class="behaviour-analytics-card behaviour-analytics-card--trend">
          <div class="behaviour-analytics-card__header">
            <div>
              <span class="behaviour-card-kicker">Engagement trend</span>
              <h3>Daily active time per session</h3>
              <p>Time counts only while NowTrades is visible and the browser is focused.</p>
            </div>
            <strong id="baTrendSummary" class="behaviour-card-metric">—</strong>
          </div>
          <div id="baTrend" class="behaviour-trend" tabindex="0" role="region" aria-label="Daily active engagement chart">
            <div class="behaviour-empty">Loading engagement trend…</div>
          </div>
        </article>

        <article class="behaviour-analytics-card">
          <div class="behaviour-analytics-card__header">
            <div>
              <span class="behaviour-card-kicker">Conversion journey</span>
              <h3>Marketplace funnel</h3>
              <p>Sessions that move through each step in the correct order.</p>
            </div>
          </div>
          <div id="baFunnel" class="behaviour-funnel">
            <div class="behaviour-empty">Loading marketplace journey…</div>
          </div>
        </article>
      </div>

      <article class="behaviour-analytics-card behaviour-page-card">
        <div class="behaviour-analytics-card__header">
          <div>
            <span class="behaviour-card-kicker">Page-by-page detail</span>
            <h3>Where visitors engage or leave</h3>
            <p>Compare active time, engagement, exits and quick single-page sessions.</p>
          </div>
          <span class="behaviour-card-help">Scroll the table to review up to 50 pages</span>
        </div>
        <div class="behaviour-table-wrap">
          <table class="behaviour-table" aria-label="Behaviour analytics by page">
            <thead>
              <tr><th>Page</th><th>Health</th><th>Views</th><th>Sessions</th><th>Avg active</th><th>Engaged</th><th>Exit</th><th>Bounce</th></tr>
            </thead>
            <tbody id="baPagesBody"><tr><td colspan="8" class="behaviour-empty">Loading page analytics…</td></tr></tbody>
          </table>
        </div>
      </article>

      <div class="behaviour-analytics-grid behaviour-analytics-grid--three">
        <article class="behaviour-analytics-card">
          <div class="behaviour-analytics-card__header">
            <div><span class="behaviour-card-kicker">Signup acquisition</span><h3>Where registrations came from</h3><p>First-touch channel and source for consented completed registrations.</p></div>
            <strong id="baRegistrationTotal" class="behaviour-card-metric">—</strong>
          </div>
          <h4 class="behaviour-breakdown-heading">Channels</h4>
          <div id="baRegistrationChannels" class="behaviour-breakdown-list"><div class="behaviour-empty">Loading signup channels…</div></div>
          <h4 class="behaviour-breakdown-heading">Sources</h4>
          <div id="baRegistrationSources" class="behaviour-breakdown-list"><div class="behaviour-empty">Loading signup sources…</div></div>
        </article>
        <article class="behaviour-analytics-card">
          <div class="behaviour-analytics-card__header">
            <div><span class="behaviour-card-kicker">Acquisition</span><h3>Traffic sources</h3><p>Entry source for each measured session.</p></div>
          </div>
          <div id="baReferrers" class="behaviour-breakdown-list"><div class="behaviour-empty">Loading sources…</div></div>
        </article>
        <article class="behaviour-analytics-card">
          <div class="behaviour-analytics-card__header">
            <div><span class="behaviour-card-kicker">Audience</span><h3>Device mix</h3><p>Broad device category for each session.</p></div>
          </div>
          <div id="baDevices" class="behaviour-breakdown-list"><div class="behaviour-empty">Loading devices…</div></div>
        </article>
        <article class="behaviour-analytics-card">
          <div class="behaviour-analytics-card__header">
            <div><span class="behaviour-card-kicker">Interaction</span><h3>Top actions</h3><p>The events visitors trigger most often.</p></div>
          </div>
          <div id="baEvents" class="behaviour-breakdown-list"><div class="behaviour-empty">Loading actions…</div></div>
        </article>
      </div>

      <article class="behaviour-analytics-card behaviour-recommendations-card">
        <div class="behaviour-analytics-card__header">
          <div>
            <span class="behaviour-card-kicker">What to improve</span>
            <h3>Recommended checks</h3>
            <p>Practical prompts based on engagement, exits, bounces, funnel loss and errors.</p>
          </div>
        </div>
        <div id="baRecommendations" class="behaviour-recommendations"><div class="behaviour-empty">Loading recommendations…</div></div>
      </article>

      <div class="behaviour-privacy-note" role="note">
        <span class="behaviour-privacy-note__icon" aria-hidden="true">✓</span>
        <span><strong>Privacy-first measurement is active.</strong> Analytics starts only after consent. Query strings, form values, message content, raw IP addresses and raw user-agent strings are not stored.</span>
      </div>
    `;
    return section;
  }

  function insertSection() {
    if (document.getElementById('behaviourAnalyticsSection')) {
      return;
    }
    const main = document.getElementById('main-content');
    const header = main?.querySelector('.dashboard-header');
    if (!main) {
      return;
    }
    const section = buildSection();
    // On the tabbed Analytics page the panels sit under the header; this belongs to the Overview tab
    const overview = document.getElementById('panel-overview');
    if (overview) {
      overview.prepend(section);
    } else if (header?.nextSibling) {
      main.insertBefore(section, header.nextSibling);
    } else {
      main.prepend(section);
    }
  }

  function setText(id, value) {
    const element = document.getElementById(id);
    if (element) {
      element.textContent = value;
    }
  }

  function pageHealth(page) {
    if (
      ![page.views, page.avgActiveSeconds, page.exitRate, page.bounceRate, page.engagedRate].every(
        knownMetric
      )
    ) {
      return { label: 'Unavailable', tone: 'neutral' };
    }
    if (Number(page.views) < 5) {
      return { label: 'Low data', tone: 'neutral' };
    }
    if (Number(page.avgActiveSeconds) < 12 && Number(page.exitRate) >= 50) {
      return { label: 'Review', tone: 'danger' };
    }
    if (Number(page.bounceRate) >= 60 || Number(page.exitRate) >= 60) {
      return { label: 'Watch', tone: 'warning' };
    }
    if (Number(page.engagedRate) >= 60 && Number(page.exitRate) < 45) {
      return { label: 'Healthy', tone: 'success' };
    }
    return { label: 'Monitor', tone: 'info' };
  }

  function renderPages(pages) {
    const pagesBody = document.getElementById('baPagesBody');
    if (!pagesBody) {
      return;
    }
    if (!Array.isArray(pages)) {
      pagesBody.innerHTML =
        '<tr><td colspan="8" class="behaviour-empty">Page data unavailable for this period.</td></tr>';
      return;
    }
    const rows = pages;
    pagesBody.innerHTML = rows.length
      ? rows
          .slice(0, 50)
          .map(page => {
            const health = pageHealth(page);
            return `<tr>
              <td><strong>${escapeHtml(page.pagePath)}</strong><br><small>${escapeHtml(page.pageType)}</small></td>
              <td><span class="behaviour-health" data-tone="${health.tone}">${health.label}</span></td>
              <td>${formatNumber(page.views)}</td>
              <td>${formatNumber(page.sessions)}</td>
              <td>${formatDuration(page.avgActiveSeconds)}</td>
              <td>${formatPercent(page.engagedRate)}</td>
              <td>${formatPercent(page.exitRate)}</td>
              <td>${formatPercent(page.bounceRate)}</td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="8" class="behaviour-empty">No consented page data for this period.</td></tr>';
  }

  function confirmedTimestamp(value) {
    if (
      typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)
    ) {
      return NaN;
    }
    const calendarDay = new Date(value.slice(0, 10));
    if (
      !Number.isFinite(calendarDay.getTime()) ||
      calendarDay.toISOString().slice(0, 10) !== value.slice(0, 10)
    ) {
      return NaN;
    }
    if (
      value.length > 10 &&
      (Number(value.slice(11, 13)) > 23 ||
        Number(value.slice(14, 16)) > 59 ||
        Number(value.slice(17, 19)) > 59)
    ) {
      return NaN;
    }
    return Date.parse(value);
  }

  // Retained history bounds coverage; they cannot establish collection uptime.
  function retainedCoverage(window, status, currentEnd) {
    const start = confirmedTimestamp(window?.start);
    const end = confirmedTimestamp(window?.end);
    const asOf = confirmedTimestamp(currentEnd);
    const earliest = confirmedTimestamp(status?.earliestEventAt);
    const retention = status?.retentionDays;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      !Number.isFinite(asOf) ||
      !Number.isFinite(earliest) ||
      !Number.isSafeInteger(retention) ||
      retention <= 0 ||
      !Number.isSafeInteger(status?.eventCount) ||
      status.eventCount <= 0 ||
      status.enabled !== true
    ) {
      return { state: 'unknown', start: null, end: null };
    }
    const availableStart = Math.max(start, earliest, asOf - retention * DAY_MS);
    if (availableStart >= end) {
      return { state: 'none', start: null, end: null };
    }
    return {
      state: availableStart === start ? 'full' : 'partial',
      start: availableStart,
      end,
    };
  }

  function coverageDate(timestamp) {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(timestamp));
  }

  function coverageMessage(summary, coverage) {
    const requested = `Requested ${coverageDate(summary.window.start)} to ${coverageDate(summary.window.end)} UTC.`;
    if (coverage.state === 'unknown') {
      return `${requested} Retained coverage unknown; summary figures unavailable.`;
    }
    if (coverage.state === 'none') {
      return `${requested} No confirmed retained coverage; summary figures unavailable.`;
    }
    const available = `${coverageDate(coverage.start)} to ${coverageDate(coverage.end)} UTC.`;
    return coverage.state === 'partial'
      ? `${requested} Partial retained coverage: ${available} Figures reflect observed records only.`
      : `${requested} Retained coverage: ${available} Collection continuity is not verified.`;
  }

  // Index only valid daily receipts; unknown evidence cannot fabricate an observation.
  function indexTrendRows(daily, firstDay, end) {
    const rows = new Map();
    for (const row of daily) {
      const day = Date.parse(row?.date);
      if (
        !Number.isFinite(day) ||
        new Date(day).toISOString().slice(0, 10) !== row.date ||
        day < firstDay ||
        day >= end ||
        rows.has(row.date) ||
        !Number.isSafeInteger(row.sessions) ||
        row.sessions < 0 ||
        !Number.isFinite(row.activeSeconds) ||
        row.activeSeconds < 0 ||
        (row.sessions === 0 && row.activeSeconds !== 0)
      ) {
        return null;
      }
      rows.set(row.date, row);
    }
    return rows;
  }

  function trendDates(summary, coverage) {
    if (!Array.isArray(summary.daily)) {
      return null;
    }
    const start = Date.parse(summary.window.start);
    const end = Date.parse(summary.window.end);
    const firstDay = Math.floor(start / DAY_MS) * DAY_MS;
    const rows = indexTrendRows(summary.daily, firstDay, end);
    if (!rows) {
      return null;
    }
    const result = [];
    for (let day = firstDay; day < end; day += DAY_MS) {
      const date = new Date(day).toISOString().slice(0, 10);
      const row = rows.get(date);
      const from = Math.max(day, start);
      const to = Math.min(day + DAY_MS, end);
      const covered =
        coverage.start !== null &&
        coverage.end !== null &&
        from >= coverage.start &&
        to <= coverage.end;
      const measured = row && row.sessions > 0;
      result.push({
        date,
        partialDate: to - from !== DAY_MS,
        state: measured ? (covered ? 'recorded' : 'observed') : covered ? 'empty' : 'unavailable',
        average: measured ? row.activeSeconds / row.sessions : null,
      });
    }
    return result;
  }

  function renderTrend(summary, coverage) {
    const container = document.getElementById('baTrend');
    if (!container) {
      return;
    }
    const data = trendDates(summary, coverage);
    if (!data?.length) {
      container.innerHTML =
        '<div class="behaviour-empty">Daily engagement data unavailable for this period.</div>';
      setText('baTrendSummary', 'Unavailable');
      return;
    }

    const measured = data.filter(row => row.average !== null);
    const maximum = Math.max(...measured.map(row => row.average), 1);
    const periodAverage = measured.reduce((sum, row) => sum + row.average, 0) / measured.length;
    setText(
      'baTrendSummary',
      measured.length
        ? `${formatDuration(periodAverage)} mean · ${measured.length} dates with sessions`
        : 'No measured session averages'
    );

    container.innerHTML = `
      <p class="behaviour-trend__legend">${summary.periodDays}-day window · UTC dates (edge dates marked *). — unavailable; no sessions = none recorded; † observed only.</p>
      <div class="behaviour-trend__plot" style="--trend-days:${data.length}">
        ${data
          .map(row => {
            const value =
              row.average === null
                ? row.state === 'empty'
                  ? 'No sessions'
                  : '—'
                : formatDuration(row.average);
            const note =
              row.state === 'observed'
                ? ' · observed only'
                : row.state === 'unavailable'
                  ? ' · unavailable'
                  : '';
            const description = `${formatShortDate(row.date)}${row.partialDate ? ' (partial date)' : ''}: ${value}${note}`;
            const bar =
              row.average > 0
                ? `<span class="behaviour-trend__bar" style="height:${((row.average / maximum) * 100).toFixed(1)}%"></span>`
                : '';
            return `<div class="behaviour-trend__column" data-date="${row.date}" data-state="${row.state}" role="img" title="${escapeHtml(description)}" aria-label="${escapeHtml(description)}">
            <span class="behaviour-trend__value">${escapeHtml(value)}${row.state === 'observed' ? '†' : ''}</span>
            <span class="behaviour-trend__track">${bar}</span>
            <span class="behaviour-trend__label">${escapeHtml(formatShortDate(row.date))}${row.partialDate ? '*' : ''}</span>
          </div>`;
          })
          .join('')}
      </div>`;
  }

  function renderFunnel(rows) {
    const container = document.getElementById('baFunnel');
    if (!container) {
      return;
    }
    if (!Array.isArray(rows)) {
      container.textContent = 'Funnel data unavailable for this period.';
      return;
    }
    const funnelRows = rows;
    const maximum = Math.max(...funnelRows.map(row => row.sessions).filter(knownMetric), 1);
    container.innerHTML = funnelRows.length
      ? funnelRows
          .map((row, index) => {
            const previous = index > 0 ? funnelRows[index - 1].sessions : null;
            const current = row.sessions;
            const drop =
              knownMetric(previous) && previous > 0 && knownMetric(current)
                ? Math.max(0, 100 - (current / previous) * 100)
                : null;
            const width = knownMetric(current) && current > 0 ? (current / maximum) * 100 : 0;
            return `<div class="behaviour-funnel__row">
              <span class="behaviour-funnel__step">${index + 1}</span>
              <span class="behaviour-funnel__content">
                <span class="behaviour-funnel__heading"><strong>${escapeHtml(row.label)}</strong><span>${formatNumber(current)} sessions</span></span>
                <span class="behaviour-funnel__bar"><span class="behaviour-funnel__fill" style="width:${width.toFixed(1)}%"></span></span>
                <span class="behaviour-funnel__meta">${formatPercent(row.rateFromSearch)} of search sessions${index > 0 && drop !== null ? ` · ${formatPercent(drop)} drop from prior step` : ''}</span>
              </span>
            </div>`;
          })
          .join('')
      : '<div class="behaviour-empty">No funnel data for this period.</div>';
  }

  function renderBreakdown(id, rows, emptyText, labelFormatter = value => value) {
    const container = document.getElementById(id);
    if (!container) {
      return;
    }
    if (!Array.isArray(rows)) {
      container.textContent = 'Data unavailable for this period.';
      return;
    }
    const data = rows.slice(0, 8);
    if (data.length === 0) {
      container.innerHTML = `<div class="behaviour-empty">${escapeHtml(emptyText)}</div>`;
      return;
    }
    const maximum = Math.max(...data.map(row => row.count).filter(knownMetric), 1);
    container.innerHTML = data
      .map(row => {
        const width = knownMetric(row.count) && row.count > 0 ? (row.count / maximum) * 100 : 0;
        return `<div class="behaviour-breakdown-row">
          <div class="behaviour-breakdown-row__heading"><span>${escapeHtml(labelFormatter(row.key))}</span><strong>${formatNumber(row.count)}</strong></div>
          <span class="behaviour-breakdown-row__track"><span style="width:${width.toFixed(1)}%"></span></span>
        </div>`;
      })
      .join('');
  }

  function renderRecommendations(rows) {
    const container = document.getElementById('baRecommendations');
    if (!container) {
      return;
    }
    if (!Array.isArray(rows)) {
      container.textContent = 'Recommendation data unavailable.';
      return;
    }
    const recommendations = rows;
    const severityLabels = {
      high: 'Priority',
      medium: 'Review',
      info: 'Information',
    };
    container.innerHTML = recommendations.length
      ? recommendations
          .map(
            item => `<article class="behaviour-recommendation" data-severity="${escapeHtml(item.severity || 'info')}">
              <div class="behaviour-recommendation__heading">
                <span>${escapeHtml(severityLabels[item.severity] || 'Information')}</span>
                <strong>${escapeHtml(item.title)}</strong>
              </div>
              <p>${escapeHtml(item.detail)}</p>
            </article>`
          )
          .join('')
      : '<div class="behaviour-empty">No improvement signals were triggered for this period.</div>';
  }

  function registrationLabel(value) {
    return String(value || 'unknown')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, char => char.toUpperCase());
  }

  function renderRegistrationSources(registrations) {
    const data = registrations || {};
    setText('baRegistrationTotal', `${formatNumber(data.total)} registrations`);
    renderBreakdown(
      'baRegistrationChannels',
      data.byChannel,
      'No attributed registrations for this period.',
      registrationLabel
    );
    renderBreakdown(
      'baRegistrationSources',
      data.bySource,
      'No signup-source detail for this period.',
      key => (key === 'direct' ? 'Direct / unknown' : registrationLabel(key))
    );
  }

  function renderSummary(summary, coverage) {
    const totals = summary.totals || {};
    setText('baPageViews', formatNumber(totals.pageViews));
    setText('baSessions', formatNumber(totals.sessions));
    setText('baActiveTime', formatDuration(totals.avgActiveSecondsPerSession));
    setText('baEngaged', formatPercent(totals.engagedSessionRate));
    setText('baConversions', formatNumber(totals.conversions));
    setText('baErrors', formatNumber(totals.clientErrors));

    renderTrend(summary, coverage);
    renderPages(summary.pages);
    renderFunnel(summary.funnel);
    renderRegistrationSources(summary.registrations);
    renderBreakdown(
      'baReferrers',
      summary.referrers,
      'No traffic-source data for this period.',
      key =>
        key === 'direct' ? 'Direct / unknown' : key === 'internal' ? 'Internal navigation' : key
    );
    renderBreakdown('baDevices', summary.devices, 'No device data for this period.', key =>
      String(key || 'other').replace(/\b\w/g, char => char.toUpperCase())
    );
    renderBreakdown(
      'baEvents',
      summary.events,
      'No interaction data for this period.',
      friendlyKey
    );
    renderRecommendations(summary.recommendations);
  }

  function renderStatus(status) {
    const badge = document.getElementById('behaviourAnalyticsStatus');
    const posthogLink = document.getElementById('behaviourPosthogLink');
    if (badge) {
      if (!status.enabled) {
        badge.dataset.state = 'warning';
        badge.lastElementChild.textContent = 'First-party analytics disabled';
      } else if (!Number.isSafeInteger(status.eventCount) || status.eventCount < 0) {
        badge.dataset.state = 'warning';
        badge.lastElementChild.textContent = 'Analytics event count unavailable';
      } else if (status.eventCount > 0) {
        badge.dataset.state = 'active';
        badge.lastElementChild.textContent = `${formatNumber(status.eventCount)} events collected`;
      } else {
        badge.dataset.state = 'ready';
        badge.lastElementChild.textContent = 'Ready · awaiting consented traffic';
      }
    }

    setText('baLatestEvent', formatDateTime(status.latestEventAt));
    setText(
      'baRetention',
      Number.isSafeInteger(status.retentionDays) && status.retentionDays > 0
        ? `${formatNumber(status.retentionDays)} days`
        : '—'
    );
    setText(
      'baHeartbeat',
      Number.isSafeInteger(status.heartbeatSeconds) && status.heartbeatSeconds > 0
        ? `Every ${formatNumber(status.heartbeatSeconds)} seconds while active`
        : '—'
    );

    if (posthogLink && status.posthogConfigured && status.posthogDashboardUrl) {
      posthogLink.href = status.posthogDashboardUrl;
      posthogLink.hidden = false;
      posthogLink.textContent = status.sessionRecordingEnabled
        ? 'Open PostHog recordings ↗'
        : 'Open PostHog ↗';
    } else if (posthogLink) {
      posthogLink.hidden = true;
    }
  }

  function showReportState(message, loading = false) {
    [
      'baPageViews',
      'baSessions',
      'baActiveTime',
      'baEngaged',
      'baConversions',
      'baErrors',
      'baTrendSummary',
      'baRegistrationTotal',
      'baLatestEvent',
      'baRetention',
      'baHeartbeat',
      'baLastRefreshed',
    ].forEach(id => setText(id, '—'));
    setText('baCoverageStatus', message);
    const link = document.getElementById('behaviourPosthogLink');
    if (link) {
      link.hidden = true;
    }
    const badge = document.getElementById('behaviourAnalyticsStatus');
    if (badge) {
      badge.dataset.state = loading ? 'loading' : 'warning';
      badge.lastElementChild.textContent = loading ? 'Loading analytics…' : 'Analytics unavailable';
      badge.title = message;
    }
    const pages = document.getElementById('baPagesBody');
    if (pages) {
      pages.innerHTML = `<tr><td colspan="8" class="behaviour-empty">${escapeHtml(message)}</td></tr>`;
    }
    [
      'baTrend',
      'baFunnel',
      'baRegistrationChannels',
      'baRegistrationSources',
      'baReferrers',
      'baDevices',
      'baEvents',
      'baRecommendations',
    ].forEach(id => {
      const element = document.getElementById(id);
      if (element) {
        element.innerHTML = `<div class="behaviour-empty">${escapeHtml(message)}</div>`;
      }
    });
  }

  function confirmedSummary(payload, days, offset) {
    const summary = payload?.summary;
    const window = summary?.window;
    if (
      summary?.periodDays !== days ||
      window?.offsetDays !== offset ||
      confirmedTimestamp(window.end) - confirmedTimestamp(window.start) !== days * 86400000 ||
      !summary.totals ||
      typeof summary.totals !== 'object'
    ) {
      throw new Error('Reporting window could not be verified.');
    }
    return summary;
  }

  async function load() {
    if (!overviewActive()) {
      return;
    }
    const section = document.getElementById('behaviourAnalyticsSection');
    const range = document.getElementById('behaviourAnalyticsRange');
    const days = range ? Number(range.value) || 30 : 30;
    showReportState('Loading selected period…', true);
    section.dataset.freshness = 'unknown';
    section.classList.add('is-loading');
    document.dispatchEvent(new Event('analytics:freshness'));
    // Both views consume the same current snapshot, even if the decision extension loads later.
    const report = {
      days,
      read: Promise.all([
        fetchJson(STATUS_ENDPOINT),
        fetchJson(`${SUMMARY_ENDPOINT}?days=${encodeURIComponent(days)}`),
      ]).then(([statusPayload, summaryPayload]) => {
        const summary = confirmedSummary(summaryPayload, days, 0);
        if (typeof statusPayload?.status?.enabled !== 'boolean') {
          throw new Error('Analytics status unavailable.');
        }
        return { status: statusPayload, summary };
      }),
      confirmedSummary,
      retainedCoverage,
      coverageDate,
      fetchJson,
    };
    window.AdminBehaviourReport = report;
    document.dispatchEvent(new CustomEvent('analytics:period', { detail: report }));
    try {
      const { status, summary } = await report.read;
      if (report !== window.AdminBehaviourReport) {
        return;
      }
      const coverage = retainedCoverage(summary.window, status.status, summary.window.end);
      if (coverage.state === 'full' || coverage.state === 'partial') {
        renderSummary(summary, coverage);
      } else {
        showReportState('Retained coverage unavailable for this period.');
        renderTrend(summary, coverage);
      }
      renderStatus(status.status);
      setText('baCoverageStatus', coverageMessage(summary, coverage));
      section.dataset.freshness = status.status.enabled
        ? coverage.state === 'full'
          ? 'available'
          : 'partial'
        : 'disabled';
      setText('baLastRefreshed', formatDateTime(summary.window.end));
      document.getElementById('behaviourAnalyticsStatus')?.removeAttribute('title');
    } catch (error) {
      if (report !== window.AdminBehaviourReport) {
        return;
      }
      // A raw TypeError (rather than the Error thrown by fetchJson for a bad
      // response) means the fetch itself never completed — commonly an ad
      // blocker or privacy extension blocking a same-origin "/analytics/"
      // path, not an application error. Surfacing the browser's generic
      // "Failed to fetch" message doesn't help the admin diagnose that.
      const message =
        error instanceof TypeError
          ? 'Could not reach the analytics service. If you use an ad blocker or privacy extension, try allowing this site and refresh.'
          : error.message || 'Failed to load behaviour analytics.';
      showReportState(message);
      section.dataset.freshness = 'unavailable';
    } finally {
      if (report === window.AdminBehaviourReport) {
        section?.classList.remove('is-loading');
        document.dispatchEvent(new Event('analytics:freshness'));
      }
    }
  }

  function init() {
    ensureStyles();
    insertSection();
    const subtitle = document.querySelector('.dashboard-subtitle');
    if (subtitle) {
      subtitle.textContent =
        'Visitor behaviour, conversions, revenue, user growth, platform performance and payments.';
    }
    document.getElementById('behaviourAnalyticsRange')?.addEventListener('change', load);
    document.addEventListener('analytics:overview-refresh', load);
    document.getElementById('analyticsRefreshBtn')?.addEventListener('click', () => {
      if (window.AdminOverviewRefreshManaged !== true) {
        load();
      }
    });
    load();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
