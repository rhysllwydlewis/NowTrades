/**
 * EventFlow Admin — Users Centre
 * Drives /admin-users (Users Centre page).
 * Uses the /api/admin/users/summary and /api/admin/users/list endpoints
 * from services/adminUserSummary.service.js so counts match /admin dashboard.
 */
'use strict';
(function () {
  const byId = id => document.getElementById(id);
  const selectedUserIds = new Set();
  let deletionPending = false;

  let subscriptionContext = null;
  const pendingSubscriptionUsers = new Set();
  let currentUsers = [];
  let currentPage = 1;
  let currentLimit = 50;
  let currentTotal = 0;
  let currentPages = 1;
  let debounceTimer = null;

  function esc(value) {
    const holder = document.createElement('div');
    holder.textContent = String(value ?? '');
    return holder.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // Blocks javascript:/data:/vbscript: hrefs — esc() only HTML-entity-encodes,
  // it doesn't stop a dangerous URL scheme from still executing on click.
  function safeHref(url) {
    const value = String(url || '').trim();
    if (!value || /^(javascript|data|vbscript):/i.test(value)) {
      return '#';
    }
    return esc(value);
  }

  function fmtDate(value) {
    if (!value) {
      return '—';
    }
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      return '—';
    }
    return new Date(parsed).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  function fmtRelative(value) {
    if (!value) {
      return '—';
    }
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      return '—';
    }
    const days = Math.floor((Date.now() - parsed) / 86400000);
    if (days <= 0) {
      return 'Today';
    }
    if (days === 1) {
      return 'Yesterday';
    }
    if (days < 7) {
      return `${days}d ago`;
    }
    if (days < 30) {
      return `${Math.floor(days / 7)}w ago`;
    }
    return fmtDate(value);
  }

  function humanize(value) {
    return String(value || 'unknown')
      .replace(/_/g, ' ')
      .replace(/(^|\s)([a-z])/g, (_m, prefix, c) => prefix + c.toUpperCase());
  }

  function badge(label, type) {
    return `<span class="badge badge-${type || 'secondary'}">${esc(label)}</span>`;
  }

  function roleBadge(role) {
    const map = {
      customer: badge('Customer', 'customer'),
      supplier: badge('Supplier', 'supplier-account'),
      admin: badge('Admin', 'admin'),
      owner: badge('Owner', 'admin'),
    };
    return map[role] || badge(humanize(role), 'secondary');
  }

  function signupBadge(method) {
    const map = {
      google: badge('Google', 'google'),
      facebook: badge('Facebook', 'facebook'),
      email_password: badge('Email/password', 'email'),
      admin_created: badge('Admin-created', 'admin-created'),
      owner: badge('Owner', 'admin'),
      unknown: badge('Unknown', 'warning'),
    };
    return map[method] || badge(humanize(method), 'warning');
  }

  function verificationBadge(method) {
    const map = {
      google: badge('Google verified', 'google'),
      google_verified_email: badge('Google verified', 'google'),
      facebook: badge('Facebook verified', 'facebook'),
      facebook_verified_email: badge('Facebook verified', 'facebook'),
      email_link: badge('Email link', 'yes'),
      eventflow_email: badge('NowTrades email', 'yes'),
      admin: badge('Admin verified', 'admin-created'),
      admin_created: badge('Admin-created', 'admin-created'),
      owner_account: badge('Owner account', 'admin'),
      legacy: badge('Legacy verified', 'secondary'),
      pending: badge('Pending', 'no'),
      unknown: badge('Unknown', 'warning'),
    };
    return map[method] || badge(humanize(method), 'warning');
  }

  function emailStatusBadge(status) {
    const map = {
      not_required: badge('Not required', 'secondary'),
      sent: badge('Sent', 'info'),
      delivered: badge('Delivered', 'yes'),
      failed: badge('Failed', 'danger'),
      bounced: badge('Bounced', 'danger'),
      outbox: badge('Outbox fallback', 'warning'),
      pending: badge('Pending', 'warning'),
    };
    return map[status] || badge(humanize(status), 'secondary');
  }

  function tierLabel(tier) {
    return (
      { free: 'Starter', pro: 'Pro', pro_plus: 'Pro Plus', enterprise: 'Enterprise' }[tier] ||
      'Unknown plan'
    );
  }

  function subscriptionBadge(view, role) {
    if (role === 'admin' || role === 'owner') {
      return '—';
    }
    if (!view?.account) {
      return badge('Plan unavailable', 'warning');
    }
    const tier = view.account.tier;
    const type = { pro_plus: 'pro-plus', pro: 'pro', free: 'starter' }[tier] || 'secondary';
    return badge(tierLabel(tier), type);
  }

  function accountPlanNote(view) {
    const account = view?.account;
    if (!account) {
      return 'Current plan is unconfirmed.';
    }
    if (account.state === 'unsupported') {
      return 'Unsupported recorded plan; Starter features apply.';
    }
    const source = {
      billing: 'Billing',
      trial: 'Trial',
      local: 'Local plan',
      legacy: 'Legacy access',
    }[account.source];
    if (!source) {
      return '';
    }
    const date = account.expiresAt ? fmtDate(account.expiresAt) : '';
    if (account.state === 'expired' || account.state === 'inactive') {
      return `${tierLabel(account.recordedTier)} ${account.state}${date ? ` · ${date}` : ''}`;
    }
    return `${source}${date ? ` · until ${date}` : ''}`;
  }

  function recordedGrantNote(grant) {
    if (!grant) {
      return '';
    }
    const date = grant.expiresAt ? fmtDate(grant.expiresAt) : '';
    return `${tierLabel(grant.tier)} · ${grant.state}${date ? ` · ${date}` : ''}`;
  }

  function subscriptionStatus(view, role) {
    const note = accountPlanNote(view);
    const manual = recordedGrantNote(view?.manual);
    const trade = recordedGrantNote(view?.tradeGrant);
    return `<p>Effective account plan: ${subscriptionBadge(view, role)} ${esc(note)}</p>
      ${manual ? `<p class="small">Stored manual grant: ${esc(manual)}. Separate from any billing plan.</p>` : ''}
      ${view?.tradeGrantStatus === 'unavailable' ? '<p class="small">Trade profile grant unavailable.</p>' : trade ? `<p class="small">Trade profile grant: ${esc(trade)}${view.tradeGrant.currentForTrade === true ? ' · current for trade profile' : ''}</p>` : ''}`;
  }

  function issueBadges(issues) {
    const labels = {
      email_unverified: ['Email unverified', 'warning'],
      unknown_verification_source: ['Unknown source', 'warning'],
      supplier_profile_missing: ['No supplier profile', 'warning'],
      suspended: ['Suspended', 'danger'],
    };
    return (issues || [])
      .map(issue => {
        const [label, type] = labels[issue] || [humanize(issue), 'secondary'];
        return `<span class="uc-issue-badge uc-issue-badge--${type}">${esc(label)}</span>`;
      })
      .join(' ');
  }

  function canResendVerification(user) {
    return user?.canResendVerification === true;
  }

  function renderSummaryCards(data) {
    const grid = byId('ucSummaryGrid');
    if (!grid) {
      return;
    }
    const summary = data.summary || {};
    const health = data.health || {};
    const supplierHealth = data.supplierHealth || {};
    const card = (value, label, href, accent) => `
      <a href="${href}" class="uc-summary-card uc-summary-card--${accent || 'blue'}">
        <span class="uc-summary-card__value">${Number(value || 0).toLocaleString()}</span>
        <span class="uc-summary-card__label">${esc(label)}</span>
      </a>`;

    grid.innerHTML = [
      card(summary.totalUsers ?? data.total, 'Total users', '/admin-users', 'blue'),
      card(
        summary.unverifiedUsers ?? data.unverified,
        'Unverified users',
        '/admin-users?verificationMethod=pending',
        'amber'
      ),
      card(health.googleVerified, 'Google verified', '/admin-users?signupMethod=google', 'green'),
      card(
        health.facebookVerified,
        'Facebook verified',
        '/admin-users?signupMethod=facebook',
        'blue'
      ),
      card(
        health.emailPasswordPending,
        'Email/password pending',
        '/admin-users?signupMethod=email_password&verificationMethod=pending',
        'amber'
      ),
      card(
        supplierHealth.totalSupplierUsers ?? data.byRole?.supplier,
        'Supplier users',
        '/admin-users?role=supplier',
        'teal'
      ),
      card(
        supplierHealth.linkIssues ?? data.suppliers?.linkIssues,
        'Supplier link issues',
        '/admin-users?issue=supplier_profile_missing',
        'red'
      ),
    ].join('');
  }

  function renderTable(users) {
    const tbody = byId('ucTableBody');
    if (!tbody) {
      return;
    }

    if (!users.length) {
      tbody.innerHTML = `<tr><td colspan="12" class="uc-empty-cell">
        <div class="admin-empty-state">
          <p>No users match the current filters.</p>
          <button type="button" class="btn btn-ghost btn-sm" id="ucEmptyClear">Clear filters</button>
        </div>
      </td></tr>`;
      const emptyClear = byId('ucEmptyClear');
      if (emptyClear) {
        emptyClear.addEventListener('click', clearFilters);
      }
      updateSelectAllState();
      return;
    }

    tbody.innerHTML = users
      .map(user => {
        const userId = esc(user.id || '');
        const checked = selectedUserIds.has(user.id) ? 'checked' : '';
        const hasProfile = Boolean(user.supplierProfile);
        const displayName = String(user.name || '').trim() || '(no name)';
        const supplierLink = hasProfile
          ? `<a href="${safeHref(user.supplierProfile.profileUrl)}" class="btn btn-ghost btn-xs" style="white-space:nowrap;">Supplier</a>`
          : user.role === 'supplier' && user.subscriptionView?.tradeGrantStatus === 'confirmed'
            ? `<button type="button" class="btn btn-warning btn-xs" style="white-space:nowrap;" data-provision-profile="${userId}" title="Create missing supplier profile">Provision</button>`
            : '';
        return `<tr class="${user.suspended ? 'uc-row--suspended' : ''} ${(user.accountIssues || []).length ? 'uc-row--issues' : ''}">
          <td class="checkbox-cell"><input type="checkbox" class="uc-user-checkbox table-checkbox" data-user-id="${userId}" ${checked} ${isProtectedAccount(user) ? 'disabled' : ''} aria-label="Select ${esc(String(user.name || '').trim() || user.email || 'user')}"></td>
          <td style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:155px;"><a href="/admin-user-detail?id=${userId}" class="uc-user-link" title="${esc(displayName)}">${esc(displayName)}</a>${issueBadges(user.accountIssues)}</td>
          <td style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:195px;"><a href="/admin-user-detail?id=${userId}" class="uc-user-link" title="${esc(user.email || '')}">${esc(user.email || '')}</a></td>
          <td style="white-space:nowrap;">${roleBadge(user.role)}</td>
          <td style="white-space:nowrap;">${subscriptionBadge(user.subscriptionView, user.role)}<div class="small">${esc(user.role === 'admin' || user.role === 'owner' ? '' : accountPlanNote(user.subscriptionView))}</div></td>
          <td>${user.verified ? '✓ Yes' : '✗ No'}<div style="margin-top:2px;">${verificationBadge(user.verificationMethod)}</div></td>
          <td style="white-space:nowrap;">${signupBadge(user.signupMethod)}</td>
          <td style="white-space:nowrap;">${emailStatusBadge(user.emailDeliveryStatus)}</td>
          <td style="white-space:nowrap;">${user.marketingOptIn ? 'Yes' : 'No'}</td>
          <td style="white-space:nowrap;">${fmtDate(user.createdAt)}</td>
          <td style="white-space:nowrap;">${fmtRelative(user.lastLoginAt)}</td>
          <td class="uc-actions-cell" style="white-space:nowrap;">
            <a href="/admin-user-detail?id=${userId}" class="btn btn-ghost btn-xs">View</a>
            ${supplierLink}
            ${!isProtectedAccount(user) ? `<button type="button" class="btn btn-secondary btn-xs" data-manage-subscription="${userId}">Subscription</button>` : ''}
            ${!isProtectedAccount(user) && canResendVerification(user) ? `<button type="button" class="btn btn-secondary btn-xs" data-resend-verification="${userId}">Resend</button>` : ''}
          </td>
        </tr>`;
      })
      .join('');
    updateSelectAllState();
  }

  function getFilters() {
    return {
      search: (byId('ucSearch') || {}).value || '',
      role: (byId('ucRoleFilter') || {}).value || '',
      signupMethod: (byId('ucSignupFilter') || {}).value || '',
      verificationMethod: (byId('ucVerifFilter') || {}).value || '',
      issue: (byId('ucIssueFilter') || {}).value || '',
    };
  }

  function buildListUrl() {
    const params = new URLSearchParams();
    const filters = getFilters();
    Object.entries(filters).forEach(([key, value]) => {
      if (value) {
        params.set(key, value);
      }
    });
    params.set('page', String(currentPage));
    params.set('limit', String(currentLimit));
    return `/api/admin/users/list?${params.toString()}`;
  }

  function syncFilterUrl() {
    const params = new URLSearchParams();
    Object.entries(getFilters()).forEach(([key, value]) => {
      if (value) {
        params.set(key, value);
      }
    });
    if (currentPage > 1) {
      params.set('page', String(currentPage));
    }
    if (currentLimit !== 50) {
      params.set('limit', String(currentLimit));
    }
    const query = params.toString();
    window.history.replaceState({}, '', query ? `/admin-users?${query}` : '/admin-users');
  }

  async function applyFilters() {
    syncFilterUrl();
    await loadUsers();
  }

  function updateSummaryText(total, pages) {
    const el = byId('ucUserSummary') || byId('user-summary');
    const start = total ? (currentPage - 1) * currentLimit + 1 : 0;
    const end = Math.min(currentPage * currentLimit, total);
    if (el) {
      el.textContent = `${total.toLocaleString()} users · showing ${start.toLocaleString()}–${end.toLocaleString()} · page ${currentPage} of ${pages}`;
    }
    const pageEl = byId('ucCurrentPage');
    if (pageEl) {
      pageEl.textContent = String(currentPage);
    }
    const pagesEl = byId('ucTotalPages');
    if (pagesEl) {
      pagesEl.textContent = String(pages);
    }
    const totalEl = byId('ucTotalCount');
    if (totalEl) {
      totalEl.textContent = total.toLocaleString();
    }
    const prev = byId('ucPrevPage');
    const next = byId('ucNextPage');
    if (prev) {
      prev.disabled = currentPage <= 1;
      prev.setAttribute('aria-disabled', String(prev.disabled));
    }
    if (next) {
      next.disabled = currentPage >= pages;
      next.setAttribute('aria-disabled', String(next.disabled));
    }
  }

  function clearFilters() {
    ['ucSearch', 'ucRoleFilter', 'ucSignupFilter', 'ucVerifFilter', 'ucIssueFilter'].forEach(id => {
      const el = byId(id);
      if (el) {
        el.value = '';
      }
    });
    selectedUserIds.clear();
    currentPage = 1;
    applyFilters();
  }

  function applyUrlFilters() {
    const params = new URLSearchParams(window.location.search);
    const mapping = {
      role: 'ucRoleFilter',
      signupMethod: 'ucSignupFilter',
      verificationMethod: 'ucVerifFilter',
      issue: 'ucIssueFilter',
    };
    Object.entries(mapping).forEach(([param, id]) => {
      const value = params.get(param);
      const el = byId(id);
      if (value && el) {
        el.value = value;
      }
    });
    const search = params.get('search');
    if (search && byId('ucSearch')) {
      byId('ucSearch').value = search;
    }
    const page = Number(params.get('page'));
    currentPage = Number.isFinite(page) && page > 0 ? page : 1;
    const limit = Number(params.get('limit'));
    if ([25, 50, 100].includes(limit)) {
      currentLimit = limit;
    }
  }

  function visibleCheckboxes() {
    return [...document.querySelectorAll('.uc-user-checkbox:not(:disabled)')];
  }

  function updateSelectAllState() {
    const selectAll = byId('ucSelectAll');
    if (!selectAll) {
      return;
    }
    const checkboxes = visibleCheckboxes();
    const checkedCount = checkboxes.filter(checkbox => checkbox.checked).length;
    selectAll.checked = checkboxes.length > 0 && checkedCount === checkboxes.length;
    selectAll.indeterminate = checkedCount > 0 && checkedCount < checkboxes.length;
  }

  function isProtectedAccount(user) {
    return (
      user?.isProtectedAccount === true ||
      user?.isOwner === true ||
      ['admin', 'owner', 'moderator', 'support'].includes(user?.role)
    );
  }

  function selectedEligible(ids, predicate) {
    return currentUsers
      .filter(user => ids.includes(user.id) && !isProtectedAccount(user) && predicate(user))
      .map(user => user.id);
  }

  async function bulkVerify(ids) {
    const safeIds = selectedEligible(
      ids,
      user =>
        user.role !== 'admin' && user.role !== 'owner' && user.signupMethod === 'email_password'
    );
    if (!safeIds.length) {
      AdminShared.showToast('No eligible email/password users selected.', 'warning');
      return;
    }
    const ok = await AdminShared.showConfirmModal({
      title: `Verify ${safeIds.length} user${safeIds.length !== 1 ? 's' : ''}?`,
      message: 'Admin and owner accounts are excluded from this bulk action.',
      confirmText: 'Verify',
      type: 'warning',
    });
    if (!ok) {
      return;
    }
    const result = await AdminShared.adminFetch('/api/admin/users/bulk-verify', {
      method: 'POST',
      body: JSON.stringify({ userIds: safeIds }),
    });
    selectedUserIds.clear();
    if (!Number.isFinite(result?.verifiedCount)) {
      AdminShared.showToast(
        'Could not verify the saved account count. Refresh and retry.',
        'error'
      );
      await loadData();
      return;
    }
    const verified = result.verifiedCount;
    const failed = Number.isInteger(result.failed) ? result.failed : 0;
    const skipped = Math.max(0, safeIds.length - verified - failed);
    AdminShared.showToast(
      `Verified ${verified} account${verified !== 1 ? 's' : ''}.${skipped > 0 ? ` ${skipped} already verified or ineligible.` : ''}${failed > 0 ? ` ${failed} not saved; refresh and retry.` : ''}`,
      verified > 0 && failed === 0 ? 'success' : 'warning'
    );
    await loadData();
  }

  async function bulkSuspend(ids) {
    const safeIds = selectedEligible(ids, user => user.role !== 'admin' && user.role !== 'owner');
    if (!safeIds.length) {
      AdminShared.showToast(
        'No eligible users — admin and owner accounts cannot be suspended.',
        'warning'
      );
      return;
    }
    const ok = await AdminShared.showConfirmModal({
      title: `Suspend ${safeIds.length} user${safeIds.length !== 1 ? 's' : ''}?`,
      message: 'Admin and owner accounts are excluded from this bulk action.',
      confirmText: 'Suspend',
      type: 'danger',
    });
    if (!ok) {
      return;
    }
    const result = await AdminShared.adminFetch('/api/admin/users/bulk-suspend', {
      method: 'POST',
      body: JSON.stringify({
        userIds: safeIds,
        suspended: true,
        reason: 'Bulk suspension from Users Centre',
      }),
    });
    selectedUserIds.clear();
    // Report what the server actually did, not how many were asked for
    if (!Number.isFinite(result?.updated)) {
      AdminShared.showToast(
        'Could not verify the saved suspension count. Refresh and retry.',
        'error'
      );
      await loadData();
      return;
    }
    const updated = result.updated;
    const failed = Number.isInteger(result.failed) ? result.failed : 0;
    const disconnectFailures = Number.isInteger(result.disconnectFailures)
      ? result.disconnectFailures
      : 0;
    const notChanged = Math.max(0, safeIds.length - updated - failed);
    AdminShared.showToast(
      `Suspended ${updated} account${updated !== 1 ? 's' : ''}${
        notChanged > 0 ? ` (${notChanged} already suspended, protected or not found)` : ''
      }.${failed > 0 ? ` ${failed} could not be saved. Refresh and retry.` : ''}${disconnectFailures > 0 ? ` ${disconnectFailures} live session(s) could not be disconnected immediately.` : ''}`,
      updated > 0 && failed === 0 && disconnectFailures === 0 ? 'success' : 'warning'
    );
    await loadData();
  }

  async function bulkDelete(ids) {
    if (deletionPending) {
      return;
    }
    const safeIds = selectedEligible(ids, user => user.role !== 'admin' && user.role !== 'owner');
    if (!safeIds.length) {
      AdminShared.showToast(
        'No eligible users — admin and owner accounts cannot be bulk deleted.',
        'warning'
      );
      return;
    }
    const recipients = currentUsers
      .filter(row => safeIds.includes(row.id))
      .map(row => ({ id: row.id, name: row.name }));
    deletionPending = true;
    try {
      const ok = await AdminShared.showConfirmModal({
        title: `Permanently delete ${safeIds.length} user${safeIds.length !== 1 ? 's' : ''}?`,
        message:
          'This cannot be undone. Supplier users will also have their supplier profile, packages and public listing data deleted. Admin and owner accounts are excluded.',
        confirmText: 'Delete permanently',
        type: 'danger',
      });
      if (!ok) {
        return;
      }
      updateBulkBar();
      byId('deletionBatchReceipt').hidden = true;
      const result = await AdminShared.adminFetch('/api/admin/users/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ userIds: safeIds }),
      });
      selectedUserIds.clear();
      renderTable(currentUsers);
      const receipt = window.AdminDeletionReceipt.render(result, recipients, 'account');
      const [, loaded] = await Promise.all([loadSummary(), loadUsers()]);
      if (loaded) {
        const eligible = selectedEligible(
          receipt.failedIds,
          user => user.role !== 'admin' && user.role !== 'owner'
        );
        eligible.forEach(id => selectedUserIds.add(id));
        renderTable(currentUsers);
      }
      AdminShared.showToast(
        loaded
          ? receipt.summary
          : `${receipt.summary} List refresh failed; reload before another action.`,
        loaded ? receipt.tone : 'warning'
      );
    } finally {
      deletionPending = false;
      updateBulkBar();
    }
  }

  async function provisionMissingProfile(userId) {
    const ok = await AdminShared.showConfirmModal({
      title: 'Create supplier profile?',
      message:
        'This will create a blank supplier profile for this user. They can customise it from their dashboard.',
      confirmText: 'Create profile',
      type: 'warning',
    });
    if (!ok) {
      return;
    }
    try {
      await AdminShared.adminFetch(
        `/api/admin/users/${encodeURIComponent(userId)}/provision-supplier-profile`,
        { method: 'POST' }
      );
      AdminShared.showToast('Supplier profile created.', 'success');
      await loadData();
    } catch (err) {
      AdminShared.showToast(`Failed: ${err.message}`, 'error');
    }
  }

  async function bulkProvisionProfiles() {
    const ok = await AdminShared.showConfirmModal({
      title: 'Fix all missing supplier profiles?',
      message:
        'This will create blank supplier profiles for every supplier account that is missing one. Safe to run multiple times.',
      confirmText: 'Fix all',
      type: 'warning',
    });
    if (!ok) {
      return;
    }
    try {
      const data = await AdminShared.adminFetch(
        '/api/admin/users/bulk-provision-supplier-profiles',
        { method: 'POST' }
      );
      AdminShared.showToast(
        `Done — ${data.provisioned || 0} profile(s) created out of ${data.checked || 0} supplier account(s).`,
        'success'
      );
      await loadData();
    } catch (err) {
      AdminShared.showToast(`Failed: ${err.message}`, 'error');
    }
  }

  async function resendVerification(userId) {
    const user = currentUsers.find(item => item.id === userId);
    if (!canResendVerification(user)) {
      AdminShared.showToast('Verification email is not required for this account.', 'warning');
      return;
    }
    await AdminShared.adminFetch(
      `/api/admin/users/${encodeURIComponent(userId)}/resend-verification`,
      {
        method: 'POST',
      }
    );
    AdminShared.showToast('Verification email queued.', 'success');
  }

  function updateBulkBar() {
    const bar = byId('ucBulkActionsBar');
    const count = byId('ucBulkCount');
    const selectedCount = selectedUserIds.size;
    if (bar) {
      bar.style.display = selectedCount ? 'flex' : 'none';
    }
    const deleteButton = byId('ucBulkDelete');
    if (deleteButton) {
      deleteButton.disabled = deletionPending;
    }
    if (count) {
      count.textContent = `${selectedCount} visible user${selectedCount === 1 ? '' : 's'} selected`;
    }
  }

  function bulkExportSelected() {
    const ids = [...selectedUserIds];
    if (!ids.length) {
      AdminShared.showToast('Select visible users to export.', 'warning');
      return;
    }
    const params = new URLSearchParams();
    params.set('ids', ids.join(','));
    window.open(`/api/admin/users/export?${params.toString()}`, '_blank', 'noopener');
  }

  function renderSubscriptionHistory(history) {
    const target = byId('subscriptionHistory');
    if (!target) {
      return;
    }
    if (!Array.isArray(history) || !history.length) {
      target.innerHTML = '<div class="text-muted">No subscription history.</div>';
      return;
    }
    target.innerHTML = history
      .map(
        item =>
          `<div class="subscription-history-item"><strong>${esc(humanize(item.action || 'updated'))}</strong> ${esc(humanize(item.tier || 'free'))}<div class="small">${fmtDate(item.date)}${item.reason ? ` · ${esc(item.reason)}` : ''}</div></div>`
      )
      .join('');
  }

  async function loadSubscriptionHistory(context, refresh) {
    const target = byId('subscriptionHistory');
    target.textContent = 'Loading subscription history…';
    try {
      const data = await AdminShared.api(
        `/api/admin/users/${encodeURIComponent(context.id)}/subscription-history`
      );
      if (subscriptionContext === context && context.refresh === refresh) {
        if (data?.success !== true || !Array.isArray(data.history)) {
          throw new Error('History unconfirmed');
        }
        renderSubscriptionHistory(data.history);
      }
    } catch {
      if (subscriptionContext === context && context.refresh === refresh) {
        target.textContent = 'Could not load subscription history.';
      }
    }
  }

  function hasManualGrant(context) {
    return Boolean(context?.view?.manual && context.view.manual.tier !== 'free');
  }

  function updateSubscriptionButtons() {
    const context = subscriptionContext;
    const pending = Boolean(context && pendingSubscriptionUsers.has(context.id));
    const disabled = !context?.ready || pending;
    const removing = byId('subscriptionTier').value === 'free';
    const duration = byId('subscriptionDuration');
    const submit = byId('subscriptionForm').querySelector('[type="submit"]');
    duration.disabled = removing;
    duration.required = !removing;
    byId('subscriptionDurationGroup').hidden = removing;
    submit.textContent = removing ? 'Remove Manual Grant' : 'Save Manual Grant';
    submit.disabled = disabled || (removing && !hasManualGrant(context));
    byId('removeSubscriptionBtn').disabled = disabled || !hasManualGrant(context);
    byId('subscriptionRefreshBtn').disabled = !context || pending;
  }

  function clearSubscriptionFields() {
    byId('subscriptionForm').reset();
    byId('subscriptionUserId').value = '';
    byId('subscriptionHistory').textContent = '';
    byId('subscriptionModalSubtitle').textContent = '';
    byId('currentSubscriptionStatus').textContent = '';
  }

  async function openSubscriptionModal(opener) {
    const userId = opener.dataset.manageSubscription;
    if (pendingSubscriptionUsers.has(userId)) {
      AdminShared.showToast('A subscription change for this account is still in progress.', 'info');
      return;
    }
    const context = { id: userId, opener, ready: false, label: '' };
    subscriptionContext = context;
    clearSubscriptionFields();
    updateSubscriptionButtons();
    const modal = byId('subscriptionModal');
    modal.style.display = 'flex';
    // Both properties are needed to show the shared overlay.
    modal.classList.add('active');
    byId('closeSubscriptionModal').focus();
    byId('subscriptionModalSubtitle').textContent = 'Loading account…';
    await refreshSubscriptionContext(context);
  }

  async function readSubscriptionAccount(context) {
    const data = await AdminShared.api(`/api/admin/users/${encodeURIComponent(context.id)}/detail`);
    const user = data?.user;
    if (data?.ok !== true || String(user?.id || '') !== context.id || isProtectedAccount(user)) {
      throw new Error('Account status could not be confirmed.');
    }
    return user;
  }

  async function refreshSubscriptionContext(context) {
    if (subscriptionContext !== context) {
      return null;
    }
    context.ready = false;
    const refresh = (context.refresh || 0) + 1;
    context.refresh = refresh;
    byId('currentSubscriptionStatus').textContent = 'Loading account status…';
    byId('subscriptionHistory').textContent = 'Loading subscription history…';
    updateSubscriptionButtons();
    try {
      const user = await readSubscriptionAccount(context);
      if (subscriptionContext !== context || context.refresh !== refresh) {
        return null;
      }
      context.label = [user.name, user.email].filter(Boolean).join(' · ') || context.id;
      context.view = user.subscriptionView;
      context.ready = Boolean(context.view?.account);
      byId('subscriptionUserId').value = context.id;
      byId('subscriptionModalSubtitle').textContent = context.label;
      byId('currentSubscriptionStatus').innerHTML = subscriptionStatus(context.view, user.role);
      updateSubscriptionButtons();
      await loadSubscriptionHistory(context, refresh);
      return context.refresh === refresh ? user : null;
    } catch (err) {
      if (subscriptionContext === context && context.refresh === refresh) {
        byId('subscriptionHistory').textContent = 'Could not confirm subscription history.';
        byId('subscriptionModalSubtitle').textContent = context.label || 'Account unavailable';
        byId('currentSubscriptionStatus').textContent =
          `Could not confirm account status: ${err.message}`;
        updateSubscriptionButtons();
      }
      return null;
    }
  }

  function closeSubscriptionModal() {
    const context = subscriptionContext;
    subscriptionContext = null;
    const modal = byId('subscriptionModal');
    modal.classList.remove('active');
    modal.style.display = 'none';
    clearSubscriptionFields();
    updateSubscriptionButtons();
    if (context) {
      // The list may have re-rendered after a successful action.
      const opener = context.opener.isConnected
        ? context.opener
        : document.querySelector(`[data-manage-subscription="${CSS.escape(context.id)}"]`);
      (opener || byId('ucRefreshBtn'))?.focus();
    }
  }

  function matchesManualSubscription(record, receipt) {
    return Boolean(
      record &&
      record.receiptId === receipt.id &&
      record.tier === receipt.tier &&
      record.reason === receipt.reason &&
      record.status === (receipt.action === 'cancelled' ? 'cancelled' : 'active') &&
      record.grantedAt === receipt.date &&
      record.endDate === receipt.endDate
    );
  }

  function confirmedManualReceipt(data, context, tier, reason) {
    const receipt = data?.receipt;
    const validAction =
      tier === 'free'
        ? receipt?.action === 'cancelled'
        : ['granted', 'upgraded', 'downgraded', 'renewed', 'updated'].includes(receipt?.action);
    return (
      data?.success === true &&
      String(data.userId) === context.id &&
      typeof receipt?.id === 'string' &&
      Boolean(receipt.id) &&
      receipt.tier === tier &&
      receipt.reason === reason &&
      validAction &&
      Number.isFinite(Date.parse(receipt.date)) &&
      (receipt.endDate === null || Number.isFinite(Date.parse(receipt.endDate))) &&
      matchesManualSubscription(data.subscription, receipt)
    );
  }

  function reflectsManualReceipt(user, receipt) {
    return (
      Boolean(user?.subscriptionView?.account) &&
      matchesManualSubscription(user.subscription, receipt) &&
      Array.isArray(user.subscriptionHistory) &&
      user.subscriptionHistory.some(
        item =>
          item.receiptId === receipt.id &&
          item.reason === receipt.reason &&
          item.tier === receipt.tier &&
          item.action === receipt.action &&
          item.date === receipt.date &&
          item.endDate === receipt.endDate
      )
    );
  }

  async function saveManualGrant(context, removing, tier, duration, reason) {
    try {
      const data = await AdminShared.adminFetch(
        `/api/admin/users/${encodeURIComponent(context.id)}/subscription`,
        {
          method: removing ? 'DELETE' : 'POST',
          body: JSON.stringify(removing ? { reason } : { tier, duration, reason }),
        }
      );
      if (!confirmedManualReceipt(data, context, removing ? 'free' : tier, reason)) {
        throw new Error('Manual grant receipt was not confirmed.');
      }
      return data;
    } catch (err) {
      AdminShared.showToast(
        `Manual grant change for ${context.label} not confirmed: ${err.message}. Review current status before retrying.`,
        'error'
      );
      await refreshSubscriptionContext(context);
      await loadData();
      return null;
    }
  }

  async function completeManualGrant(context, removing, receipt) {
    // Never reuse the pre-change row if the refresh fails.
    currentUsers = currentUsers.filter(user => user.id !== context.id);
    const user =
      subscriptionContext === context
        ? await refreshSubscriptionContext(context)
        : await readSubscriptionAccount(context).catch(() => null);
    await loadData();
    if (!reflectsManualReceipt(user, receipt)) {
      AdminShared.showToast(
        `Manual grant receipt saved for ${context.label}; current plan or record could not be confirmed. Refresh status before another change.`,
        'warning'
      );
      return;
    }
    AdminShared.showToast(
      `Manual grant ${removing ? 'removed' : 'record saved'} for ${context.label}. Effective account plan: ${tierLabel(user.subscriptionView.account.tier)}.`,
      'success'
    );
    if (subscriptionContext === context) {
      closeSubscriptionModal();
    }
  }

  async function changeSubscription(remove) {
    const context = subscriptionContext;
    const tier = byId('subscriptionTier').value;
    const duration = byId('subscriptionDuration').value;
    const removing = remove || tier === 'free';
    const reason =
      byId('subscriptionReason').value.trim() ||
      (removing ? 'Manual admin removal' : 'Manual admin grant');
    if (
      !context?.ready ||
      byId('subscriptionUserId').value !== context.id ||
      pendingSubscriptionUsers.has(context.id) ||
      (removing ? !hasManualGrant(context) : !tier || !duration)
    ) {
      return;
    }
    pendingSubscriptionUsers.add(context.id);
    updateSubscriptionButtons();
    try {
      const confirmed = await AdminShared.showConfirmModal({
        title: removing ? 'Remove manual grant?' : 'Save manual grant?',
        message: `${removing ? 'Remove the stored manual grant' : `Save ${humanize(tier)} (${duration}) as a manual grant`} for ${context.label}? Reason: ${reason}. Billing plans are unchanged.`,
        confirmText: removing ? 'Remove manual grant' : 'Save manual grant',
        type: removing ? 'danger' : 'warning',
      });
      if (!confirmed || subscriptionContext !== context) {
        return;
      }
      const data = await saveManualGrant(context, removing, tier, duration, reason);
      if (data) {
        await completeManualGrant(context, removing, data.receipt);
      }
    } finally {
      pendingSubscriptionUsers.delete(context.id);
      updateSubscriptionButtons();
      if (
        subscriptionContext === context &&
        !byId('subscriptionModal').contains(document.activeElement)
      ) {
        byId('closeSubscriptionModal').focus();
      }
    }
  }

  async function loadSummary() {
    try {
      const data = await AdminShared.api('/api/admin/users/summary');
      renderSummaryCards(data);
    } catch {
      const grid = byId('ucSummaryGrid');
      if (grid) {
        grid.innerHTML = '<div class="admin-inline-error">Could not load user summary.</div>';
      }
      AdminShared.showToast('Failed to load user summary.', 'error');
    }
  }

  async function loadUsers() {
    const tbody = byId('ucTableBody');
    if (tbody && window.AdminShared && AdminShared.showLoadingState) {
      AdminShared.showLoadingState(tbody, { rows: 5, cols: 12, message: 'Loading users...' });
    }
    try {
      const data = await AdminShared.api(buildListUrl());
      currentUsers = data.items || [];
      currentTotal = Number(data.total || 0);
      currentPages = Math.max(Number(data.pages || 1), 1);
      currentPage = Math.min(Number(data.page || currentPage), currentPages);
      currentLimit = Number(data.limit || currentLimit);
      selectedUserIds.clear();
      renderTable(currentUsers);
      updateSummaryText(currentTotal, currentPages);
      updateBulkBar();
      return true;
    } catch {
      if (tbody) {
        tbody.innerHTML =
          '<tr><td colspan="12" class="uc-empty-cell">Failed to load users. Please refresh.</td></tr>';
      }
      AdminShared.showToast('Failed to load users.', 'error');
      return false;
    }
  }

  async function loadData() {
    await Promise.allSettled([loadSummary(), loadUsers()]);
  }

  document.addEventListener('DOMContentLoaded', () => {
    applyUrlFilters();

    const refreshBtn = byId('ucRefreshBtn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => loadData());
    }

    const prevBtn = byId('ucPrevPage');
    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        if (currentPage > 1) {
          currentPage -= 1;
          applyFilters();
        }
      });
    }
    const nextBtn = byId('ucNextPage');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        if (currentPage < currentPages) {
          currentPage += 1;
          applyFilters();
        }
      });
    }
    const pageSize = byId('ucPageSize');
    if (pageSize) {
      pageSize.value = String(currentLimit);
      pageSize.addEventListener('change', () => {
        currentLimit = Number(pageSize.value) || 50;
        selectedUserIds.clear();
        currentPage = 1;
        applyFilters();
      });
    }

    const clearBtn = byId('ucClearFilters');
    if (clearBtn) {
      clearBtn.addEventListener('click', clearFilters);
    }

    ['ucSearch', 'ucRoleFilter', 'ucSignupFilter', 'ucVerifFilter', 'ucIssueFilter'].forEach(id => {
      const el = byId(id);
      if (!el) {
        return;
      }
      el.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          selectedUserIds.clear();
          currentPage = 1;
          applyFilters();
        }, 250);
      });
      el.addEventListener('change', () => {
        selectedUserIds.clear();
        currentPage = 1;
        applyFilters();
      });
    });

    const selectAll = byId('ucSelectAll');
    if (selectAll) {
      selectAll.addEventListener('change', () => {
        visibleCheckboxes().forEach(checkbox => {
          checkbox.checked = selectAll.checked;
          const uid = checkbox.dataset.userId;
          if (!uid) {
            return;
          }
          if (selectAll.checked) {
            selectedUserIds.add(uid);
          } else {
            selectedUserIds.delete(uid);
          }
        });
        updateBulkBar();
      });
    }

    document.addEventListener('change', event => {
      const checkbox = event.target?.closest('.uc-user-checkbox');
      if (!checkbox) {
        return;
      }
      const uid = checkbox.dataset.userId;
      if (!uid) {
        return;
      }
      if (checkbox.checked) {
        selectedUserIds.add(uid);
      } else {
        selectedUserIds.delete(uid);
      }
      updateBulkBar();
      updateSelectAllState();
    });

    document.addEventListener('click', event => {
      const subscriptionBtn = event.target?.closest('[data-manage-subscription]');
      const resendBtn = event.target?.closest('[data-resend-verification]');
      const provisionBtn = event.target?.closest('[data-provision-profile]');
      if (subscriptionBtn) {
        openSubscriptionModal(subscriptionBtn);
      }
      if (resendBtn) {
        resendVerification(resendBtn.dataset.resendVerification).catch(err =>
          AdminShared.showToast(`Failed: ${err.message}`, 'error')
        );
      }
      if (provisionBtn) {
        provisionMissingProfile(provisionBtn.dataset.provisionProfile);
      }
    });

    [
      ['ucBulkVerify', () => bulkVerify([...selectedUserIds])],
      ['ucBulkSuspend', () => bulkSuspend([...selectedUserIds])],
      ['ucBulkDelete', () => bulkDelete([...selectedUserIds])],
      ['ucBulkExport', bulkExportSelected],
      ['ucBulkProvisionProfiles', bulkProvisionProfiles],
    ].forEach(([id, handler]) => {
      const btn = byId(id);
      if (btn) {
        btn.addEventListener('click', () =>
          handler().catch(err => AdminShared.showToast(`Failed: ${err.message}`, 'error'))
        );
      }
    });

    const modal = byId('subscriptionModal');
    if (modal) {
      modal.addEventListener('click', event => {
        if (event.target === modal) {
          closeSubscriptionModal();
        }
      });
    }
    modal?.addEventListener('keydown', event => {
      // Do not run page-level shortcuts or dismiss a separate confirmation.
      event.stopPropagation();
      if (event.key === 'Escape') {
        closeSubscriptionModal();
      } else if (event.key === 'Tab') {
        const buttons = modal.querySelectorAll(
          'button:not(:disabled), select:not(:disabled), textarea:not(:disabled)'
        );
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    });

    const closeBtn = byId('closeSubscriptionModal');
    if (closeBtn) {
      closeBtn.addEventListener('click', closeSubscriptionModal);
    }
    const cancelBtn = byId('cancelSubscriptionBtn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', closeSubscriptionModal);
    }
    const form = byId('subscriptionForm');
    if (form) {
      form.addEventListener('submit', event => {
        event.preventDefault();
        changeSubscription(false);
      });
    }
    byId('removeSubscriptionBtn')?.addEventListener('click', () => changeSubscription(true));
    byId('subscriptionTier')?.addEventListener('change', updateSubscriptionButtons);
    byId('subscriptionRefreshBtn')?.addEventListener('click', () => {
      if (subscriptionContext) {
        refreshSubscriptionContext(subscriptionContext);
      }
    });

    loadData();
  });
})();
