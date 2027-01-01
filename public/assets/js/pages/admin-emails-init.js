'use strict';
(function () {
  let currentPage = 1;
  const EMAIL_PAGE_SIZE = 25;
  // Previous / Next under the log: the server pages the list but the page never offered page 2
  const logPager = AdminPager.mount({
    after: document.getElementById('emailLogRows').closest('.email-log-table-wrap'),
    onChange(page) {
      currentPage = page;
      loadLogs().catch(err => setStatus(err.message, 'error'));
    },
  });
  let currentReviewRequestPage = 1;
  const REVIEW_REQUEST_PAGE_SIZE = 50;
  let reviewRequestSequence = 0;
  let confirmedReviewFilters = '';
  const reviewPager = AdminPager.mount({
    after: document.getElementById('reviewRequestRows').closest('.email-log-table-wrap'),
    onChange(page) {
      const filters = buildReviewRequestQuery();
      filters.delete('page');
      currentReviewRequestPage = filters.toString() === confirmedReviewFilters ? page : 1;
      loadReviewRequests();
    },
  });

  function reportReviewError(error) {
    document.getElementById('reviewRequestCentreStatus').textContent = error.message;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(
      /[&<>"']/g,
      ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[ch]
    );
  }

  function formatDate(value) {
    if (!value) {
      return '—';
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('en-GB', { timeZone: 'Europe/London', timeZoneName: 'short' });
  }

  function formatEventTime(value, source) {
    if (!value) {
      return '—';
    }
    if (source === 'receipt') {
      return `Provider time unknown (receipt ${formatDate(value)})`;
    }
    if (source === 'provider') {
      return formatDate(value);
    }
    return `${formatDate(value)} (time source unverified)`;
  }

  function setStatus(message, type) {
    const el = document.getElementById('emailCentreStatus');
    if (!el) {
      return;
    }
    el.textContent = message || '';
    el.className = `campaigns-status${type ? ` campaigns-status--${type}` : ''}`;
  }

  function renderSummary(summary) {
    const cards = [
      ['Accepted', summary.sent],
      ['Failed', summary.failed],
      ['Delivered', summary.delivered],
      ['Bounced', summary.bounced],
      ['Opened', summary.opened],
      ['Clicked', summary.clicked],
      ['Outbox', summary.outbox],
      ['Suppressed', summary.suppressed],
      ['Queued', summary.queued],
      ['Unconfirmed', summary.unknown],
      ['Last 24h', summary.last24h],
      ['Last 7d', summary.last7d],
    ];
    document.getElementById('emailSummaryCards').innerHTML = cards
      .map(
        ([label, value]) =>
          `<article class="email-stat-card"><span>${escapeHtml(label)}</span><strong>${Number(value || 0).toLocaleString('en-GB')}</strong></article>`
      )
      .join('');
  }

  function renderHealth(health) {
    const provenance = health.verificationProvenance || {};
    const rows = [
      ['Email enabled', health.emailEnabled ? 'Yes' : 'No'],
      ['Postmark configured', health.postmarkConfigured ? 'Yes' : 'No'],
      ['Provider status', health.provider || 'unknown'],
      ['Default from', health.defaultFrom || 'Not configured'],
      ['Email domain', health.emailDomain || 'Not configured'],
      ['Campaign stream', health.campaignMessageStream || 'outbound'],
      ['Last webhook received', formatDate(health.lastWebhookAt)],
      ['Verification users checked', provenance.checkedUsers],
      ['Verification critical issues', provenance.criticalIssues],
      ['Verification warnings', provenance.warnings],
      [
        'Email/password users missing verification logs',
        provenance.emailPasswordUsersMissingVerificationEmailLogs,
      ],
      ['Google users with valid provenance', provenance.googleUsersWithValidProvenance],
      ['Facebook users with valid provenance', provenance.facebookUsersWithValidProvenance],
      ['Verification email logs', provenance.verificationEmailLogs],
      ['Verification emails saved to outbox', provenance.outboxVerificationEmailLogs],
      ['Failed verification emails', provenance.failedVerificationEmailLogs],
      ['Bounced verification emails', provenance.bouncedVerificationEmailLogs],
      ['Last verification email attempt', formatDate(provenance.lastVerificationEmailAttemptAt)],
      [
        'Last successful verification email',
        formatDate(provenance.lastSuccessfulVerificationEmailAt),
      ],
      ['Last failed verification email', formatDate(provenance.lastFailedVerificationEmailAt)],
    ];
    document.getElementById('emailHealthList').innerHTML = rows
      .map(
        ([term, desc]) =>
          `<div><dt>${escapeHtml(term)}</dt><dd>${escapeHtml(desc ?? '—')}</dd></div>`
      )
      .join('');
  }

  function filterValue(id) {
    return (document.getElementById(id).value || '').trim();
  }

  function buildQuery() {
    const params = new URLSearchParams({
      page: String(currentPage),
      limit: String(EMAIL_PAGE_SIZE),
    });
    [
      ['recipient', 'emailFilterRecipient'],
      ['subject', 'emailFilterSubject'],
      ['template', 'emailFilterTemplate'],
      ['status', 'emailFilterStatus'],
      ['messageStream', 'emailFilterMessageStream'],
      ['tag', 'emailFilterTag'],
      ['fromDate', 'emailFilterFromDate'],
      ['toDate', 'emailFilterToDate'],
    ].forEach(([key, id]) => {
      const value = filterValue(id);
      if (value) {
        params.set(key, value);
      }
    });
    return params;
  }

  function renderLogs(data) {
    const rows = document.getElementById('emailLogRows');
    const items = data.items || [];
    if (!items.length) {
      rows.innerHTML =
        '<tr><td colspan="8" class="email-log-empty">No email activity matches these filters.</td></tr>';
    } else {
      rows.innerHTML = items
        .map(item => {
          const lastEvent = item.lastEventAt
            ? `${item.lastEventType || 'Provider event'} · ${formatEventTime(item.lastEventAt, item.lastEventTimeSource)}`
            : '—';
          return `<tr role="row">
            <td role="cell" data-label="Date/time">${escapeHtml(formatDate(item.createdAt || item.attemptedAt))}</td>
            <td role="cell" data-label="Recipient">${escapeHtml(item.to || (item.recipients || []).join(', '))}</td>
            <td role="cell" data-label="Subject">${escapeHtml(item.subject)}</td>
            <td role="cell" data-label="Template">${escapeHtml(item.template || '—')}</td>
            <td role="cell" data-label="Stream">${escapeHtml(item.messageStream || 'outbound')}</td>
            <td role="cell" data-label="Status"><span class="email-status email-status--${escapeHtml(item.status)}">${escapeHtml(item.status === 'sent' ? 'accepted' : item.status)}</span></td>
            <td role="cell" data-label="Last event">${escapeHtml(lastEvent)}${item.lastEventReceiptAt ? `<br><span class="small">Event received ${escapeHtml(formatDate(item.lastEventReceiptAt))}</span>` : ''}</td>
            <td role="cell" data-label="Actions"><button class="btn btn-secondary btn-sm" type="button" data-log-id="${escapeHtml(item.id)}">View details</button></td>
          </tr>`;
        })
        .join('');
    }
    const pagination = data.pagination || {};
    logPager.update({
      page: pagination.page || 1,
      size: EMAIL_PAGE_SIZE,
      total: pagination.total || 0,
      noun: 'emails',
    });
  }

  function reviewRequestStatusLabel(status) {
    return (
      {
        pending: 'Preparing',
        sent: 'Sent',
        opened: 'Opened',
        completed: 'Completed',
        failed: 'Failed',
        expired: 'Expired',
      }[status] || 'Unknown'
    );
  }

  function buildReviewRequestQuery() {
    const params = new URLSearchParams({
      page: String(currentReviewRequestPage),
      limit: String(REVIEW_REQUEST_PAGE_SIZE),
    });
    [
      ['supplier', 'reviewRequestFilterSupplier'],
      ['recipient', 'reviewRequestFilterRecipient'],
      ['status', 'reviewRequestFilterStatus'],
    ].forEach(([key, id]) => {
      const value = filterValue(id);
      if (value) {
        params.set(key, value);
      }
    });
    return params;
  }

  function renderReviewRequestSummary(summary) {
    const cards = [
      ['Total', summary.total],
      ['Active', summary.active],
      ['Opened', summary.opened],
      ['Completed', summary.completed],
      ['Failed', summary.failed],
      ['Expired', summary.expired],
      ['Needs attention', summary.deliveryIssues],
      ['Conversion', `${Number(summary.conversionRate || 0).toFixed(1)}%`],
    ];
    document.getElementById('reviewRequestSummaryCards').innerHTML = cards
      .map(
        ([label, value]) =>
          `<article class="email-stat-card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(
            value ?? 0
          )}</strong></article>`
      )
      .join('');
  }

  function renderReviewRequests(data) {
    renderReviewRequestSummary(data.summary || {});
    const rows = document.getElementById('reviewRequestRows');
    const items = data.items || [];
    if (!items.length) {
      rows.innerHTML =
        '<tr><td colspan="7" class="email-log-empty">No review requests match these filters.</td></tr>';
    } else {
      rows.innerHTML = items
        .map(item => {
          const outcome = item.completedAt
            ? `Completed ${formatDate(item.completedAt)}`
            : item.failedAt
              ? `Failed ${formatDate(item.failedAt)}`
              : item.expiredAt || item.status === 'expired'
                ? `Expired ${formatDate(item.expiredAt || item.expiresAt)}`
                : item.retryAt
                  ? `Retry ${formatDate(item.retryAt)}`
                  : 'In progress';
          const linkedEmail = item.emailLogId
            ? `<button class="btn btn-secondary btn-sm" type="button" data-log-id="${escapeHtml(
                item.emailLogId
              )}">Open email log</button>`
            : '—';
          const error = item.lastError
            ? `<span class="review-request-admin-error">${escapeHtml(item.lastError)}</span>`
            : '';
          return `<tr role="row">
            <td role="cell" data-label="Created">${escapeHtml(formatDate(item.createdAt))}</td>
            <td role="cell" data-label="Trade business"><strong>${escapeHtml(item.supplierName || 'Unknown supplier')}</strong><span class="email-table-subtext">${escapeHtml(item.supplierId || '—')}</span></td>
            <td role="cell" data-label="Recipient"><strong>${escapeHtml(item.customerName || item.customerEmail)}</strong>${item.customerName ? `<span class="email-table-subtext">${escapeHtml(item.customerEmail)}</span>` : ''}</td>
            <td role="cell" data-label="Request"><span class="email-status review-request-status--${escapeHtml(item.status)}">${escapeHtml(
              reviewRequestStatusLabel(item.status)
            )}</span><span class="email-table-subtext">Expires ${escapeHtml(
              formatDate(item.expiresAt)
            )}</span></td>
            <td role="cell" data-label="Delivery"><strong>${escapeHtml(item.deliveryStatus || item.status)}</strong><span class="email-table-subtext">${escapeHtml(item.deliveryProvider || '—')}</span>${error}</td>
            <td role="cell" data-label="Outcome">${escapeHtml(outcome)}</td>
            <td role="cell" data-label="Email">${linkedEmail}</td>
          </tr>`;
        })
        .join('');
    }
    const pagination = data.pagination || {};
    currentReviewRequestPage = pagination.page || 1;
    document.getElementById('reviewRequestPagination').textContent =
      `Page ${currentReviewRequestPage} of ${pagination.totalPages || 1}`;
    reviewPager.update({
      page: currentReviewRequestPage,
      size: pagination.limit || REVIEW_REQUEST_PAGE_SIZE,
      total: pagination.total || 0,
      noun: 'review requests',
    });
  }

  async function loadReviewRequests() {
    const status = document.getElementById('reviewRequestCentreStatus');
    const sequence = ++reviewRequestSequence;
    const query = buildReviewRequestQuery();
    status.textContent = 'Loading review request operations…';
    try {
      const data = await AdminShared.api(
        `/api/admin/email-centre/review-requests?${query.toString()}`,
        'GET'
      );
      if (sequence !== reviewRequestSequence) {
        return;
      }
      renderReviewRequests(data);
      query.delete('page');
      confirmedReviewFilters = query.toString();
      status.textContent = '';
    } catch (error) {
      if (sequence === reviewRequestSequence) {
        reportReviewError(error);
      }
    }
  }

  async function loadSummary() {
    const data = await AdminShared.api('/api/admin/email-centre/summary', 'GET');
    renderSummary(data.summary || {});
    renderHealth(data.health || {});
  }

  async function loadLogs() {
    setStatus('Loading email activity…', '');
    const data = await AdminShared.api(`/api/admin/email-logs?${buildQuery().toString()}`, 'GET');
    renderLogs(data);
    setStatus('', '');
  }

  async function openDetail(id) {
    const data = await AdminShared.api(`/api/admin/email-logs/${encodeURIComponent(id)}`, 'GET');
    const item = data.item || {};
    document.getElementById('emailLogDetailTitle').textContent = item.subject || 'Email details';
    document.getElementById('emailLogDetailMeta').textContent =
      `${item.to || 'Unknown recipient'} · ${item.status || 'unknown'}`;
    const fields = [
      ['Recipient', item.to],
      ['From', item.from],
      ['Subject', item.subject],
      ['Template', item.template || '—'],
      ['Tags', (item.tags || []).join(', ') || '—'],
      ['Message stream', item.messageStream],
      ['Provider', item.provider],
      [
        'Outbox metadata',
        item.outboxSaved === false
          ? 'Unavailable'
          : item.outboxSaved === true
            ? 'Saved (not email delivery)'
            : '—',
      ],
      ['Postmark MessageID', item.postmarkMessageId || '—'],
      ['Status', item.status === 'sent' ? 'accepted' : item.status],
      ['Created', formatDate(item.createdAt || item.attemptedAt)],
      ['Attempted', formatDate(item.attemptedAt)],
      ['Accepted', formatDate(item.sentAt)],
      ['Status event time', formatEventTime(item.statusEventAt, item.statusEventTimeSource)],
      ['Last event', item.lastEventType || '—'],
      ['Last event time', formatEventTime(item.lastEventAt, item.lastEventTimeSource)],
      ['Event receipt time', formatDate(item.lastEventReceiptAt)],
      ['Last callback received', formatDate(item.lastEventReceivedAt)],
      ['Error', item.errorMessage || '—'],
    ];
    const timeline = [...(item.events || [])]
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
      .map(
        event =>
          `<li><strong>${escapeHtml(event.type)}</strong><span>Event ${escapeHtml(event.receivedAt ? formatEventTime(event.timestamp, event.timestampSource) : formatDate(event.timestamp))}${event.receivedAt ? ` · Received ${escapeHtml(formatDate(event.receivedAt))}` : ''}</span><p>${escapeHtml(event.summary || '')}</p></li>`
      )
      .join('');
    document.getElementById('emailLogDetailBody').innerHTML = `
      <dl class="email-log-detail-grid">${fields.map(([term, desc]) => `<div><dt>${escapeHtml(term)}</dt><dd>${escapeHtml(desc || '—')}</dd></div>`).join('')}</dl>
      <h3>Event timeline</h3>
      <ol class="email-log-timeline">${timeline || '<li>No events recorded yet.</li>'}</ol>`;
    document.getElementById('emailLogDetailDialog').showModal();
  }

  /**
   * Tabs of the Email Centre. The chosen tab is kept in the address (?tab=activity, campaigns,
   * templates, reviewRequests or health), which is how the old Campaigns and Template previews
   * pages redirect here. Campaigns and Templates start when first opened.
   * @returns {void} Nothing.
   */
  function mountTabs() {
    const tab = (name, onShow) => ({
      name,
      button: document.querySelector(`.email-centre-tab[data-tab="${name}"]`),
      panel: document.getElementById(`emailTab${name.charAt(0).toUpperCase()}${name.slice(1)}`),
      onShow,
    });
    window.AdminTabs.mount({
      tabs: [
        tab('activity'),
        tab('campaigns', () => {
          window.AdminCampaigns.start();
          window.AdminCampaignAutomation.start();
        }),
        tab('templates', () => window.AdminEmailPreviews.start()),
        tab('reviewRequests', () =>
          loadReviewRequests()
        ),
        tab('health'),
      ],
      activeClass: 'is-active',
      initial: 'activity',
    });
  }

  function bindEvents() {
    mountTabs();
    document.getElementById('emailLogsRefresh').addEventListener('click', () => {
      currentPage = 1;
      Promise.all([loadSummary(), loadLogs()]).catch(err => setStatus(err.message, 'error'));
    });
    document.getElementById('emailFiltersClear').addEventListener('click', () => {
      document
        .querySelectorAll('#emailTabActivity .email-centre-filters input, #emailTabActivity .email-centre-filters select')
        .forEach(el => {
          el.value = '';
        });
      currentPage = 1;
      loadLogs().catch(err => setStatus(err.message, 'error'));
    });
    document.getElementById('emailLogRows').addEventListener('click', event => {
      const button = event.target.closest('[data-log-id]');
      if (button) {
        openDetail(button.getAttribute('data-log-id')).catch(err =>
          setStatus(err.message, 'error')
        );
      }
    });
    document.getElementById('reviewRequestsRefresh').addEventListener('click', () => {
      currentReviewRequestPage = 1;
      loadReviewRequests();
    });
    document.getElementById('reviewRequestFiltersClear').addEventListener('click', () => {
      document
        .querySelectorAll('#emailTabReviewRequests input, #emailTabReviewRequests select')
        .forEach(element => {
          element.value = '';
        });
      currentReviewRequestPage = 1;
      loadReviewRequests();
    });
    document.getElementById('reviewRequestRows').addEventListener('click', event => {
      const button = event.target.closest('[data-log-id]');
      if (button) {
        openDetail(button.getAttribute('data-log-id')).catch(err =>
          setStatus(err.message, 'error')
        );
      }
    });
    document.getElementById('emailLogDetailClose').addEventListener('click', () => {
      document.getElementById('emailLogDetailDialog').close();
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    const params = new URLSearchParams(window.location.search);
    const recipient = params.get('recipient');
    if (recipient) {
      document.getElementById('emailFilterRecipient').value = recipient;
    }
    Promise.all([loadSummary(), loadLogs()]).catch(err => setStatus(err.message, 'error'));
    // A link such as /admin-emails?logId=ID (from a user's page) opens that email's details
    const linkedLogId = params.get('logId');
    if (linkedLogId) {
      openDetail(linkedLogId).catch(err =>
        setStatus(`That email could not be opened: ${err.message}`, 'error')
      );
    }
  });
})();
