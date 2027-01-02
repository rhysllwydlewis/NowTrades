/**
 * Admin Analytics Page Initialization
 * Fetches and renders revenue, user growth, platform statistics and the
 * decision-focused analytics extension.
 */

'use strict';
(function () {
  const AUTO_REFRESH_INTERVAL_MS = 15 * 1000;
  const DECISION_STYLE = '/assets/css/admin-analytics-decision.css?v=f04c64f4fa6d';
  const DECISION_SCRIPT = '/assets/js/pages/admin-analytics-decision.js?v=d9def7a2e18d';
  let autoRefreshTimer = null;
  let refreshInFlight = false;
  let refreshButton = null;
  let overviewGeneration = 0;
  let refreshQueued = false;

  let snapshot = ['unknown', 'unknown', 'unknown', 'unknown'];
  let lastGood = '';
  function statusFromSources() {
    const states = snapshot.concat(
      ['behaviourAnalyticsSection', 'analyticsDecisionSection'].map(
        id => document.getElementById(id)?.dataset.freshness || 'unknown'
      )
    );
    if (states.every(value => value === 'available' || value === 'disabled')) {
      return 'current';
    }
    if (states.every(value => value === 'unknown')) {
      return 'unknown';
    }
    if (
      states.every(value => ['unavailable', 'unknown', 'disabled'].includes(value)) &&
      states.includes('unavailable')
    ) {
      return 'unavailable';
    }
    return 'partial';
  }
  function displayFreshness() {
    const state = statusFromSources();
    if (state === 'current' && !refreshInFlight && window.AdminOverviewActive === true) {
      lastGood = new Date().toLocaleString('en-GB');
    }
    updateLiveRefreshStatus(
      window.AdminOverviewActive !== true ? 'paused' : refreshInFlight ? 'refreshing' : state
    );
  }

  function formatGBP(amount) {
    return `£${Number(amount || 0).toFixed(2)}`;
  }

  function setText(id, value) {
    const element = document.getElementById(id);
    if (element) {
      element.textContent = value;
    }
  }

  function capitalise(value) {
    const text = String(value || '');
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  }

  function loadDecisionAssets() {
    if (!document.querySelector('link[href^="/assets/css/admin-analytics-decision.css"]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = DECISION_STYLE;
      document.head.appendChild(link);
    }
    if (!document.querySelector('script[src^="/assets/js/pages/admin-analytics-decision.js"]')) {
      const script = document.createElement('script');
      script.src = DECISION_SCRIPT;
      script.defer = true;
      document.head.appendChild(script);
    }
  }

  function showStripeFigures(data, badge, message) {
    if (badge) {
      badge.textContent = 'Connected';
      badge.style.background = '#dcfce7';
      badge.style.color = '#166534';
    }
    if (message) {
      message.textContent =
        'Stripe charges created in the last 30 days. Net is after recorded refunds, before fees and disputes.';
    }
    const { formatRows } = window.AdminStripeReporting;
    setText(
      'an-totalRevenue',
      formatRows(data.chargeTotals, 'grossMinor', 'No captured charges').join('\n')
    );
    setText(
      'an-monthRevenue',
      formatRows(data.chargeTotals, 'netMinor', 'No captured charges').join('\n')
    );
    setText('an-totalRevenueNote', `${data.successfulCharges} successful charges · Stripe`);
    setText(
      'an-netRevenueNote',
      `Refunds: ${formatRows(data.chargeTotals, 'refundedMinor', 'No recorded refunds').join('; ')}`
    );
    setText('an-activeSubsLabel', 'Active subscriptions (Stripe)');
    setText('an-activeSubs', String(data.activeSubscriptions));
    setText(
      'an-activeSubsNote',
      `Trialling: ${data.subscriptionBreakdown.trialing} · Past due: ${data.subscriptionBreakdown.past_due}`
    );
    setText(
      'an-availableBalance',
      formatRows(data.balanceTotals, 'availableMinor', 'No reported balance').join('\n')
    );
    setText(
      'an-balanceNote',
      `Pending: ${formatRows(data.balanceTotals, 'pendingMinor', 'No reported balance').join('; ')}`
    );
  }

  function showUnavailableStripe(provider, badge, message) {
    const descriptions = {
      disabled: ['Not configured', 'Stripe is not configured.'],
      unavailable: ['Unavailable', 'Stripe figures could not be confirmed.'],
      partial: [
        'Incomplete',
        'Stripe report reached its page limit. Provider totals are withheld.',
      ],
      unknown: ['Unknown', 'Stripe figures could not be confirmed.'],
    };
    const [label, detail] = descriptions[provider] || descriptions.unknown;
    if (badge) {
      badge.textContent = label;
      badge.style.background = '#fef9c3';
      badge.style.color = '#92400e';
    }
    if (message) {
      message.textContent = detail;
    }
    ['an-totalRevenue', 'an-monthRevenue', 'an-availableBalance'].forEach(id => setText(id, 'N/A'));
    setText('an-activeSubs', '—');
    setText('an-activeSubsLabel', 'Active subscriptions');
    setText(
      'an-totalRevenueNote',
      provider === 'partial'
        ? 'Provider report incomplete'
        : provider === 'disabled'
          ? 'Stripe not configured'
          : 'Provider data unavailable'
    );
    ['an-netRevenueNote', 'an-activeSubsNote', 'an-balanceNote'].forEach(id => setText(id, ''));
  }

  async function loadStripeRevenue() {
    let stripeData = null;
    try {
      stripeData = await AdminShared.api('/api/admin/stripe-analytics');
    } catch {
      stripeData = { status: 'unavailable' };
    }
    const notice = document.getElementById('stripeNotice');
    const badge = document.getElementById('stripeStatusBadge');
    const message = document.getElementById('stripeStatusMsg');
    if (notice) {
      notice.style.display = '';
    }
    const provider = window.AdminStripeReporting?.reportState(stripeData) || 'unknown';
    if (provider === 'available') {
      showStripeFigures(stripeData, badge, message);
    } else {
      showUnavailableStripe(provider, badge, message);
    }
    return provider;
  }

  function hasSubscriptionRevenue(data) {
    return (
      Number.isFinite(data?.revenue?.mrr) &&
      data.revenue.mrr >= 0 &&
      Number.isSafeInteger(data.revenue.activeSubscriptions) &&
      data.revenue.activeSubscriptions >= 0
    );
  }

  function hasChurnReceipt(churn) {
    if (
      churn?.source !== 'stored_subscription_snapshot' ||
      ![churn.activeAtStart, churn.canceled, churn.retained, churn.unknownRecords].every(
        value => Number.isSafeInteger(value) && value >= 0
      ) ||
      churn.activeAtStart !== churn.canceled + churn.retained ||
      churn.coverage !== (churn.unknownRecords > 0 ? 'partial' : 'complete')
    ) {
      return false;
    }
    if (churn.activeAtStart === 0) {
      return churn.churnRate === null;
    }
    const rate = Number(churn.churnRate);
    return (
      typeof churn.churnRate === 'string' &&
      churn.churnRate.trim() !== '' &&
      Number.isFinite(rate) &&
      Math.abs(rate - (churn.canceled / churn.activeAtStart) * 100) <= 0.00501
    );
  }

  function renderSubscriptionChurn(churn) {
    if (!hasChurnReceipt(churn)) {
      setText('an-churnRate', 'N/A');
      setText('an-churnNote', 'Churn evidence unavailable');
      return 'partial';
    }
    const hasOpening = churn.activeAtStart > 0;
    setText('an-churnRate', hasOpening ? `${Number(churn.churnRate).toFixed(1)}%` : 'N/A');
    const cohort = hasOpening
      ? `${churn.canceled} of ${churn.activeAtStart} recorded opening contracts lost`
      : 'No recorded opening cohort';
    setText(
      'an-churnNote',
      churn.coverage === 'partial'
        ? `${cohort} · Partial (${churn.unknownRecords} unresolved)`
        : cohort
    );
    return churn.coverage === 'partial' ? 'partial' : 'available';
  }

  async function loadSubscriptionRevenue(provider) {
    try {
      const data = await AdminShared.api('/api/v2/admin/revenue');
      const hasRevenue = hasSubscriptionRevenue(data);
      if (hasRevenue) {
        setText('an-mrr', formatGBP(data.revenue.mrr));
        if (provider !== 'available') {
          setText('an-activeSubs', String(data.revenue.activeSubscriptions));
          setText('an-activeSubsLabel', 'Active / trialling (local)');
          setText('an-activeSubsNote', 'Local subscription records');
        }
      } else {
        setText('an-mrr', 'N/A');
      }
      const hasChurn = hasChurnReceipt(data?.churn);
      const churn = renderSubscriptionChurn(data?.churn);
      if (!hasRevenue) {
        return hasChurn ? 'partial' : 'unavailable';
      }
      return churn;
    } catch {
      setText('an-mrr', 'N/A');
      setText('an-churnRate', 'N/A');
      setText('an-churnNote', 'Churn evidence unavailable');
      return 'unavailable';
    }
  }

  async function loadRevenue(generation) {
    const provider = await loadStripeRevenue();
    if (generation !== overviewGeneration || window.AdminOverviewActive !== true) {
      return [provider, 'unknown'];
    }
    const subscription = await loadSubscriptionRevenue(provider);
    return [provider, subscription];
  }

  function renderMetricCounts(counts) {
    setText('an-usersTotal', String(counts.usersTotal));
    setText('an-signups7d', String(counts.signupsLast7Days));
    setText('an-signups30d', String(counts.signupsLast30Days));
    setText('an-suppliersTotal', String(counts.suppliersTotal));
    const planKnown = [counts.proSuppliers, counts.proPlusSuppliers].every(
      value => Number.isSafeInteger(value) && value >= 0
    );
    setText('an-suppliersProTotal', planKnown ? String(counts.proSuppliers) : '—');
    setText('an-suppliersProPlus', `Pro+ access: ${planKnown ? counts.proPlusSuppliers : '—'}`);
    setText('an-packagesTotal', String(counts.packagesTotal));
    setText('an-packagesFeatured', String(counts.featuredPackages));
    setText('an-plansTotal', String(counts.plansTotal));
    const messagesKnown = Number.isSafeInteger(counts.messagesTotal) && counts.messagesTotal >= 0;
    setText('an-messagesTotal', messagesKnown ? String(counts.messagesTotal) : '—');

    return messagesKnown && planKnown ? 'available' : 'partial';
  }

  function renderPendingCount(id, count) {
    const target = document.getElementById(id);
    if (target) {
      target.textContent = count > 0 ? `${count} pending approval` : 'No pending approvals';
      target.style.color =
        count > 0 ? 'var(--color-warning,#b45309)' : 'var(--color-success,#15803d)';
    }
  }

  function renderRoleBreakdown(counts) {
    const roleBreakdown = document.getElementById('an-roleBreakdown');
    if (roleBreakdown) {
      const byRole = counts.usersByRole || {};
      const roles = Object.keys(byRole);
      roleBreakdown.innerHTML = roles.length
        ? roles
            .map(
              role =>
                `<span style="background:var(--color-surface-2,#f0eee9);padding:5px 14px;border-radius:999px;font-size:.875rem;border:1px solid #e8e5de"><strong>${capitalise(role)}</strong>: ${byRole[role]}</span>`
            )
            .join('')
        : '<span style="color:#566176;font-size:.875rem">No role data</span>';
    }
  }

  async function loadMetrics() {
    try {
      const data = await AdminShared.api('/api/admin/metrics');
      const counts = data?.counts;
      if (
        ![
          'usersTotal',
          'signupsLast7Days',
          'signupsLast30Days',
          'suppliersTotal',
          'packagesTotal',
          'featuredPackages',
          'plansTotal',
          'pendingSuppliers',
          'pendingPackages',
        ].every(key => Number.isFinite(counts?.[key]))
      ) {
        throw new Error('Incomplete platform metrics');
      }
      const availability = renderMetricCounts(counts);
      renderPendingCount('an-suppliersPending', counts.pendingSuppliers);
      renderPendingCount('an-packagesPending', counts.pendingPackages);
      renderRoleBreakdown(counts);
      return { availability, series: data.series, coverage: data.coverage };
    } catch {
      [
        'usersTotal',
        'signups7d',
        'signups30d',
        'suppliersTotal',
        'suppliersProTotal',
        'suppliersProPlus',
        'packagesTotal',
        'packagesFeatured',
        'plansTotal',
        'messagesTotal',
        'suppliersPending',
        'packagesPending',
        'roleBreakdown',
      ].forEach(key => setText(`an-${key}`, '—'));
      return { availability: 'unavailable', series: undefined };
    }
  }

  function confirmedGrowthRange(series) {
    if (!Array.isArray(series) || series.length !== 14) {
      return false;
    }
    let previous = null;
    return series.every(row => {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(row?.date) ||
        !Number.isSafeInteger(row.signups) ||
        row.signups < 0 ||
        !Number.isSafeInteger(row.plans) ||
        row.plans < 0
      ) {
        return false;
      }
      const day = Date.parse(`${row.date}T00:00:00Z`);
      if (
        !Number.isFinite(day) ||
        new Date(day).toISOString().slice(0, 10) !== row.date ||
        (previous !== null && day - previous !== 86400000)
      ) {
        return false;
      }
      previous = day;
      return true;
    });
  }

  function validGrowthCoverage(coverage) {
    return (
      coverage?.timeZone === 'UTC' &&
      [coverage.unknownSignupDates, coverage.unknownPlanDates].every(
        count => Number.isSafeInteger(count) && count >= 0
      )
    );
  }

  function growthCoverage(message) {
    const note = document.getElementById('an-growthCoverage');
    if (note) {
      note.textContent = message;
      note.hidden = !message;
    }
  }

  async function loadUserGrowth(confirmedSeries, confirmedCoverage) {
    try {
      // A legacy response without a series can use the standalone report.
      // An explicitly unavailable or incomplete combined receipt is not a fresh report.
      const data =
        confirmedSeries === undefined
          ? await AdminShared.api('/api/admin/metrics/timeseries')
          : { series: confirmedSeries, coverage: confirmedCoverage };
      if (!confirmedGrowthRange(data?.series) || !validGrowthCoverage(data.coverage)) {
        throw new Error('Incomplete growth report');
      }
      const body = document.getElementById('an-timeseriesBody');
      if (!body) {
        return 'unknown';
      }
      body.innerHTML = data.series
        .map(
          (row, index) => `<tr style="${index % 2 ? 'background:#f7f6f3' : ''}">
            <td style="padding:.5rem 1rem;font-size:.875rem;color:#3d4955">${row.date}</td>
            <td style="padding:.5rem 1rem;text-align:center;font-size:.875rem">${row.signups}</td>
            <td style="padding:.5rem 1rem;text-align:center;font-size:.875rem">${row.plans}</td>
          </tr>`
        )
        .join('');
      const { unknownSignupDates, unknownPlanDates } = data.coverage;
      if (unknownSignupDates || unknownPlanDates) {
        growthCoverage(
          `Unknown or invalid creation dates excluded (any age): ${unknownSignupDates} signup records, ${unknownPlanDates} plan records.`
        );
        return 'partial';
      }
      growthCoverage('');
      return 'available';
    } catch {
      growthCoverage('');
      const body = document.getElementById('an-timeseriesBody');
      if (body) {
        body.innerHTML =
          '<tr><td colspan="3" style="padding:1.5rem;text-align:center;color:#566176">Failed to load timeseries data</td></tr>';
      }
      return 'unavailable';
    }
  }

  async function loadAll(generation) {
    const [revenue, metrics] = await Promise.all([
      loadRevenue(generation).catch(() => ['unavailable', 'unavailable']),
      loadMetrics(),
    ]);
    if (generation === overviewGeneration && window.AdminOverviewActive === true) {
      const growth = await loadUserGrowth(metrics.series, metrics.coverage);
      if (generation === overviewGeneration && window.AdminOverviewActive === true) {
        snapshot = [...revenue, metrics.availability, growth];
      }
    }
  }

  function ensureLiveRefreshStatus() {
    let status = document.getElementById('analyticsLiveRefreshStatus');
    if (status || !refreshButton || !refreshButton.parentElement) {
      return status;
    }
    status = document.createElement('span');
    status.id = 'analyticsLiveRefreshStatus';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.style.cssText =
      'display:inline-flex;align-items:center;gap:7px;padding:7px 11px;border:1px solid #bbf7d0;border-radius:999px;background:#f0fdf4;color:#166534;font-size:12px;font-weight:700';
    status.innerHTML =
      '<span data-live-dot aria-hidden="true" style="width:8px;height:8px;border-radius:50%;background:#16a34a;box-shadow:0 0 0 4px rgba(22,163,74,.12)"></span><span data-live-text>Checking sources…</span>';
    refreshButton.parentElement.insertBefore(status, refreshButton);
    return status;
  }

  function updateLiveRefreshStatus(state) {
    const status = ensureLiveRefreshStatus();
    if (!status) {
      return;
    }
    const dot = status.querySelector('[data-live-dot]');
    const text = status.querySelector('[data-live-text]');
    const settings = {
      paused: ['#e2e8f0', '#f8fafc', '#64748b', '#94a3b8', 'Paused while this tab is hidden'],
      refreshing: ['#bae6fd', '#f0f9ff', '#075985', '#0284c7', 'Refreshing live analytics…'],
      current: ['#bbf7d0', '#f0fdf4', '#166534', '#16a34a', 'Current · refreshes every 15s'],
      partial: ['#fde68a', '#fffbeb', '#78350f', '#92400e', 'Some reports unavailable'],
      unavailable: ['#fecaca', '#fff1f2', '#991b1b', '#b91c1c', 'Reports unavailable'],
      unknown: ['#e2e8f0', '#f8fafc', '#334155', '#64748b', 'Status unknown'],
    }[state];
    status.style.borderColor = settings[0];
    status.style.background = settings[1];
    status.style.color = settings[2];
    if (dot) {
      dot.style.background = settings[3];
      dot.style.boxShadow = `0 0 0 4px ${state === 'paused' ? 'rgba(148,163,184,.12)' : state === 'refreshing' ? 'rgba(2,132,199,.12)' : 'rgba(22,163,74,.12)'}`;
    }
    if (text) {
      text.textContent =
        settings[4] +
        (lastGood && ['partial', 'unavailable'].includes(state)
          ? ` · Last complete refresh: ${lastGood}`
          : '');
    }
  }

  function isSpecificPostHogDestination(value) {
    if (!value) {
      return false;
    }
    try {
      return /^\/project\/[^/]+(?:\/|$)/.test(new URL(value, window.location.href).pathname);
    } catch {
      return false;
    }
  }

  function ensurePostHogGuidance() {
    const link = document.getElementById('behaviourPosthogLink');
    if (!link || !link.parentElement) {
      return;
    }
    let guidance = document.getElementById('behaviourPosthogGuidance');
    if (!link.hidden && !isSpecificPostHogDestination(link.getAttribute('href') || '')) {
      link.hidden = true;
      if (!guidance) {
        guidance = document.createElement('span');
        guidance.id = 'behaviourPosthogGuidance';
        guidance.style.cssText =
          'display:block;padding:9px 11px;border:1px solid #fde68a;border-radius:10px;background:#fffbeb;color:#92400e;font-size:12px;font-weight:700';
        link.insertAdjacentElement('afterend', guidance);
      }
      guidance.textContent =
        'PostHog needs an exact project URL. Add POSTHOG_DASHBOARD_URL in Railway, then redeploy.';
      guidance.hidden = false;
    } else if (guidance) {
      guidance.hidden = true;
    }
  }

  function syncRefreshControls() {
    if (!refreshButton) {
      return;
    }
    const payments = document.getElementById('panel-payments')?.hidden === false;
    const status = ensureLiveRefreshStatus();
    if (status) {
      status.hidden = payments;
      status.style.display = payments ? 'none' : 'inline-flex';
    }
    refreshButton.disabled = !payments && refreshInFlight;
    refreshButton.style.opacity = refreshButton.disabled ? '0.6' : '';
    const label = payments
      ? 'Refresh payment records'
      : 'Refresh overview now. Overview refreshes every 15 seconds.';
    refreshButton.setAttribute('aria-label', label);
    refreshButton.title = label;
  }

  async function runRefresh() {
    if (refreshInFlight || window.AdminOverviewActive !== true) {
      return;
    }
    const generation = overviewGeneration;
    refreshInFlight = true;
    updateLiveRefreshStatus('refreshing');
    syncRefreshControls();
    try {
      document.dispatchEvent(new Event('analytics:overview-refresh'));
      await loadAll(generation);
    } finally {
      refreshInFlight = false;
      syncRefreshControls();
      if (refreshQueued && window.AdminOverviewActive === true) {
        refreshQueued = false;
        runRefresh();
      } else {
        window.setTimeout(ensurePostHogGuidance, 250);
        displayFreshness();
      }
    }
  }

  function clearAutoRefresh() {
    if (autoRefreshTimer) {
      window.clearTimeout(autoRefreshTimer);
      autoRefreshTimer = null;
    }
  }

  function scheduleAutoRefresh() {
    clearAutoRefresh();
    if (window.AdminOverviewActive !== true) {
      return;
    }
    autoRefreshTimer = window.setTimeout(() => {
      if (window.AdminOverviewActive === true) {
        runRefresh();
        scheduleAutoRefresh();
      }
    }, AUTO_REFRESH_INTERVAL_MS);
  }

  function syncOverviewActivity() {
    syncRefreshControls();
    const active =
      document.visibilityState === 'visible' &&
      document.getElementById('panel-payments')?.hidden !== false;
    if (window.AdminOverviewActive === active) {
      return;
    }
    window.AdminOverviewActive = active;
    overviewGeneration++;
    if (!active) {
      refreshQueued = false;
      clearAutoRefresh();
      updateLiveRefreshStatus('paused');
      return;
    }
    loadDecisionAssets();
    if (refreshInFlight) {
      refreshQueued = true;
    } else {
      runRefresh();
    }
    scheduleAutoRefresh();
  }

  function init() {
    window.AdminOverviewRefreshManaged = true;
    refreshButton = document.getElementById('analyticsRefreshBtn');
    const paymentsVisible = () => document.getElementById('panel-payments')?.hidden === false;
    // A single dispatcher consults the visible tab even after a deep-link or tab switch.
    window.refreshDashboardData = () => {
      if (paymentsVisible()) {
        window.AdminPayments?.reload();
      } else {
        refreshButton?.click();
      }
    };
    refreshButton?.addEventListener(
      'click',
      event => {
        if (paymentsVisible()) {
          event.stopImmediatePropagation();
          window.AdminPayments?.reload();
        }
      },
      true
    );
    syncRefreshControls();
    if (refreshButton) {
      refreshButton.addEventListener('click', runRefresh);
    }
    document.addEventListener('analytics:freshness', displayFreshness);
    document.addEventListener('visibilitychange', syncOverviewActivity);
    window.addEventListener('pagehide', () => {
      clearAutoRefresh();
      window.AdminOverviewActive = false;
      overviewGeneration++;
    });
    window.addEventListener('pageshow', syncOverviewActivity);
  }

  // ── Tabs: Overview and Payments share this page ────────────────────────────────
  function mountTabs() {
    if (!window.AdminTabs) {
      return;
    }
    const tab = (name, onShow) => ({
      name,
      button: document.getElementById(`tab-${name}`),
      panel: document.getElementById(`panel-${name}`),
      onShow,
    });
    const tabs = window.AdminTabs.mount({
      tabs: [
        tab('overview', syncOverviewActivity),
        tab('payments', () => {
          syncOverviewActivity();
          window.AdminPayments?.start();
        }),
      ],
      activeClass: 'admin-tab--active',
      initial: 'overview',
    });
    document.querySelectorAll('[data-open-tab]').forEach(link => {
      link.addEventListener('click', event => {
        event.preventDefault();
        tabs.show(link.dataset.openTab);
      });
    });
  }

  function start() {
    init();
    mountTabs();
    // The selected deep link must be mounted before any overview source is read.
    syncOverviewActivity();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
