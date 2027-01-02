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
  let exportPending = false;

  let subscriptionContext = null;
  const pendingSubscriptionUsers = new Set();
  let currentUsers = [];
  let currentPage = 1;
  let currentLimit = 50;
  let currentTotal = 0;
  let currentPages = 1;
  let debounceTimer = null;
  let listGeneration = 0;
  let summaryGeneration = 0;
  let listReady = false;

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

  function subscriptionBadge(subscription, role) {
    if (role === 'admin' || role === 'owner') {
      return '—';
    }
    const tier = subscription?.tier || 'free';
    if (tier === 'pro_plus') {
      return badge('Pro Plus', 'pro-plus');
    }
    if (tier === 'pro') {
      return badge('Pro', 'pro');
    }
    return badge('Starter', 'starter');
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
        <span class="uc-summary-card__value">${Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '—'}</span>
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
          : user.role === 'supplier'
            ? `<button type="button" class="btn btn-warning btn-xs" style="white-space:nowrap;" data-provision-profile="${userId}" title="Create missing supplier profile">Provision</button>`
            : '';
        return `<tr class="${user.suspended ? 'uc-row--suspended' : ''} ${(user.accountIssues || []).length ? 'uc-row--issues' : ''}">
          <td class="checkbox-cell"><input type="checkbox" class="uc-user-checkbox table-checkbox" data-user-id="${userId}" ${checked} ${isProtectedAccount(user) ? 'disabled' : ''} aria-label="Select ${esc(String(user.name || '').trim() || user.email || 'user')}"></td>
          <td style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:155px;"><a href="/admin-user-detail?id=${userId}" class="uc-user-link" title="${esc(displayName)}">${esc(displayName)}</a>${issueBadges(user.accountIssues)}</td>
          <td style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:195px;"><a href="/admin-user-detail?id=${userId}" class="uc-user-link" title="${esc(user.email || '')}">${esc(user.email || '')}</a></td>
          <td style="white-space:nowrap;">${roleBadge(user.role)}</td>
          <td style="white-space:nowrap;">${subscriptionBadge(user.subscription, user.role)}</td>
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

  function buildListUrl(filters, page, limit) {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value) {
        params.set(key, value);
      }
    });
    params.set('page', String(page));
    params.set('limit', String(limit));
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
    currentPage = Number.isSafeInteger(page) && page > 0 ? page : 1;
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
    selectAll.disabled = !listReady || checkboxes.length === 0;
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
      if (listReady) {
        renderTable(currentUsers);
      }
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
    const exportButton = byId('ucBulkExport');
    if (exportButton) {
      exportButton.disabled = exportPending;
    }
    const deleteButton = byId('ucBulkDelete');
    if (deleteButton) {
      deleteButton.disabled = deletionPending;
    }
    if (count) {
      count.textContent = `${selectedCount} visible user${selectedCount === 1 ? '' : 's'} selected`;
    }
  }

  async function bulkExportSelected() {
    if (exportPending) {
      return;
    }
    const ids = visibleCheckboxes()
      .filter(checkbox => checkbox.checked && selectedUserIds.has(checkbox.dataset.userId))
      .map(checkbox => checkbox.dataset.userId);
    if (!ids.length || ids.some(id => !id || id !== id.trim() || id.includes(','))) {
      AdminShared.showToast('Select visible users to export.', 'warning');
      return;
    }
    const params = new URLSearchParams({ ids: ids.join(',') });
    exportPending = true;
    updateBulkBar();
    try {
      const url = `/api/admin/users/export?${params.toString()}`;
      const options = { credentials: 'include', headers: { Accept: 'text/csv' } };
      const response = AdminShared.fetchWithTimeout
        ? await AdminShared.fetchWithTimeout(url, options, 20000)
        : await fetch(url, options);
      const type = response.headers.get('content-type') || '';
      if (!response.ok || !/^text\/csv(?:\s*;|$)/i.test(type)) {
        throw new Error('The export could not be confirmed');
      }
      window.AdminCsvExport.saveBlob(await response.blob(), 'ef-users.csv');
      AdminShared.showToast('Selected users CSV download started.', 'success');
    } catch {
      AdminShared.showToast('Could not export selected users. Please try again.', 'error');
    } finally {
      exportPending = false;
      updateBulkBar();
    }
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

  async function loadSubscriptionHistory(context) {
    const target = byId('subscriptionHistory');
    target.textContent = 'Loading subscription history…';
    try {
      const data = await AdminShared.api(
        `/api/admin/users/${encodeURIComponent(context.id)}/subscription-history`
      );
      if (subscriptionContext === context) {
        renderSubscriptionHistory(data.history || []);
      }
    } catch {
      if (subscriptionContext === context) {
        target.textContent = 'Could not load subscription history.';
      }
    }
  }

  function updateSubscriptionButtons() {
    const disabled =
      !subscriptionContext?.ready || pendingSubscriptionUsers.has(subscriptionContext.id);
    byId('subscriptionForm').querySelector('[type="submit"]').disabled = disabled;
    byId('removeSubscriptionBtn').disabled = disabled;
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
    try {
      const user =
        currentUsers.find(item => item.id === userId) ||
        (await AdminShared.api(`/api/admin/users/${encodeURIComponent(userId)}`));
      if (subscriptionContext !== context) {
        return;
      }
      if (String(user?.id || '') !== context.id || isProtectedAccount(user)) {
        throw new Error('This account cannot be managed here.');
      }
      context.label = [user.name, user.email].filter(Boolean).join(' · ') || context.id;
      context.ready = true;
      byId('subscriptionUserId').value = context.id;
      byId('subscriptionModalSubtitle').textContent = context.label;
      byId('currentSubscriptionStatus').innerHTML =
        `<p>${subscriptionBadge(user.subscription, user.role)} ${esc(user.subscription?.status || 'active')}</p>`;
      updateSubscriptionButtons();
      await loadSubscriptionHistory(context);
    } catch (err) {
      if (subscriptionContext === context) {
        byId('subscriptionModalSubtitle').textContent = `Could not load account: ${err.message}`;
      }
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

  async function changeSubscription(remove) {
    const context = subscriptionContext;
    const tier = byId('subscriptionTier').value;
    const duration = byId('subscriptionDuration').value;
    const reason = byId('subscriptionReason').value;
    if (
      !context?.ready ||
      byId('subscriptionUserId').value !== context.id ||
      pendingSubscriptionUsers.has(context.id) ||
      (!remove && !tier)
    ) {
      return;
    }
    const removing = remove || tier === 'free';
    pendingSubscriptionUsers.add(context.id);
    updateSubscriptionButtons();
    try {
      const confirmed = await AdminShared.showConfirmModal({
        title: removing ? 'Remove subscription?' : 'Grant subscription?',
        message: removing
          ? `Remove the subscription for ${context.label}?`
          : `Grant ${humanize(tier)} (${duration}) to ${context.label}?`,
        confirmText: removing ? 'Remove subscription' : 'Grant subscription',
        type: removing ? 'danger' : 'warning',
      });
      if (!confirmed || subscriptionContext !== context) {
        return;
      }
      await AdminShared.adminFetch(
        `/api/admin/users/${encodeURIComponent(context.id)}/subscription`,
        {
          method: removing ? 'DELETE' : 'POST',
          body: JSON.stringify(
            removing
              ? { reason: reason || 'Removed from Users Centre' }
              : { tier, duration, reason }
          ),
        }
      );
      // Never reuse the pre-change row if the refresh fails.
      currentUsers = currentUsers.filter(user => user.id !== context.id);
      AdminShared.showToast(
        `Subscription ${removing ? 'removed' : 'updated'} for ${context.label}.`,
        'success'
      );
      await loadData();
      if (subscriptionContext === context) {
        closeSubscriptionModal();
      }
    } catch (err) {
      AdminShared.showToast(
        `Subscription change for ${context.label} failed: ${err.message}`,
        'error'
      );
    } finally {
      pendingSubscriptionUsers.delete(context.id);
      updateSubscriptionButtons();
      // The action button was disabled while the confirmation held focus.
      if (
        subscriptionContext === context &&
        !byId('subscriptionModal').contains(document.activeElement)
      ) {
        byId('closeSubscriptionModal').focus();
      }
    }
  }

  async function loadSummary() {
    const generation = ++summaryGeneration;
    const grid = byId('ucSummaryGrid');
    if (grid) {
      grid.setAttribute('aria-busy', 'true');
      grid.textContent = 'Loading account summary…';
    }
    try {
      const data = await AdminShared.api('/api/admin/users/summary');
      if (generation !== summaryGeneration) {
        return;
      }
      const total = data?.summary?.totalUsers ?? data?.total;
      if (data?.ok === false || !Number.isSafeInteger(total) || total < 0) {
        throw new Error('User summary unavailable');
      }
      renderSummaryCards(data);
      grid?.setAttribute('aria-busy', 'false');
    } catch {
      if (generation !== summaryGeneration) {
        return;
      }
      if (grid) {
        grid.setAttribute('aria-busy', 'false');
        grid.innerHTML = '<div class="admin-inline-error">Could not load user summary.</div>';
      }
      AdminShared.showToast('Failed to load user summary.', 'error');
    }
  }

  function showListPending(error = false) {
    listReady = false;
    currentUsers = [];
    currentTotal = 0;
    currentPages = 1;
    selectedUserIds.clear();
    const tbody = byId('ucTableBody');
    const summary = byId('ucUserSummary') || byId('user-summary');
    const table = byId('usersDirectoryTable');
    table?.setAttribute('aria-busy', String(!error));
    if (summary) {
      summary.textContent = error ? 'Users unavailable.' : 'Loading users…';
    }
    for (const id of ['ucCurrentPage', 'ucTotalPages', 'ucTotalCount']) {
      const element = byId(id);
      if (element) {
        element.textContent = '—';
      }
    }
    for (const id of ['ucPrevPage', 'ucNextPage']) {
      const button = byId(id);
      if (button) {
        button.disabled = true;
        button.setAttribute('aria-disabled', 'true');
      }
    }
    if (tbody) {
      tbody.innerHTML = error
        ? '<tr><td colspan="12" class="uc-empty-cell">Failed to load users. <button type="button" class="ef-cta btn btn-secondary" id="ucRetryList">Retry</button></td></tr>'
        : '<tr><td colspan="12" class="small">Loading users…</td></tr>';
      byId('ucRetryList')?.addEventListener('click', () => {
        summary?.focus();
        loadUsers();
      });
    }
    updateSelectAllState();
    updateBulkBar();
  }

  function matchesRequestedFilters(user, filters) {
    if (
      (filters.role && user.role !== filters.role) ||
      (filters.signupMethod && user.signupMethod !== filters.signupMethod) ||
      (filters.verificationMethod && user.verificationMethod !== filters.verificationMethod) ||
      (filters.issue && (!Array.isArray(user.accountIssues) || !user.accountIssues.includes(filters.issue)))
    ) {
      return false;
    }
    const search = filters.search.trim().toLowerCase();
    if (!search) {
      return true;
    }
    const name = typeof user.name === 'string' ? user.name.toLowerCase() : '';
    const email = typeof user.email === 'string' ? user.email.toLowerCase() : '';
    return name.includes(search) || email.includes(search);
  }

  function validateUserPage(data, requestedPage, requestedLimit, requestedFilters) {
    if (
      data?.ok === false ||
      !Array.isArray(data?.items) ||
      !Number.isSafeInteger(data.total) || data.total < 0 ||
      !Number.isSafeInteger(data.pages) || data.pages < 1 ||
      !Number.isSafeInteger(data.page) || data.page < 1 ||
      data.limit !== requestedLimit
    ) {
      throw new Error('Incomplete users page');
    }
    const pages = Math.max(1, Math.ceil(data.total / requestedLimit));
    const page = Math.min(requestedPage, pages);
    const expected = Math.min(requestedLimit, Math.max(0, data.total - (page - 1) * requestedLimit));
    const ids = data.items.map(user => user?.id);
    if (
      data.pages !== pages || data.page !== page || data.items.length !== expected ||
      ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length ||
      data.items.some(user => !matchesRequestedFilters(user, requestedFilters))
    ) {
      throw new Error('Users page could not be confirmed');
    }
    return data;
  }

  async function loadUsers() {
    clearTimeout(debounceTimer);
    debounceTimer = null;
    const generation = ++listGeneration;
    const requestedPage = currentPage;
    const requestedLimit = currentLimit;
    const requestedFilters = getFilters();
    syncFilterUrl();
    showListPending();
    try {
      const data = await AdminShared.api(buildListUrl(requestedFilters, requestedPage, requestedLimit));
      if (generation !== listGeneration) {
        return false;
      }
      const result = validateUserPage(data, requestedPage, requestedLimit, requestedFilters);
      currentUsers = result.items;
      currentTotal = result.total;
      currentPages = result.pages;
      currentPage = result.page;
      currentLimit = result.limit;
      listReady = true;
      renderTable(currentUsers);
      updateSummaryText(currentTotal, currentPages);
      updateBulkBar();
      byId('usersDirectoryTable')?.setAttribute('aria-busy', 'false');
      syncFilterUrl();
      return true;
    } catch {
      if (generation !== listGeneration) {
        return false;
      }
      showListPending(true);
      AdminShared.showToast('Failed to load users.', 'error');
      return false;
    }
  }

  function filterInputChanged(defer) {
    // Invalidate the old page immediately, even while search input is debounced.
    clearTimeout(debounceTimer);
    debounceTimer = null;
    currentPage = 1;
    listGeneration++;
    syncFilterUrl();
    showListPending();
    if (defer) {
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        applyFilters();
      }, 250);
    } else {
      applyFilters();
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
        if (listReady && currentPage > 1) {
          currentPage -= 1;
          applyFilters();
        }
      });
    }
    const nextBtn = byId('ucNextPage');
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        if (listReady && currentPage < currentPages) {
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

    const search = byId('ucSearch');
    search?.addEventListener('input', () => filterInputChanged(true));
    search?.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && !event.defaultPrevented && debounceTimer !== null) {
        filterInputChanged(false);
      }
    });
    ['ucRoleFilter', 'ucSignupFilter', 'ucVerifFilter', 'ucIssueFilter'].forEach(id => {
      byId(id)?.addEventListener('change', () => filterInputChanged(false));
    });

    const selectAll = byId('ucSelectAll');
    if (selectAll) {
      selectAll.addEventListener('change', () => {
        if (!listReady) {
          return;
        }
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
      if (!listReady || !checkbox) {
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
      if (!listReady) {
        return;
      }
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
        btn.addEventListener('click', () => {
          if (listReady || id === 'ucBulkProvisionProfiles') {
            handler().catch(err => AdminShared.showToast(`Failed: ${err.message}`, 'error'));
          }
        });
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

    window.refreshDashboardData = loadData;
    loadData();
  });
})();
