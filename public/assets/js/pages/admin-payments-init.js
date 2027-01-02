/**
 * Admin Payment Analytics Initialization
 * Displays payment analytics and transaction history for administrators
 * Uses MongoDB API and integrates with live Stripe analytics
 */

'use strict';
(function () {
  let revenueChart = null;
  let plansChart = null;

  let latest = null;
  let lastGood = null;
  let generation = 0;

  // Filter state
  const currentFilters = {
    status: 'all',
    plan: 'all',
    days: 'all',
  };

  /**
   * Load live Stripe analytics data
   */
  async function loadStripeAnalytics() {
    try {
      const response = await AdminShared.api('/api/admin/stripe-analytics');
      return response;
    } catch (error) {
      console.error('Error loading Stripe analytics:', error);
      return { available: false, status: 'unavailable' };
    }
  }

  /**
   * Load payments from the admin API. Each row already carries the customer, plan, amount after
   * refunds and status group; the headline numbers come with it.
   */
  async function loadPayments() {
    try {
      const response = await AdminShared.api('/api/admin/payments');
      const summary = response?.summary;
      const totals = ['totalTransactions', 'activeSubscriptions'];
      if (
        !Array.isArray(response?.items) ||
        !totals.every(key => Number.isFinite(summary?.[key])) ||
        ![summary.revenueByMonth, summary.planDistribution].every(
          group => group && typeof group === 'object' && !Array.isArray(group)
        )
      ) {
        throw new Error('Incomplete payments response');
      }
      return response;
    } catch (error) {
      console.error('Error loading payments:', error);
      return null;
    }
  }

  function confirmedLocalRevenue(summary) {
    const basis = summary?.revenueBasis;
    return (
      basis?.source === 'local_ledger' &&
      basis.status === 'confirmed' &&
      basis.currency === 'gbp' &&
      /^\d{4}-(0[1-9]|1[0-2])$/.test(basis.calendarMonthUtc || '') &&
      [
        'totalRevenue',
        'monthRevenue',
        'refundedTotal',
        'undatedRefundTotal',
        'undatedIncomeTotal',
      ].every(key => Number.isFinite(summary[key])) &&
      summary.undatedIncomeTotal >= 0 &&
      summary.undatedRefundTotal >= 0 &&
      summary.refundedTotal >= summary.undatedRefundTotal &&
      Object.values(summary.revenueByMonth || {}).every(Number.isFinite)
    );
  }

  function formatRecordMoney(value, currency) {
    if (!Number.isFinite(value) || typeof currency !== 'string' || !/^[a-z]{3}$/i.test(currency)) {
      return 'N/A';
    }
    try {
      return new Intl.NumberFormat('en-GB', {
        style: 'currency',
        currency: currency.toUpperCase(),
      }).format(value);
    } catch {
      return 'N/A';
    }
  }

  /**
   * Money as pounds and pence, with thousands separators.
   */
  function formatPounds(value) {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(
      Number(value) || 0
    );
  }

  /**
   * Filter payments based on current filters
   */
  function filterPayments(payments) {
    let filtered = [...payments];

    // Filter by status group (paid, pending, failed, refunded, disputed)
    if (currentFilters.status !== 'all') {
      filtered = filtered.filter(payment => payment.statusGroup === currentFilters.status);
    }

    // Filter by plan
    if (currentFilters.plan !== 'all') {
      filtered = filtered.filter(payment => payment.planId === currentFilters.plan);
    }

    // Filter by date
    if (currentFilters.days !== 'all') {
      const days = parseInt(currentFilters.days, 10);
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - days);
      filtered = filtered.filter(payment => new Date(payment.createdAt) >= cutoffDate);
    }

    return filtered;
  }

  /**
   * Month key (YYYY-MM, UTC) for a payment date, matching the server's grouping.
   */
  function monthKeyOf(date) {
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  // Headline figures describe the recorded local ledger, not Stripe's rolling
  // window. Counts remain usable even when sterling totals cannot be confirmed.
  function renderStats(stats, stripeAnalytics) {
    const confirmed = confirmedLocalRevenue(stats);
    const setText = (id, value) => {
      const element = document.getElementById(id);
      if (element) {
        element.textContent = value;
      }
    };
    setText('totalRevenue', confirmed ? formatPounds(stats.totalRevenue) : 'N/A');
    setText('monthRevenue', confirmed ? formatPounds(stats.monthRevenue) : 'N/A');
    setText('activeSubscriptions', String(stats.activeSubscriptions));
    setText('totalTransactions', String(stats.totalTransactions));
    setText('subscriptionChange', 'Active and trialing subscriptions');
    setText('transactionChange', 'All payment records');

    if (confirmed) {
      const refunded =
        stats.refundedTotal > 0 ? `, ${formatPounds(stats.refundedTotal)} refunded` : '';
      setText('revenueChange', `Recorded local net receipts${refunded}`);
      const undated = undatedReceiptsNote(stats);
      setText(
        'monthChange',
        `${stats.revenueBasis.calendarMonthUtc} UTC · ${undated ? 'Partial · ' : ''}dated net receipts${undated}`
      );
    } else {
      const reason = stats.revenueBasis?.status === 'amount_unconfirmed' ? 'amount' : 'currency';
      setText('revenueChange', `Local receipt ${reason} unconfirmed; total unavailable`);
      setText('monthChange', 'Calendar-month total unavailable');
    }

    renderStripeRollingReceipts(stripeAnalytics);
  }

  function undatedReceiptsNote(stats) {
    const notes = [];
    if (stats.undatedIncomeTotal > 0) {
      notes.push(`${formatPounds(stats.undatedIncomeTotal)} receipts have no confirmed date`);
    }
    if (stats.undatedRefundTotal > 0) {
      notes.push(`${formatPounds(stats.undatedRefundTotal)} refunds have no confirmed date`);
    }
    return notes.length ? `; ${notes.join('; ')}` : '';
  }

  function renderStripeRollingReceipts(stripeAnalytics) {
    const element = document.getElementById('providerRollingReceipts');
    if (!element) {
      return;
    }
    // The provider rolling-window receipt is separate from the currency and
    // dates in the local ledger. Legacy scalar provider figures are unconfirmed.
    const provider = window.AdminStripeReporting;
    const providerAvailable = provider?.hasCompleteReport(stripeAnalytics);
    element.textContent = providerAvailable
      ? `Stripe net receipts (rolling 30 days): ${provider.formatRows(stripeAnalytics.chargeTotals, 'netMinor', 'No captured charges').join('; ')}`
      : 'Stripe net receipts (rolling 30 days): N/A';
  }

  /**
   * Render revenue chart
   */
  function renderRevenueChart(summary) {
    const stats = summary;
    const ctx = document.getElementById('revenueChart');
    if (!ctx) {
      return;
    }

    revenueChart?.destroy();
    revenueChart = null;
    const confirmed = confirmedLocalRevenue(stats);
    ctx.hidden = !confirmed;
    const evidence = document.getElementById('revenueChartEvidence');
    if (evidence) {
      const undated = undatedReceiptsNote(stats);
      evidence.textContent = confirmed
        ? undated
          ? `Partial dated series${undated}`
          : ''
        : 'Local revenue series unavailable.';
    }
    if (!confirmed || typeof Chart !== 'function') {
      return;
    }

    // Use the reported UTC calendar month rather than the browser clock.
    const months = [];
    const revenues = [];
    const now = new Date(`${stats.revenueBasis.calendarMonthUtc}-01T00:00:00Z`);

    for (let i = 11; i >= 0; i--) {
      const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const monthKey = monthKeyOf(date);
      const monthLabel = date.toLocaleDateString('en-GB', {
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });

      months.push(monthLabel);
      revenues.push(stats.revenueByMonth[monthKey] || 0);
    }

    revenueChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: months,
        datasets: [
          {
            label: 'Dated local net receipts (£)',
            data: revenues,
            borderColor: 'rgb(59, 130, 246)',
            backgroundColor: 'rgba(59, 130, 246, 0.1)',
            tension: 0.3,
            fill: true,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: true,
        plugins: {
          legend: {
            display: false,
          },
        },
        scales: {
          y: {
            beginAtZero: true,
            ticks: {
              callback(value) {
                return `£${value.toFixed(0)}`;
              },
            },
          },
        },
      },
    });
  }

  /**
   * Render plans distribution chart
   */
  function renderPlansChart(summary) {
    const stats = summary;
    const ctx = document.getElementById('plansChart');
    if (!ctx || typeof Chart !== 'function') {
      return;
    }

    // Destroy existing chart
    if (plansChart) {
      plansChart.destroy();
    }

    const planLabels = {
      pro_monthly: 'Pro Monthly',
      pro_plus_monthly: 'Pro+ Monthly',
      pro_yearly: 'Pro Yearly',
      pro_plus_yearly: 'Pro+ Yearly',
      other: 'Other',
    };

    const labels = [];
    const data = [];
    const colors = [
      'rgb(59, 130, 246)',
      'rgb(147, 51, 234)',
      'rgb(16, 185, 129)',
      'rgb(245, 158, 11)',
      'rgb(156, 163, 175)',
    ];

    Object.entries(stats.planDistribution).forEach(([planId, count]) => {
      labels.push(planLabels[planId] || planId);
      data.push(count);
    });

    plansChart = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [
          {
            data,
            backgroundColor: colors,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: true,
        plugins: {
          legend: {
            position: 'bottom',
          },
        },
      },
    });
  }

  /**
   * Render payments table
   */
  function renderPaymentsTable(payments, emptyMessage) {
    const tbody = document.getElementById('paymentsTableBody');
    if (!tbody) {
      return;
    }

    if (payments.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align: center; padding: 2rem; color: #566176;">
            ${emptyMessage}
          </td>
        </tr>
      `;
      return;
    }

    const statusLabels = {
      paid: 'Paid',
      pending: 'Pending',
      failed: 'Failed',
      refunded: 'Refunded',
      disputed: 'Disputed',
    };

    tbody.innerHTML = payments
      .map(payment => {
        const customer = payment.customerName || payment.customerEmail || 'Unknown customer';
        const email =
          payment.customerName && payment.customerEmail
            ? `<br><span class="small">${AdminShared.escapeHtml(payment.customerEmail)}</span>`
            : '';
        const planName = payment.planName || 'N/A';
        const date = new Date(payment.createdAt).toLocaleDateString('en-GB', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
        const group = payment.statusGroup in statusLabels ? payment.statusGroup : 'pending';
        // A subscription payment's money is recorded on its invoice, so some have no amount here
        const amountCurrency = Object.hasOwn(payment, 'amountCurrency')
          ? payment.amountCurrency
          : payment.currency;
        const amountCell =
          payment.amount === null
            ? '<span class="small" title="The amount is recorded on the invoice">See invoice</span>'
            : formatRecordMoney(payment.amount, amountCurrency);
        const refundNote =
          payment.refundedAmount > 0
            ? `<br><span class="small">${formatRecordMoney(payment.refundedAmount, amountCurrency)} refunded</span>`
            : '';

        const statusLabel =
          payment.status === 'partially_refunded' ? 'Partially refunded' : statusLabels[group];
        const refundState =
          {
            requested: 'Refund needs reconciliation',
            reconciling: 'Refund needs reconciliation',
            pending: 'Refund pending',
            requires_action: 'Refund awaiting provider action',
            failed: 'Refund failed',
            canceled: 'Refund cancelled',
          }[payment.refundOperationStatus] || '';

        return `
          <tr>
            <td>${date}</td>
            <td>${AdminShared.escapeHtml(customer)}${email}</td>
            <td>${AdminShared.escapeHtml(planName)}</td>
            <td>${amountCell}${refundNote}</td>
            <td>
              <span class="payment-status payment-status--${group}" title="${AdminShared.escapeHtml(payment.status)}">
                ${statusLabel}
              </span>
              ${refundState ? `<br><span class="small">${refundState}</span>` : ''}
            </td>
            <td style="font-family: monospace; font-size: 0.875rem;">
              ${AdminShared.escapeHtml((payment.id || '').substring(0, 8))}...
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function showUnavailable() {
    [
      'totalRevenue',
      'monthRevenue',
      'activeSubscriptions',
      'totalTransactions',
      'revenueChange',
      'subscriptionChange',
      'monthChange',
      'transactionChange',
    ].forEach(id => {
      const element = document.getElementById(id);
      if (element) {
        element.textContent = '—';
      }
    });
    revenueChart?.destroy();
    plansChart?.destroy();
    revenueChart = null;
    plansChart = null;
    const chart = document.getElementById('revenueChart');
    if (chart) {
      chart.hidden = true;
    }
    const evidence = document.getElementById('revenueChartEvidence');
    if (evidence) {
      evidence.textContent = 'Local revenue series unavailable.';
    }
    renderPaymentsTable([], 'Payment records unavailable');
    const status = document.getElementById('paymentsCount');
    if (status) {
      status.textContent = lastGood
        ? `Unavailable. Last successful refresh: ${lastGood.toLocaleString('en-GB')}. Retry with Refresh Data.`
        : 'Unavailable. Retry with Refresh Data.';
    }
  }

  async function reload(announce = true) {
    const request = ++generation;
    const [data, stripe] = await Promise.all([loadPayments(), loadStripeAnalytics()]);
    if (request !== generation) {
      return;
    }
    const provider = window.AdminStripeReporting?.reportState(stripe) || 'unknown';
    const connected = provider === 'available';
    const disabled = provider === 'disabled';
    const indicator = document.getElementById('stripeStatus');
    if (indicator) {
      indicator.textContent = connected
        ? 'Connected'
        : disabled
          ? 'Not configured'
          : provider === 'partial'
            ? 'Incomplete'
            : provider === 'unknown'
              ? 'Unknown'
              : 'Unavailable';
      indicator.style.background = connected ? '#dcfce7' : '#fef3c7';
      indicator.style.color = connected ? '#166534' : '#92400e';
    }
    if (!data) {
      latest = null;
      showUnavailable();
      renderStripeRollingReceipts(stripe);
      if (announce) {
        AdminShared.showToast('Payment records unavailable', 'error');
      }
      return;
    }
    lastGood = new Date();
    latest = { ...data, stripe };
    redraw();
    if (announce) {
      if (connected || disabled) {
        AdminShared.showToast('Payment records refreshed', 'success');
      } else {
        AdminShared.showToast(
          provider === 'partial'
            ? 'Payment records refreshed; Stripe incomplete'
            : 'Payment records refreshed; Stripe unavailable',
          'warning'
        );
      }
    }
  }

  function redraw() {
    if (latest) {
      refreshData(latest.items, latest.summary, latest.stripe);
    }
  }

  function setupEventListeners() {
    const filterBindings = [
      ['statusFilter', 'status'],
      ['planFilter', 'plan'],
      ['dateFilter', 'days'],
    ];
    filterBindings.forEach(([elementId, key]) => {
      const element = document.getElementById(elementId);
      if (element) {
        element.addEventListener('change', event => {
          currentFilters[key] = event.target.value;
          redraw();
        });
      }
    });

    const refreshButton = document.getElementById('refreshBtn');
    if (refreshButton) {
      refreshButton.addEventListener('click', reload);
    }
  }

  /**
   * Redraw everything for the current filters
   */
  function refreshData(payments, summary, stripeAnalytics) {
    const filteredPayments = filterPayments(payments);

    renderStats(summary, stripeAnalytics);
    renderRevenueChart(summary);
    renderPlansChart(summary);
    renderPaymentsTable(
      filteredPayments,
      payments.length ? 'No payments match these filters' : 'No payments recorded'
    );

    const countEl = document.getElementById('paymentsCount');
    if (countEl) {
      countEl.textContent = `Showing ${filteredPayments.length} of ${payments.length} payments`;
    }
  }

  // Payments is a tab of the Analytics page: load its data the first time the tab is opened.
  let started = false;
  function start() {
    if (started) {
      return;
    }
    started = true;
    window.AdminClosureBilling?.start();
    setupEventListeners();
    reload(false);
  }

  window.AdminPayments = { start, reload };
})();
