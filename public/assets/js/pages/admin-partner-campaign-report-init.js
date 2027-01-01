'use strict';
(function () {
  let report = null;
  let pages = { referrals: 1, campaigns: 1, partners: 1 };
  let loadVersion = 0;
  let searchTimer = null;
  const pageKinds = ['referrals', 'campaigns', 'partners'];

  function esc(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtDate(iso) {
    if (!iso) {
      return '—';
    }
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return '—';
    }
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function text(value, fallback) {
    return value && value !== 'direct_or_unknown' && value !== 'unknown_medium' ? value : fallback;
  }

  function setText(id, value) {
    const el = document.getElementById(id);
    if (el) {
      el.textContent = value;
    }
  }

  function qualifierPills(item) {
    const pills = [];
    if (item.packageQualified) {
      pills.push('<span class="pcr-pill">Package</span>');
    }
    if (item.subscriptionQualified) {
      pills.push('<span class="pcr-pill">Subscription</span>');
    }
    if (item.firstReviewQualified) {
      pills.push('<span class="pcr-pill">Review</span>');
    }
    return pills.length ? pills.join(' ') : '<span class="pcr-muted">None yet</span>';
  }

  function renderCampaignSummary() {
    const body = document.getElementById('pcr-campaign-body');
    if (!body) {
      return;
    }
    const rows = report.campaignSummary;
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="7" class="pcr-empty">No campaign data yet.</td></tr>';
      return;
    }
    body.innerHTML = rows
      .map(
        row => `<tr>
      <td>${esc(text(row.source, 'Direct / unknown'))}</td>
      <td>${esc(text(row.medium, 'Unknown'))}</td>
      <td>${esc(text(row.campaign, 'No campaign'))}</td>
      <td><strong>${esc(row.referrals)}</strong></td>
      <td>${esc(row.packageQualified)}</td>
      <td>${esc(row.subscriptionQualified)}</td>
      <td><strong>${esc(row.pointsAwarded)}</strong></td>
    </tr>`
      )
      .join('');
  }

  function renderPartnerSummary() {
    const body = document.getElementById('pcr-partner-body');
    if (!body) {
      return;
    }
    const rows = report.partnerSummary;
    if (!rows.length) {
      body.innerHTML =
        '<tr><td colspan="6" class="pcr-empty">No partner referral data yet.</td></tr>';
      return;
    }
    body.innerHTML = rows
      .map(
        row => `<tr>
      <td><strong>${esc(row.partnerName)}</strong>${row.partnerEmail ? `<div class="pcr-muted">${esc(row.partnerEmail)}</div>` : ''}</td>
      <td><code>${esc(row.partnerRefCode || '—')}</code></td>
      <td><strong>${esc(row.referrals)}</strong></td>
      <td>${esc(row.packageQualified)}</td>
      <td>${esc(row.subscriptionQualified)}</td>
      <td><strong>${esc(row.pointsAwarded)}</strong></td>
    </tr>`
      )
      .join('');
  }

  function renderItems() {
    const body = document.getElementById('pcr-items-body');
    if (!body) {
      return;
    }
    if (!report.items.length) {
      body.innerHTML =
        '<tr><td colspan="7" class="pcr-empty">No referrals match your search.</td></tr>';
      return;
    }
    body.innerHTML = report.items
      .map(
        item => `<tr>
      <td><strong>${esc(item.partnerName)}</strong><div class="pcr-muted">${esc(item.partnerRefCode || '—')}</div></td>
      <td><strong>${esc(item.supplierName)}</strong>${item.supplierCompany ? `<div class="pcr-muted">${esc(item.supplierCompany)}</div>` : ''}</td>
      <td>${esc(text(item.source, 'Direct / unknown'))}<div class="pcr-muted">${esc(text(item.medium, 'Unknown'))}</div></td>
      <td>${esc(text(item.campaign, 'No campaign'))}${item.content ? `<div class="pcr-muted">${esc(item.content)}</div>` : ''}</td>
      <td>${qualifierPills(item)}</td>
      <td><strong>${esc(item.pointsAwarded)}</strong></td>
      <td>${esc(fmtDate(item.supplierCreatedAt || item.createdAt))}</td>
    </tr>`
      )
      .join('');
  }

  function renderPaging(pagination, pending = false) {
    for (const kind of pageKinds) {
      const meta = pagination?.[kind];
      const previous = document.getElementById(`pcr-${kind}-previous`);
      const next = document.getElementById(`pcr-${kind}-next`);
      previous.disabled = !meta || meta.page <= 1;
      next.disabled = !meta || meta.page >= meta.totalPages;
      setText(
        `pcr-${kind}-page`,
        meta
          ? `Page ${meta.page} of ${meta.totalPages} · ${meta.total} total`
          : pending
            ? 'Loading…'
            : 'Unavailable'
      );
      if (meta) {
        pages[kind] = meta.page;
      }
    }
  }

  function renderReport(data) {
    const keys = ['referrals', 'campaignCount', 'partnerCount', 'pointsAwarded'];
    if (
      !data?.ok ||
      !Array.isArray(data.items) ||
      !Array.isArray(data.campaignSummary) ||
      !Array.isArray(data.partnerSummary) ||
      !keys.every(key => Number.isFinite(data.totals?.[key])) ||
      !pageKinds.every(
        kind =>
          Number.isSafeInteger(data.pagination?.[kind]?.page) && data.pagination[kind].page >= 1
      )
    ) {
      throw new Error('Could not confirm campaign report totals.');
    }
    report = data;
    const totals = report.totals;
    setText('pcr-total-referrals', totals.referrals.toLocaleString());
    setText('pcr-total-campaigns', totals.campaignCount.toLocaleString());
    setText('pcr-total-partners', totals.partnerCount.toLocaleString());
    setText('pcr-total-points', totals.pointsAwarded.toLocaleString());
    renderCampaignSummary();
    renderPartnerSummary();
    renderItems();
    renderPaging(data.pagination);
  }

  function renderUnavailable(message, pending) {
    renderPaging(null, pending);
    ['referrals', 'campaigns', 'partners', 'points'].forEach(key =>
      setText(`pcr-total-${key}`, '—')
    );
    for (const [id, columns] of [
      ['pcr-campaign-body', 7],
      ['pcr-partner-body', 6],
      ['pcr-items-body', 7],
    ]) {
      document.getElementById(id).innerHTML =
        `<tr><td colspan="${columns}" class="pcr-empty">${esc(message)}</td></tr>`;
    }
  }

  async function loadReport() {
    clearTimeout(searchTimer);
    const version = ++loadVersion;
    renderUnavailable('Loading…', true);
    const search = document.getElementById('pcr-search').value.trim();
    const params = new URLSearchParams({
      search,
      page: String(pages.referrals),
      campaignPage: String(pages.campaigns),
      partnerPage: String(pages.partners),
      limit: '25',
    });
    try {
      const data = await AdminShared.api(`/api/admin/partners/campaign-report?${params}`);
      if (version === loadVersion) {
        renderReport(data);
      }
    } catch (err) {
      if (version === loadVersion) {
        renderUnavailable(err.message || 'Failed to load campaign report.', false);
      }
    }
  }

  function searchReport() {
    clearTimeout(searchTimer);
    loadVersion++;
    pages = { referrals: 1, campaigns: 1, partners: 1 };
    renderUnavailable('Loading…', true);
    searchTimer = setTimeout(loadReport, 250);
  }

  function bindPageControls(kind) {
    document.getElementById(`pcr-${kind}-previous`).addEventListener('click', () => {
      pages[kind]--;
      loadReport();
    });
    document.getElementById(`pcr-${kind}-next`).addEventListener('click', () => {
      pages[kind]++;
      loadReport();
    });
  }

  function init() {
    document.getElementById('pcr-refresh')?.addEventListener('click', loadReport);
    document.getElementById('pcr-search')?.addEventListener('input', searchReport);
    pageKinds.forEach(bindPageControls);
    loadReport();
  }

  // Runs the first time the Campaign report tab is opened on the Partner Programme page
  let started = false;
  window.AdminCampaignReport = {
    start() {
      if (started) {
        return;
      }
      started = true;
      init();
    },
  };
})();
