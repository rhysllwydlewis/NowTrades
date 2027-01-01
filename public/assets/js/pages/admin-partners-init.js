/**
 * Admin Partners Page — init
 * Loads and manages partner accounts from the admin panel.
 */
'use strict';
(function () {
  let allPartners = [];
  let currentDetailId = null;

  // ── Helpers ──────────────────────────────────────────────────────────────────

  function esc(str) {
    const d = document.createElement('div');
    d.textContent = str ?? '';
    return d.innerHTML.replace(/"/g, '&quot;');
  }

  function fmtDate(iso) {
    if (!iso) {
      return '—';
    }
    return new Date(iso).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  function showToast(msg, type = 'success') {
    const t = document.getElementById('partner-toast');
    if (!t) {
      return;
    }
    t.textContent = msg;
    t.className = `partner-toast partner-toast--${type} show`;
    setTimeout(() => t.classList.remove('show'), 3200);
  }

  function statusBadge(status) {
    if (status === 'deleted') {
      return `<span class="p-badge p-badge--deleted">Deleted User</span>`;
    }
    if (status === 'active') {
      return `<span class="p-badge p-badge--success">Active</span>`;
    }
    return `<span class="p-badge p-badge--inactive">Disabled</span>`;
  }

  // ── Load partners ─────────────────────────────────────────────────────────────

  async function loadPartners() {
    const tbody = document.getElementById('partners-tbody');
    const summary = document.getElementById('partner-summary');

    if (summary) {
      summary.textContent = 'Loading…';
    }
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:2.5rem;color:#566176;">Loading partners…</td></tr>`;
    }

    try {
      const data = await AdminShared.api('/api/admin/partners');
      allPartners = data.items || [];
      updateStats();
      renderTable();
      toggleEmptyState();
      if (summary) {
        summary.textContent =
          allPartners.length === 0
            ? 'No partners yet'
            : `${allPartners.length} partner${allPartners.length === 1 ? '' : 's'}`;
      }
    } catch (err) {
      AdminShared.debugError('Failed to load partners', err);
      if (summary) {
        summary.textContent = 'Error loading';
      }
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:2.5rem;color:#b91c1c;">
          Error loading partners.
          <button class="ef-cta" data-partners-action="reload" style="margin-left:0.5rem;color:#1d4ed8;background:none;border:none;cursor:pointer;text-decoration:underline;">Retry</button>
        </td></tr>`;
      }
    }
  }

  /** Show empty-state hero or table depending on whether partners exist */
  function toggleEmptyState() {
    const tableSection = document.getElementById('partners-table-section');
    const emptyState = document.getElementById('ap-empty-state');
    const progInfo = document.getElementById('ap-programme-info');
    const hasPartners = allPartners.length > 0;

    if (tableSection) {
      tableSection.hidden = !hasPartners;
    }
    if (emptyState) {
      emptyState.hidden = hasPartners;
    }
    if (progInfo) {
      progInfo.hidden = !hasPartners;
    }

    // Show the partner sign-up URL in the info card
    if (progInfo && hasPartners) {
      const urlEl = document.getElementById('ap-partner-signup-url');
      if (urlEl) {
        const base = window.location.origin;
        urlEl.textContent = `${base}/partner`;
        urlEl.href = '/partner';
      }
    }
  }

  function updateStats() {
    const totalActive = allPartners.filter(p => p.status === 'active').length;
    const knownReferrals = allPartners.every(
      p => p.identityAvailable !== false && Number.isFinite(p.referralCount)
    );
    const knownBalances = allPartners.every(
      p => p.identityAvailable !== false && Number.isFinite(p.credits?.balance)
    );
    const totalReferrals = knownReferrals
      ? allPartners.reduce((s, p) => s + p.referralCount, 0)
      : null;
    const totalBalance = knownBalances
      ? allPartners.reduce((s, p) => s + p.credits.balance, 0)
      : null;

    function setStat(id, value) {
      const el = document.getElementById(id);
      if (!el) {
        return;
      }
      const unavailable = value === null;
      el.textContent = unavailable ? 'Unavailable' : value.toLocaleString();
      el.classList.toggle('ap-stat-value--unavailable', unavailable);
      el.title = unavailable ? 'Some partner records have no confirmed identity or total.' : '';
    }
    setStat('count-total', allPartners.length);
    setStat('count-active', totalActive);
    setStat('count-referrals', totalReferrals);
    setStat('count-credits', totalBalance);
  }

  function renderTable() {
    const tbody = document.getElementById('partners-tbody');
    if (!tbody) {
      return;
    }

    const search = (document.getElementById('partnerSearch')?.value || '').trim().toLowerCase();
    const statusFilter = document.getElementById('statusFilter')?.value || '';

    let list = allPartners;
    if (search) {
      list = list.filter(p =>
        [p.refCode, p.id, p.user?.name, p.user?.email, p.user?.company].some(value =>
          String(value || '')
            .toLowerCase()
            .includes(search)
        )
      );
    }
    if (statusFilter) {
      list = list.filter(p => p.status === statusFilter);
    }

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:2.5rem;color:#566176;">
        No partners match your filters.
        <button class="ef-cta" type="button" id="ap-clear-filters-btn"
          style="margin-left:0.5rem;color:#1d4ed8;background:none;border:none;cursor:pointer;text-decoration:underline;font-size:inherit;">
          Clear filters
        </button>
      </td></tr>`;
      // Wire clear-filters button after inserting HTML
      const clearBtn = document.getElementById('ap-clear-filters-btn');
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          const searchInput = document.getElementById('partnerSearch');
          const statusControl = document.getElementById('statusFilter');
          if (searchInput) {
            searchInput.value = '';
          }
          if (statusControl) {
            statusControl.value = '';
          }
          renderTable();
        });
      }
      return;
    }

    tbody.innerHTML = list
      .map(p => {
        const credits = p.credits || {};
        const isDeleted = p.status === 'deleted';
        const canManage = p.identityAvailable !== false && typeof p.id === 'string' && p.id.trim();
        return `<tr${isDeleted ? ' style="opacity:0.6;"' : ''}>
        <td>
          <strong style="color:#17202f">${esc(p.user?.name || '—')}</strong>
          <br/><small style="color:#566176">${esc(p.user?.email || '')}</small>
          ${p.user?.company ? `<br/><small style="color:#047857">${esc(p.user.company)}</small>` : ''}
        </td>
        <td><code style="color:#4f46e5;font-size:0.8rem;">${esc(p.refCode || '—')}</code></td>
        <td style="color:#566176;font-size:0.85rem;">${fmtDate(p.createdAt)}</td>
        <td style="text-align:center;">${canManage ? p.referralCount || 0 : '—'}</td>
        <td style="text-align:center;color:#b45309;">${canManage ? (credits.totalEarned || 0).toLocaleString() : '—'}</td>
        <td style="text-align:center;color:#047857;font-weight:700;">${canManage ? (credits.balance || 0).toLocaleString() : '—'}</td>
        <td>${statusBadge(p.status)}</td>
        <td>
          ${
            isDeleted
              ? '<span style="color:#566176;font-size:0.8rem;font-style:italic;">Account deleted</span>'
              : !canManage
                ? '<span class="small">Partner ID unavailable</span>'
                : `<div style="display:flex;gap:0.4rem;flex-wrap:nowrap;">
            <button class="ef-cta ap-action-btn ap-action-btn--view" data-action="view" data-id="${esc(p.id)}" aria-label="View ${esc(p.user?.name || 'partner')}">View</button>
            ${
              p.status === 'active'
                ? `<button class="ef-cta ap-action-btn ap-action-btn--disable" data-action="disable" data-id="${esc(p.id)}" aria-label="Disable ${esc(p.user?.name || 'partner')}">Disable</button>`
                : `<button class="ef-cta ap-action-btn ap-action-btn--enable" data-action="enable" data-id="${esc(p.id)}" aria-label="Enable ${esc(p.user?.name || 'partner')}">Enable</button>`
            }
            <button class="ef-cta ap-action-btn ap-action-btn--credit" data-action="credit" data-id="${esc(p.id)}" aria-label="Adjust credits for ${esc(p.user?.name || 'partner')}">Credits</button>
          </div>`
          }
        </td>
      </tr>`;
      })
      .join('');
  }

  // ── Detail panel ──────────────────────────────────────────────────────────────

  // Track whether the current panel load was successful (used to prevent false re-opens)
  let detailPanelLoaded = false;
  let detailLoadGeneration = 0;
  let detailPages = { transactions: 1, referrals: 1 };

  function detailPagingMarkup(kind, meta, partnerId) {
    return `<nav class="admin-partner-paging" aria-label="${kind === 'transactions' ? 'Transaction' : 'Referral'} pages">
      <button type="button" class="ef-cta ap-action-btn" data-partners-action="detail-page" data-partner-id="${esc(partnerId)}" data-kind="${kind}" data-direction="previous" ${meta.page <= 1 ? 'disabled' : ''}>Previous</button>
      <span role="status" aria-live="polite" id="partner-${kind}-page">Page ${meta.page} of ${meta.totalPages} · ${meta.total} total</span>
      <button type="button" class="ef-cta ap-action-btn" data-partners-action="detail-page" data-partner-id="${esc(partnerId)}" data-kind="${kind}" data-direction="next" ${meta.page >= meta.totalPages ? 'disabled' : ''}>Next</button>
    </nav>`;
  }

  function assertPartnerDetailPage(data, partnerId) {
    const { partner, credits, referrals, pagination } = data;
    if (
      partner?.id !== partnerId ||
      !Array.isArray(credits?.transactions) ||
      !Array.isArray(referrals) ||
      !['transactions', 'referrals'].every(
        kind =>
          Number.isSafeInteger(pagination?.[kind]?.page) &&
          pagination[kind].page >= 1 &&
          Number.isSafeInteger(pagination[kind].total) &&
          pagination[kind].total >= 0 &&
          Number.isSafeInteger(pagination[kind].totalPages) &&
          pagination[kind].totalPages >= pagination[kind].page
      )
    ) {
      throw new Error('Partner detail page unavailable.');
    }
  }

  function renderDetailRows(transactions, referrals) {
    const typeLabels = {
      PACKAGE_BONUS: 'Package Bonus',
      SUBSCRIPTION_BONUS: 'Subscription Bonus',
      REFERRAL_SIGNUP_BONUS: 'Referral Signup',
      FIRST_REVIEW_BONUS: '★ First Review',
      PROFILE_APPROVED_BONUS: '✓ Profile Approved',
      ADJUSTMENT: 'Adjustment',
      REDEEM: 'Redemption',
      CASHOUT_HOLD: 'Cashout Hold',
      CASHOUT_RELEASE: 'Hold Released',
    };

    const txnRows = transactions
      .map(t => {
        const lbl = typeLabels[t.type] || t.type;
        const amtColor = t.amount >= 0 ? '#059669' : '#dc2626';
        const amtStr = t.amount >= 0 ? `+${t.amount}` : `${t.amount}`;
        return `<tr>
      <td style="color:#3d4955;font-size:0.8rem;">${esc(lbl)}</td>
      <td style="color:${amtColor};font-weight:700;font-size:0.85rem;">${amtStr}</td>
      <td style="color:#566176;font-size:0.75rem;">${fmtDate(t.createdAt)}</td>
      <td style="color:#566176;font-size:0.73rem;">${esc(t.notes || '')}</td>
    </tr>`;
      })
      .join('');

    const refRows = referrals
      .map(r => {
        const pkg = r.packageQualified ? '✓' : '—';
        const sub = r.subscriptionQualified ? '✓' : '—';
        return `<tr>
      <td style="color:#3d4955;font-size:0.8rem;">${esc(r.supplierName || '—')}</td>
      <td style="color:#566176;font-size:0.75rem;">${fmtDate(r.supplierCreatedAt)}</td>
      <td style="text-align:center;color:${r.packageQualified ? '#059669' : '#9ca3af'}">${pkg}</td>
      <td style="text-align:center;color:${r.subscriptionQualified ? '#059669' : '#9ca3af'}">${sub}</td>
    </tr>`;
      })
      .join('');

    return { txnRows, refRows };
  }

  function restoreDetailPageFocus(body, navigation) {
    if (navigation) {
      const selector = `[data-kind="${navigation.kind}"][data-partners-action="detail-page"]`;
      const controls = [...body.querySelectorAll(selector)];
      const target =
        controls.find(
          button => button.dataset.direction === navigation.direction && !button.disabled
        ) || controls.find(button => !button.disabled);
      target?.focus();
    }
  }

  function partnerDetailMarkup({ partner, credits, referrals, pagination }, partnerId) {
    const { txnRows, refRows } = renderDetailRows(credits.transactions, referrals);

    return `
      <!-- Account Info -->
      <div class="partner-detail-section">
        <div class="partner-detail-section-title">Account Info</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem 1rem;font-size:0.83rem;">
          <div style="color:#566176">Ref Code</div><div style="color:#4f46e5;font-family:monospace;font-weight:600;">${esc(partner.refCode)}</div>
          <div style="color:#566176">Status</div><div>${statusBadge(partner.status)}</div>
          <div style="color:#566176">Joined</div><div style="color:#17202f">${fmtDate(partner.createdAt)}</div>
          <div style="color:#566176">Company</div><div style="color:#17202f">${esc(partner.user?.company || '—')}</div>
        </div>
        <div style="margin-top:0.75rem;display:flex;gap:0.5rem;flex-wrap:wrap;">
          <button class="ef-cta ap-action-btn ap-action-btn--credit" data-partners-action="adjust-credits" data-partner-id="${esc(partnerId)}" style="font-size:0.78rem;">Adjust Credits</button>
        </div>
      </div>

      <!-- Credits summary -->
      <div class="partner-detail-section">
        <div class="partner-detail-section-title">Credits</div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:0.6rem;margin-bottom:1rem;">
          <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:0.75rem;text-align:center;">
            <div style="font-size:1.25rem;font-weight:700;color:#047857">${(credits.balance || 0).toLocaleString()}</div>
            <div style="font-size:0.7rem;color:#566176;margin-top:0.2rem">Balance</div>
          </div>
          <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:0.75rem;text-align:center;">
            <div style="font-size:1.25rem;font-weight:700;color:#b45309">${(credits.packageBonusTotal || 0).toLocaleString()}</div>
            <div style="font-size:0.7rem;color:#566176;margin-top:0.2rem">Pkg Bonuses</div>
          </div>
          <div style="background:#f5f3ff;border:1px solid #ddd6fe;border-radius:10px;padding:0.75rem;text-align:center;">
            <div style="font-size:1.25rem;font-weight:700;color:#7c3aed">${(credits.subscriptionBonusTotal || 0).toLocaleString()}</div>
            <div style="font-size:0.7rem;color:#566176;margin-top:0.2rem">Sub Bonuses</div>
          </div>
        </div>

        ${
          txnRows
            ? `
        <div style="overflow-x:auto">
          <table style="width:100%;border-collapse:collapse;font-size:0.8rem;">
            <thead>
              <tr>
                <th style="text-align:left;padding:0.4rem;color:#566176;font-size:0.7rem;text-transform:uppercase;border-bottom:1px solid #e8e5de">Type</th>
                <th style="text-align:left;padding:0.4rem;color:#566176;font-size:0.7rem;text-transform:uppercase;border-bottom:1px solid #e8e5de">Amount</th>
                <th style="text-align:left;padding:0.4rem;color:#566176;font-size:0.7rem;text-transform:uppercase;border-bottom:1px solid #e8e5de">Date</th>
                <th style="text-align:left;padding:0.4rem;color:#566176;font-size:0.7rem;text-transform:uppercase;border-bottom:1px solid #e8e5de">Notes</th>
              </tr>
            </thead>
            <tbody>${txnRows}</tbody>
          </table>
        </div>`
            : '<p style="color:#566176;font-size:0.8rem;padding:0.5rem 0">No transactions yet.</p>'
        }
        ${detailPagingMarkup('transactions', pagination.transactions, partnerId)}
      </div>

      <!-- Referrals -->
      <div class="partner-detail-section">
        <div class="partner-detail-section-title">Referrals (${pagination.referrals.total})</div>
        ${
          refRows
            ? `
        <div style="overflow-x:auto">
          <table style="width:100%;border-collapse:collapse;font-size:0.8rem;">
            <thead>
              <tr>
                <th style="text-align:left;padding:0.4rem;color:#566176;font-size:0.7rem;text-transform:uppercase;border-bottom:1px solid #e8e5de">Supplier</th>
                <th style="text-align:left;padding:0.4rem;color:#566176;font-size:0.7rem;text-transform:uppercase;border-bottom:1px solid #e8e5de">Signed Up</th>
                <th style="text-align:center;padding:0.4rem;color:#566176;font-size:0.7rem;text-transform:uppercase;border-bottom:1px solid #e8e5de">Pkg</th>
                <th style="text-align:center;padding:0.4rem;color:#566176;font-size:0.7rem;text-transform:uppercase;border-bottom:1px solid #e8e5de">Sub</th>
              </tr>
            </thead>
            <tbody>${refRows}</tbody>
          </table>
        </div>`
            : '<p style="color:#566176;font-size:0.8rem;padding:0.5rem 0">No referrals yet.</p>'
        }
        ${detailPagingMarkup('referrals', pagination.referrals, partnerId)}
      </div>`;
  }

  async function openDetailPanel(partnerId, navigation = null) {
    if (!partnerId || partnerId === 'null' || partnerId === 'undefined') {
      return;
    }
    const panel = document.getElementById('partner-detail-panel');
    const body = document.getElementById('detail-body-content');
    const scrim = document.getElementById('detail-panel-scrim');
    if (!panel || !body) {
      return;
    }

    const generation = ++detailLoadGeneration;
    const scroller = panel;
    const samePartner = currentDetailId === partnerId;
    const scrollTop = samePartner ? scroller?.scrollTop || 0 : 0;
    if (!samePartner) {
      detailPages = { transactions: 1, referrals: 1 };
    }
    currentDetailId = partnerId;
    detailPanelLoaded = false;
    panel.removeAttribute('hidden');
    panel.classList.add('open');
    if (scrim) {
      scrim.classList.add('show');
    }
    body.innerHTML = '<p style="color:#566176;padding:1rem 0;">Loading…</p>';

    const nameEl = document.getElementById('detail-partner-name');
    const emailEl = document.getElementById('detail-partner-email');

    try {
      const params = new URLSearchParams({
        transactionPage: String(detailPages.transactions),
        referralPage: String(detailPages.referrals),
      });
      const data = await AdminShared.api(
        `/api/admin/partners/${encodeURIComponent(partnerId)}?${params}`
      );
      if (generation !== detailLoadGeneration || currentDetailId !== partnerId) {
        return;
      }
      const { partner, pagination } = data;
      assertPartnerDetailPage(data, partnerId);
      detailPages = {
        transactions: pagination.transactions.page,
        referrals: pagination.referrals.page,
      };

      if (nameEl) {
        nameEl.textContent = partner.user?.name || 'Partner';
      }
      if (emailEl) {
        emailEl.textContent = partner.user?.email || '';
      }

      body.innerHTML = partnerDetailMarkup(data, partnerId);
      detailPanelLoaded = true;
      if (scroller) {
        scroller.scrollTop = scrollTop;
      }
      restoreDetailPageFocus(body, navigation);
    } catch {
      if (generation !== detailLoadGeneration || currentDetailId !== partnerId) {
        return;
      }
      body.innerHTML = `
        <div style="text-align:center;padding:2rem 1rem;">
          <div style="font-size:2rem;margin-bottom:0.75rem;">⚠︎</div>
          <p style="color:#dc2626;font-size:0.875rem;margin:0 0 1rem;">Failed to load partner details.</p>
          <button
            data-partners-action="retry-detail"
            data-partner-id="${esc(partnerId)}"
            style="background:#f0eee9;border:1px solid #d6d2c8;border-radius:8px;padding:0.4rem 1rem;font-size:0.82rem;cursor:pointer;color:#3d4955;">
            Try again
          </button>
        </div>`;
    }
  }

  function closeDetailPanel() {
    const panel = document.getElementById('partner-detail-panel');
    const scrim = document.getElementById('detail-panel-scrim');
    const generation = ++detailLoadGeneration;
    if (panel) {
      panel.classList.remove('open');
      setTimeout(() => {
        if (generation === detailLoadGeneration) {
          panel.setAttribute('hidden', '');
        }
      }, 320);
    }
    if (scrim) {
      scrim.classList.remove('show');
    }
    const opener = [...document.querySelectorAll('[data-action="view"]')].find(
      button => button.dataset.id === currentDetailId
    );
    currentDetailId = null;
    detailPanelLoaded = false;
    opener?.focus();
  }

  // ── Status toggle ─────────────────────────────────────────────────────────────

  const pendingPartnerStatuses = new Set();

  async function togglePartnerStatus(decision, newStatus) {
    if (!decision || pendingPartnerStatuses.has(decision.id)) {
      return;
    }
    const partnerId = decision.id;
    pendingPartnerStatuses.add(partnerId);
    try {
      const csrfToken = await getCsrf();
      const res = await fetch(`/api/v1/admin/partners/${encodeURIComponent(partnerId)}/status`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({
          status: newStatus,
          expectedStatus: decision.status,
          expectedUpdatedAt: decision.updatedAt,
        }),
      });
      const data = await res.json();
      if (
        !res.ok ||
        data.ok !== true ||
        data.partnerId !== partnerId ||
        data.status !== newStatus ||
        typeof data.changed !== 'boolean'
      ) {
        throw new Error(data.error || 'Partner status could not be confirmed.');
      }
      showToast(
        data.changed
          ? `Partner ${newStatus === 'active' ? 'enabled' : 'disabled'} successfully`
          : 'Partner status is unchanged',
        'success'
      );
      await loadPartners();
      if (detailPanelLoaded && currentDetailId === partnerId) {
        await openDetailPanel(partnerId);
      }
    } catch (err) {
      showToast(err.message || 'Action failed', 'error');
      await loadPartners();
    } finally {
      pendingPartnerStatuses.delete(partnerId);
    }
  }

  // ── Credit modal ──────────────────────────────────────────────────────────────

  let creditTargetId = null;
  let creditOrigin = null;
  let creditBusy = false;
  const pendingCredits = new Map();
  // Matches the limit the server enforces on one adjustment
  const MAX_ADJUSTMENT_POINTS = 10000;

  const pendingCreditKey = partnerId => `nowtrades:pending-credit:${partnerId}`;

  function pendingCredit(partnerId) {
    if (pendingCredits.has(partnerId)) {
      return pendingCredits.get(partnerId);
    }
    try {
      const pending = JSON.parse(sessionStorage.getItem(pendingCreditKey(partnerId)) || 'null');
      if (pending?.requestId && pending?.fingerprint && Number.isSafeInteger(pending.amount)) {
        pendingCredits.set(partnerId, pending);
        return pending;
      }
    } catch {
      // Same-tab retries still use memory if browser storage is disabled.
    }
    return null;
  }

  function storePendingCredit(partnerId, pending) {
    pendingCredits.set(partnerId, pending);
    try {
      sessionStorage.setItem(pendingCreditKey(partnerId), JSON.stringify(pending));
    } catch {
      // Do not persist raw audit notes. The current tab retains the request identity.
    }
  }

  function clearPendingCredit(partnerId) {
    pendingCredits.delete(partnerId);
    try {
      sessionStorage.removeItem(pendingCreditKey(partnerId));
    } catch {
      // The in-memory receipt is cleared.
    }
  }

  async function creditFingerprint(amount, notes) {
    const bytes = new TextEncoder().encode(JSON.stringify([amount, notes]));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function openCreditModal(partnerId, trigger, fromDetail = false) {
    if (creditBusy) {
      showToast('Wait for the current adjustment receipt.', 'warning');
      return;
    }
    creditTargetId = partnerId;
    const drawerId = fromDetail && currentDetailId === partnerId ? partnerId : null;
    creditOrigin = { partnerId, drawerId, trigger };
    const panel = document.getElementById('partner-detail-panel');
    if (drawerId && panel) {
      // Keep the exact drawer and its scroll position behind the higher-layer
      // dialog. It is not interactive again until the credit form is closed.
      panel.inert = true;
    }
    const overlay = document.getElementById('credit-modal-overlay');
    const partnerInfo = document.getElementById('credit-modal-partner');
    const form = document.getElementById('credit-adjust-form');
    const statusEl = document.getElementById('credit-modal-status');

    const partner = allPartners.find(p => p.id === partnerId);
    if (partnerInfo) {
      partnerInfo.textContent = partner?.user?.name
        ? `For: ${partner.user.name} (${partner.refCode})`
        : `Partner ID: ${partnerId}`;
    }

    form?.reset();
    if (statusEl) {
      statusEl.textContent = '';
      statusEl.className = 'partner-status';
    }
    const pending = pendingCredit(partnerId);
    if (pending && form) {
      form.querySelector('#credit-amount').value = String(pending.amount);
      if (statusEl) {
        statusEl.textContent =
          'An earlier adjustment has no confirmed receipt. Re-enter the same audit note to retry it; do not submit a replacement.';
        statusEl.className = 'partner-status error';
      }
    }
    if (overlay) {
      overlay.style.display = 'flex';
    }
    form?.querySelector('#credit-amount')?.focus();
  }

  function focusCreditOrigin(origin) {
    if (!origin) {
      return;
    }
    if (origin.drawerId) {
      if (currentDetailId !== origin.drawerId) {
        return;
      }
      const panel = document.getElementById('partner-detail-panel');
      const adjust = panel?.querySelector('[data-partners-action="adjust-credits"]');
      const target =
        adjust?.dataset.partnerId === origin.partnerId
          ? adjust
          : panel?.querySelector('[data-partners-action="retry-detail"], #close-detail-btn');
      target?.focus();
      return;
    }
    if (currentDetailId) {
      return;
    }
    const listControl = origin.trigger?.isConnected
      ? origin.trigger
      : Array.from(document.querySelectorAll('#partners-tbody [data-action="credit"]')).find(
          button => button.dataset.id === origin.partnerId
        );
    (listControl || document.getElementById('partnerSearch'))?.focus();
  }

  function closeCreditModal({ restoreFocus = true } = {}) {
    if (!creditTargetId) {
      return;
    }
    const origin = creditOrigin;
    const overlay = document.getElementById('credit-modal-overlay');
    if (overlay) {
      overlay.style.display = 'none';
    }
    if (origin?.drawerId) {
      const panel = document.getElementById('partner-detail-panel');
      if (panel) {
        panel.inert = false;
      }
    }
    creditTargetId = null;
    creditOrigin = null;
    document.getElementById('credit-adjust-form')?.reset();
    if (restoreFocus) {
      focusCreditOrigin(origin);
    }
  }

  async function refreshAfterCreditReceipt(partnerId, origin) {
    const modalWasOpen = creditTargetId === partnerId;
    if (modalWasOpen) {
      closeCreditModal({ restoreFocus: false });
    }
    await loadPartners();
    if (detailPanelLoaded && currentDetailId === partnerId) {
      await openDetailPanel(partnerId);
    }
    // The list and detail refresh can replace the original trigger. Restore
    // the same account's control, unless the operator has moved elsewhere.
    const focused = document.activeElement;
    const overlay = document.getElementById('credit-modal-overlay');
    if (modalWasOpen && (!focused || focused === document.body || overlay?.contains(focused))) {
      focusCreditOrigin(origin);
    }
  }

  function readCreditDraft(form, showError) {
    const raw = form.querySelector('#credit-amount').value.trim();
    const amount = /^[+-]?\d+$/.test(raw) ? Number(raw) : NaN;
    const notes = form.querySelector('#credit-notes').value.trim();
    if (!Number.isSafeInteger(amount) || amount === 0) {
      showError('Enter a non-zero whole number (e.g. 50 or -20), without decimals or exponents.');
      return null;
    }
    if (notes.length < 3 || notes.length > 500) {
      showError('An audit note of 3 to 500 characters is required.');
      return null;
    }
    if (Math.abs(amount) > MAX_ADJUSTMENT_POINTS) {
      showError(
        `One adjustment can be at most ${MAX_ADJUSTMENT_POINTS.toLocaleString('en-GB')} points either way.`
      );
      return null;
    }
    return { amount, notes };
  }

  async function confirmCreditRequest(partnerId, amount, notes, showError) {
    const fingerprint = await creditFingerprint(amount, notes);
    let pending = pendingCredit(partnerId);
    if (pending && (pending.amount !== amount || pending.fingerprint !== fingerprint)) {
      showError(
        'An earlier adjustment needs its original amount and audit note. Resolve that request before creating a new one.'
      );
      return null;
    }
    const partner = allPartners.find(item => item.id === partnerId);
    const who = partner?.user?.name || partner?.refCode || 'this partner';
    const confirmed = await AdminShared.showConfirmModal({
      title: amount > 0 ? 'Add points?' : 'Deduct points?',
      message: `${amount > 0 ? 'Add' : 'Deduct'} ${Math.abs(amount).toLocaleString('en-GB')} points ${amount > 0 ? 'to' : 'from'} ${who}. This is recorded in the audit log.`,
      confirmText: amount > 0 ? 'Add points' : 'Deduct points',
      cancelText: 'Cancel',
    });
    if (!confirmed || creditTargetId !== partnerId) {
      return null;
    }
    if (!pending) {
      pending = { requestId: crypto.randomUUID(), amount, fingerprint };
      storePendingCredit(partnerId, pending);
    }
    return pending;
  }

  function isConfirmedAdjustment(data, partnerId, pending, amount) {
    return (
      data.ok === true &&
      data.requestId === pending.requestId &&
      data.partnerId === partnerId &&
      data.transaction?.partnerId === partnerId &&
      data.transaction?.type === 'ADJUSTMENT' &&
      Boolean(data.transaction?.id) &&
      data.transaction.amount === amount &&
      Number.isSafeInteger(data.balanceBefore) &&
      Number.isSafeInteger(data.balanceAfter) &&
      data.balanceAfter - data.balanceBefore === amount &&
      typeof data.replayed === 'boolean'
    );
  }

  async function requestCreditAdjustment(partnerId, pending, amount, notes) {
    const csrfToken = await getCsrf();
    const res = await fetch(`/api/v1/admin/partners/${encodeURIComponent(partnerId)}/credits`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ amount, notes, requestId: pending.requestId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if ([400, 404].includes(res.status) && data.notApplied === true) {
        clearPendingCredit(partnerId);
        throw new Error(data.error || 'Adjustment refused.');
      }
      throw new Error('Adjustment receipt is unconfirmed. Retry the same amount and audit note.');
    }
    if (!isConfirmedAdjustment(data, partnerId, pending, amount)) {
      throw new Error('Adjustment receipt is unconfirmed. Retry the same amount and audit note.');
    }
    return data;
  }

  async function submitCreditAdjustment(e) {
    e.preventDefault();
    if (creditBusy || !creditTargetId) {
      return;
    }
    const partnerId = creditTargetId;
    const origin = creditOrigin;
    const statusEl = document.getElementById('credit-modal-status');
    const submitBtn = document.getElementById('credit-modal-submit');
    const showError = message => {
      if (statusEl && creditTargetId === partnerId) {
        statusEl.textContent = message;
        statusEl.className = 'partner-status error';
      }
    };
    const draft = readCreditDraft(e.target, showError);
    if (!draft) {
      return;
    }
    const { amount, notes } = draft;

    creditBusy = true;
    submitBtn.disabled = true;
    try {
      const pending = await confirmCreditRequest(partnerId, amount, notes, showError);
      if (!pending) {
        return;
      }
      submitBtn.textContent = 'Applying…';
      const data = await requestCreditAdjustment(partnerId, pending, amount, notes);
      clearPendingCredit(partnerId);
      const movement = `${amount > 0 ? '+' : ''}${amount}`;
      const recordedBalance = `${data.balanceBefore.toLocaleString('en-GB')} → ${data.balanceAfter.toLocaleString('en-GB')}`;
      showToast(
        data.replayed
          ? `Credit adjustment (${movement}) already recorded. Balance then: ${recordedBalance} points.`
          : `Credit adjustment (${movement}) applied. Recorded balance: ${recordedBalance} points.`,
        'success'
      );
      await refreshAfterCreditReceipt(partnerId, origin);
    } catch (err) {
      showError(
        pendingCredit(partnerId)
          ? 'Adjustment receipt is unconfirmed. Retry the same amount and audit note.'
          : err.message || 'Failed to apply adjustment.'
      );
    } finally {
      creditBusy = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Apply Adjustment';
    }
  }

  // ── CSRF helper ───────────────────────────────────────────────────────────────

  async function getCsrf() {
    try {
      const response = await fetch('/api/v1/csrf-token', { credentials: 'include' });
      const data = await response.json();
      return data.csrfToken || '';
    } catch {
      return '';
    }
  }

  // ── Event delegation ──────────────────────────────────────────────────────────

  function setupEventListeners() {
    // Table actions (delegated)
    const tbody = document.getElementById('partners-tbody');
    if (tbody) {
      tbody.addEventListener('click', async e => {
        const btn = e.target.closest('[data-action]');
        if (!btn) {
          return;
        }
        const action = btn.dataset.action;
        const id = btn.dataset.id;
        if (!id) {
          return;
        }

        if (action === 'view') {
          openDetailPanel(id);
        } else if (action === 'disable' || action === 'enable') {
          // Capture the displayed decision before confirmation. A background
          // list refresh must not replace the revision the staff member saw.
          const partner = allPartners.find(
            item => item.id === id && item.identityAvailable !== false
          );
          if (!partner) {
            return;
          }
          const decision = { id, status: partner.status, updatedAt: partner.updatedAt ?? null };
          if (action === 'enable') {
            await togglePartnerStatus(decision, 'active');
            return;
          }
          const confirmed = window.AdminShared?.showConfirmModal
            ? await window.AdminShared.showConfirmModal({
                title: 'Disable partner?',
                message:
                  'This partner will no longer earn credits. You can re-enable them at any time.',
                confirmText: 'Disable',
                cancelText: 'Cancel',
              })
            : false; // AdminShared always present on admin pages; default false (safe) if unavailable
          if (confirmed) {
            await togglePartnerStatus(decision, 'disabled');
          }
        } else if (action === 'credit') {
          openCreditModal(id, btn);
        }
      });
    }

    // Filters
    const searchInput = document.getElementById('partnerSearch');
    if (searchInput) {
      searchInput.addEventListener('input', renderTable);
    }

    const statusFilter = document.getElementById('statusFilter');
    if (statusFilter) {
      statusFilter.addEventListener('change', renderTable);
    }

    // Refresh button
    const refreshBtn = document.getElementById('refreshBtn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', loadPartners);
    }

    // Payout requests filter and refresh
    const payoutStatusFilter = document.getElementById('payoutStatusFilter');
    if (payoutStatusFilter) {
      payoutStatusFilter.addEventListener('change', loadPayoutRequests);
    }
    const refreshPayoutsBtn = document.getElementById('refreshPayoutsBtn');
    if (refreshPayoutsBtn) {
      refreshPayoutsBtn.addEventListener('click', loadPayoutRequests);
    }

    // Inline onclick="" attributes are blocked by the site's Content-Security-Policy
    // (script-src-attr 'none'), so the buttons built into the table and the detail panel carry
    // data-partners-action and are handled here.
    document.addEventListener('click', event => {
      const button = event.target.closest('[data-partners-action]');
      if (!button) {
        return;
      }
      const partnerId = button.dataset.partnerId;
      switch (button.dataset.partnersAction) {
        case 'reload':
          loadPartners();
          break;
        case 'retry-detail':
          openDetailPanel(partnerId);
          break;
        case 'adjust-credits':
          openCreditModal(partnerId, button, true);
          break;
        case 'detail-page': {
          const { kind, direction } = button.dataset;
          if (
            partnerId === currentDetailId &&
            detailPanelLoaded &&
            Object.hasOwn(detailPages, kind)
          ) {
            detailPages[kind] += direction === 'previous' ? -1 : 1;
            openDetailPanel(partnerId, { kind, direction });
          }
          break;
        }
        default:
          break;
      }
    });

    // Detail panel close
    const closeBtn = document.getElementById('close-detail-btn');
    if (closeBtn) {
      closeBtn.addEventListener('click', closeDetailPanel);
    }

    // Detail panel scrim click
    const scrim = document.getElementById('detail-panel-scrim');
    if (scrim) {
      scrim.addEventListener('click', closeDetailPanel);
    }

    // Credit modal
    const cancelBtn = document.getElementById('credit-modal-cancel');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => closeCreditModal());
    }

    const creditForm = document.getElementById('credit-adjust-form');
    if (creditForm) {
      creditForm.addEventListener('submit', submitCreditAdjustment);
    }

    // Close modal on overlay click
    const overlay = document.getElementById('credit-modal-overlay');
    if (overlay) {
      overlay.addEventListener('click', e => {
        if (e.target === overlay) {
          closeCreditModal();
        }
      });
    }

    // A shared confirmation is layered above the form and owns the keyboard.
    // Otherwise Escape closes only the topmost view, preserving drawer context.
    document.addEventListener('keydown', e => {
      if (e.defaultPrevented || document.querySelector('.admin-modal-overlay:not([inert])')) {
        return;
      }
      if (e.key === 'Escape') {
        if (creditTargetId) {
          e.preventDefault();
          closeCreditModal();
        } else if (currentDetailId) {
          e.preventDefault();
          closeDetailPanel();
        }
      } else if (e.key === 'Tab' && creditTargetId) {
        const controls = overlay?.querySelectorAll(
          'input:not([disabled]), textarea:not([disabled]), button:not([disabled])'
        );
        if (!controls?.length) {
          return;
        }
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (
          !overlay.contains(document.activeElement) ||
          (e.shiftKey && document.activeElement === first) ||
          (!e.shiftKey && document.activeElement === last)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    });
  }

  // ── Payout requests ───────────────────────────────────────────────────────────

  async function loadPayoutRequests() {
    const container = document.getElementById('payout-requests-container');
    const statusFilter = document.getElementById('payoutStatusFilter');
    const status = statusFilter ? statusFilter.value : '';

    if (container) {
      container.innerHTML =
        '<div style="text-align:center;padding:2rem;color:#566176;">Loading payout requests…</div>';
    }

    try {
      const qs = status ? `?status=${encodeURIComponent(status)}` : '';
      const data = await AdminShared.api(`/api/admin/partners/payout-requests${qs}`);
      const items = data.items || [];

      if (!container) {
        return;
      }

      if (items.length === 0) {
        container.innerHTML = `
          <div style="text-align:center;padding:2.5rem;color:#566176;">
            <div>No payout requests${status ? ' with this status' : ''} yet.</div>
          </div>`;
        return;
      }

      const statusOptions = ['open', 'in_progress', 'resolved', 'closed'];
      const statusLabels = {
        open: '<span class="p-badge p-badge--pending">Open</span>',
        in_progress: '<span class="p-badge p-badge--success">In Progress</span>',
        resolved: '<span class="p-badge p-badge--inactive">Resolved</span>',
        closed: '<span class="p-badge p-badge--inactive">Closed</span>',
      };

      const rows = items.map(r => {
        const userName = r.partnerUser
          ? esc(r.partnerUser.name || r.partnerUser.email || 'Unknown')
          : r.deletedUser
            ? '<span class="p-badge p-badge--deleted" style="font-size:0.72rem;">Deleted User</span>'
            : 'Unknown';
        const userEmail = r.partnerUser ? esc(r.partnerUser.email || '') : '';
        const statusBadge = // skipcq: JS-0123 - per-row local, unrelated to the outer status labels map
          statusLabels[r.status] ||
          `<span class="p-badge p-badge--inactive">${esc(r.status)}</span>`;
        const statusSelectOptions = statusOptions
          .map(
            s =>
              `<option value="${s}"${s === r.status ? ' selected' : ''}>${s.replace('_', ' ')}</option>`
          )
          .join('');

        return `<tr>
          <td>
            <div style="font-weight:600;color:#17202f;">${userName}</div>
            <div style="font-size:0.75rem;color:#566176;">${userEmail}</div>
            <div style="font-size:0.73rem;color:#566176;margin-top:0.1rem;">${esc(r.partnerId || '')}</div>
          </td>
          <td>
            <div style="font-weight:700;color:#047857;font-size:1.05rem;">${esc(r.payoutValueGbp || '—')}</div>
            <div style="font-size:0.78rem;color:#566176;">${esc(String(r.payoutPoints || 0))} points</div>
          </td>
          <td style="font-size:0.82rem;">${esc(r.payoutGiftCardType || 'Not specified')}</td>
          <td style="font-size:0.78rem;color:#566176;">${fmtDate(r.createdAt)}</td>
          <td>${statusBadge}</td>
          <td>
            <select
              class="payout-status-select ap-status-select"
              data-ticket-id="${esc(r.id)}"
              aria-label="Update payout request status"
            >${statusSelectOptions}</select>
          </td>
        </tr>`;
      });

      container.innerHTML = `
        <div style="overflow-x:auto;">
          <table class="ap-data-table" aria-label="Payout requests">
            <thead>
              <tr>
                <th>Partner</th>
                <th>Amount</th>
                <th>Gift Card</th>
                <th>Submitted</th>
                <th>Status</th>
                <th>Update Status</th>
              </tr>
            </thead>
            <tbody>${rows.join('')}</tbody>
          </table>
        </div>`;

      // Attach status-change listeners
      container.querySelectorAll('.payout-status-select').forEach(sel => {
        sel.addEventListener('change', () => changePayoutStatus(sel));
      });
    } catch (err) {
      AdminShared.debugError('Failed to load payout requests', err);
      if (container) {
        container.innerHTML =
          '<div style="text-align:center;padding:2rem;color:#b91c1c;">Error loading payout requests.</div>';
      }
    }
  }

  // Moving a payout request to one of these ends the request, so it is confirmed first
  const FINAL_PAYOUT_STATUSES = ['resolved', 'closed'];

  async function changePayoutStatus(sel) {
    const ticketId = sel.getAttribute('data-ticket-id');
    const newStatus = sel.value;
    const label = newStatus.replace('_', ' ');
    try {
      if (FINAL_PAYOUT_STATUSES.includes(newStatus)) {
        const confirmed = await AdminShared.showConfirmModal({
          title: `Mark this payout request as ${label}?`,
          message:
            'Only do this once the gift card has been dealt with. The change is recorded in the audit log.',
          confirmText: `Mark ${label}`,
          cancelText: 'Cancel',
        });
        if (!confirmed) {
          await loadPayoutRequests();
          return;
        }
      }
      window.__CSRF_TOKEN__ = window.__CSRF_TOKEN__ || (await getCsrf());
      await AdminShared.api(
        `/api/admin/partners/payout-requests/${encodeURIComponent(ticketId)}/status`,
        'PATCH',
        { status: newStatus }
      );
      showToast(`Payout request status updated to "${label}"`, 'success');
    } catch (err) {
      AdminShared.debugError('Failed to update payout status', err);
      showToast(err.message || 'Failed to update status', 'error');
    }
    // Reload either way, so the table always shows what is really saved
    await loadPayoutRequests();
  }

  // ── Init ──────────────────────────────────────────────────────────────────────

  function init() {
    setupEventListeners();
    loadPartners();
    loadPayoutRequests();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // ── Tabs: Partners, Cashouts and Campaign report share this page ───────────────

  function mountTabs() {
    const tab = (name, onShow) => ({
      name,
      button: document.getElementById(`tab-${name}`),
      panel: document.getElementById(`panel-${name}`),
      onShow,
    });
    const tabs = window.AdminTabs.mount({
      tabs: [
        tab('partners'),
        tab('cashouts', () => window.AdminCashouts?.start()),
        tab('report', () => window.AdminCampaignReport?.start()),
        tab('review', () => window.AdminPartnerWorkbench?.start()),
      ],
      activeClass: 'admin-tab--active',
      initial: 'partners',
    });
    document.querySelectorAll('[data-open-tab]').forEach(link => {
      link.addEventListener('click', () => tabs.show(link.dataset.openTab));
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountTabs);
  } else {
    mountTabs();
  }
})();
