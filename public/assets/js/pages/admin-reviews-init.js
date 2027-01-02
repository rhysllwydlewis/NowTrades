(function () {
  async function startReviews() {
    // ── Wait for AdminShared ──────────────────────────────────────────────────
    function waitForAdminShared(timeoutMs = 5000) {
      if (window.AdminShared) {
        return true;
      }
      const POLL_INTERVAL_MS = 50;
      return new Promise(resolve => {
        const deadline = Date.now() + timeoutMs;
        const poll = () => {
          if (window.AdminShared) {
            resolve(true);
          } else if (Date.now() >= deadline) {
            resolve(false);
          } else {
            setTimeout(poll, POLL_INTERVAL_MS);
          }
        };
        setTimeout(poll, POLL_INTERVAL_MS);
      });
    }

    const adminSharedReady = await waitForAdminShared();
    if (!adminSharedReady) {
      console.error('[admin-reviews] AdminShared not available — page cannot initialise');
      const queueEl = document.getElementById('reviewQueue');
      if (queueEl) {
        queueEl.innerHTML =
          '<div class="card card-mt"><p class="text-danger">Admin utilities failed to load. Please reload the page.</p></div>';
      }
      return;
    }

    // ── Ensure CSRF token ──────────────────────────────────────────────────────
    async function ensureCSRFToken() {
      if (!window.__CSRF_TOKEN__) {
        await AdminShared.fetchCSRFToken();
      }
    }

    // ── Auth ──────────────────────────────────────────────────────────────────
    async function checkAuth() {
      const endpoints = ['/api/v1/auth/me', '/api/auth/me'];
      for (const url of endpoints) {
        try {
          const data = await AdminShared.api(url);
          const user = data.user;
          if (user && user.role === 'admin') {
            return true;
          }
          if (user) {
            return false;
          }
        } catch {
          // try next endpoint
        }
      }
      return false;
    }

    const isAdmin = await checkAuth();
    if (!isAdmin) {
      window.location.href = '/auth';
      return;
    }

    // ── State ─────────────────────────────────────────────────────────────────
    let autoApprove = null;
    let policyBusy = true;
    let reviews = [];
    const selectedIds = new Set();

    // ── DOM refs ──────────────────────────────────────────────────────────────
    const queueEl = document.getElementById('reviewQueue');
    const statusBanner = document.getElementById('statusBanner');
    const toggleEl = document.getElementById('autoApproveToggle');
    const toggleStateLabel = document.getElementById('toggleStateLabel');
    const batchBar = document.getElementById('batchActionsBar');
    const batchCount = document.getElementById('batchCount');
    const batchApproveBtn = document.getElementById('batchApproveBtn');
    const batchRejectBtn = document.getElementById('batchRejectBtn');
    const batchReceipt = document.getElementById('reviewBatchReceipt');

    // ── Helpers ───────────────────────────────────────────────────────────────
    function escapeHtml(unsafe) {
      return AdminShared.escapeHtml(unsafe);
    }

    function showToast(message, type) {
      AdminShared.showToast(message, type);
    }

    function formatDate(ts) {
      return AdminShared.formatDate ? AdminShared.formatDate(ts) : new Date(ts).toLocaleString();
    }

    // ── Status banner ─────────────────────────────────────────────────────────
    const policyRetry = document.getElementById('reviewPolicyRetry');

    function updateToggleUI() {
      const known = typeof autoApprove === 'boolean';
      if (toggleEl) {
        toggleEl.checked = autoApprove === true;
        toggleEl.indeterminate = !known;
        toggleEl.disabled = policyBusy || !known;
      }
      if (toggleStateLabel) {
        toggleStateLabel.textContent = policyBusy
          ? 'Checking…'
          : !known
            ? 'Unknown'
            : autoApprove
              ? 'ON'
              : 'OFF';
        toggleStateLabel.className = `ap-toggle-state ${autoApprove === true && !policyBusy ? 'ap-toggle-state--on' : 'ap-toggle-state--off'}`;
      }
      if (policyRetry) {
        policyRetry.hidden = known || policyBusy;
        policyRetry.disabled = policyBusy;
      }
      if (statusBanner) {
        const message = policyBusy
          ? 'Checking auto-approval policy…'
          : !known
            ? 'Auto-approval policy unavailable. Retry to confirm before changing it.'
            : autoApprove
              ? 'Auto-approval enabled. Qualifying new reviews are published automatically. Existing held reviews still need a decision.'
              : 'Manual moderation active. All new reviews are held for review.';
        statusBanner.textContent = message;
      }
    }

    async function loadAutoApproveFlag() {
      policyBusy = true;
      autoApprove = null;
      updateToggleUI();
      try {
        const data = await AdminShared.api('/api/admin/settings/features');
        if (typeof data?.autoApproveReviews !== 'boolean') {
          throw new Error('Invalid auto-approval policy');
        }
        autoApprove = data.autoApproveReviews;
      } catch (err) {
        console.error('Failed to load feature flags:', err);
      } finally {
        policyBusy = false;
        updateToggleUI();
      }
    }

    async function saveAutoApproveFlag(newValue) {
      if (policyBusy || typeof autoApprove !== 'boolean') {
        updateToggleUI();
        return;
      }
      policyBusy = true;
      autoApprove = null;
      updateToggleUI();
      try {
        await ensureCSRFToken();
        const receipt = await AdminShared.adminFetch('/api/admin/settings/features', {
          method: 'PUT',
          body: { autoApproveReviews: newValue },
        });
        if (receipt?.success !== true || receipt.features?.autoApproveReviews !== newValue) {
          throw new Error('Policy change not confirmed');
        }
        autoApprove = receipt.features.autoApproveReviews;
        showToast(`Auto-approve reviews ${newValue ? 'enabled' : 'disabled'}`, 'success');
      } catch (err) {
        console.error('Failed to save feature flag:', err);
        showToast('Policy change not confirmed. Retry to check the current setting.', 'error');
      } finally {
        policyBusy = false;
        updateToggleUI();
      }
      await loadReviews();
    }

    if (toggleEl) {
      toggleEl.addEventListener('change', () => saveAutoApproveFlag(toggleEl.checked));
    }
    policyRetry?.addEventListener('click', async () => {
      if (policyBusy) {
        return;
      }
      await loadAutoApproveFlag();
      await loadReviews();
    });

    // ── Batch selection ───────────────────────────────────────────────────────
    function updateBatchBar() {
      if (!batchBar || !batchCount) {
        return;
      }
      if (selectedIds.size > 0) {
        batchBar.classList.add('active');
        batchCount.textContent = `${selectedIds.size} selected`;
      } else {
        batchBar.classList.remove('active');
      }
    }

    // ── Reviews loading ───────────────────────────────────────────────────────
    async function loadReviews() {
      if (!queueEl) {
        return;
      }
      queueEl.innerHTML = '<div class="card card-mt"><p>Loading reviews…</p></div>';
      selectedIds.clear();
      updateBatchBar();

      try {
        const data = await AdminShared.api('/api/v2/admin/reviews/pending');
        reviews = data.data || data.reviews;
        if (!Array.isArray(reviews)) {
          throw new Error('Invalid pending review response');
        }
      } catch (err) {
        console.error('Failed to load reviews:', err);
        queueEl.innerHTML =
          '<div class="card card-mt"><p class="text-danger">Failed to load reviews. Please refresh the page.</p></div>';
        return;
      }

      renderReviews();
    }

    // Names where the server could find them; the id only as a last resort
    function reviewParties(review) {
      return {
        supplierId: review.supplierName || review.supplierId || '',
        authorId: review.authorName || review.userName || review.authorId || review.userId || '',
      };
    }

    function reviewReportInfo(review) {
      const count = Array.isArray(review.reports) ? review.reports.length : 0;
      if (count === 0) {
        return '';
      }
      return `<p class="small review-report-warning">${count} report${count !== 1 ? 's' : ''} received — review this content and take action below.</p>`;
    }

    function legacyReviewState(review) {
      if (review.approved === true) {
        return 'approved';
      }
      if (review.approvedBy) {
        return 'rejected';
      }
      return review.approved === false ? 'pending' : null;
    }

    function reviewState(review) {
      const nested = review.moderation?.state;
      if (nested && review.status && nested !== review.status) {
        return null;
      }
      const state = nested || review.status || legacyReviewState(review);
      return reviewStateConsistent(review, state) ? state : null;
    }

    function reviewStateConsistent(review, state) {
      if (state === 'approved') {
        return review.approved !== false;
      }
      if (state === 'pending') {
        return review.approved !== true && !review.approvedBy;
      }
      return state === 'rejected' && review.approved !== true;
    }

    // Classification is only for copy and reasons. Existing buttons and
    // batch selection remain available for every previously selectable row.
    function batchKind(review) {
      const state = reviewState(review);
      if (
        review.flagged === true &&
        state === 'approved' &&
        (review.moderation?.state === 'approved' || review.approved === true)
      ) {
        return 'reported';
      }
      if (
        state === 'pending' &&
        !review.approvedBy &&
        review.approved !== true &&
        (review.flagged === false || review.flagged === undefined)
      ) {
        return 'held';
      }
      return 'unknown';
    }

    function changedReviewReceiptMatches(row, decision, reason) {
      return (
        row.status === decision &&
        row.approved === (decision === 'approved') &&
        row.flagged === false &&
        (!row.moderation || row.moderation.state === decision) &&
        (decision !== 'rejected' || row.rejectionReason === reason)
      );
    }

    function reviewReceiptState(receipt, id, decision, reason) {
      const row = receipt?.data;
      if (
        receipt?.success !== true ||
        !row ||
        (row.id || row._id) !== id ||
        reviewState(row) !== decision
      ) {
        return 'unconfirmed';
      }
      if (receipt.unchanged === true) {
        return row.flagged === false || row.flagged === undefined ? 'unchanged' : 'unconfirmed';
      }
      return changedReceiptState(receipt, row, decision, reason);
    }

    function changedReceiptState(receipt, row, decision, reason) {
      if (receipt.unchanged !== undefined && receipt.unchanged !== false) {
        return 'unconfirmed';
      }
      return changedReviewReceiptMatches(row, decision, reason) ? 'confirmed' : 'unconfirmed';
    }

    // A reported review is a report to settle; one that is only waiting is an ordinary approval
    function reviewActionButtons(review, id) {
      const safeId = escapeHtml(id);
      if (review.flagged) {
        return (
          `<button class="ef-cta btn btn-sm btn-danger" data-action="approve" data-id="${safeId}" title="Withdraw this reported review from public view">Remove Review</button>` +
          `<button class="ef-cta btn btn-sm btn-success" data-action="reject" data-id="${safeId}" title="Dismiss the report and approve the review">✓ Dismiss Report</button>`
        );
      }
      return (
        `<button class="ef-cta btn btn-sm btn-success" data-action="publish" data-id="${safeId}" title="Publish this review">✓ Approve</button>` +
        `<button class="ef-cta btn btn-sm btn-danger" data-action="decline" data-id="${safeId}" title="Do not publish this review">✗ Reject</button>`
      );
    }

    function renderReviews() {
      if (!queueEl) {
        return;
      }

      if (reviews.length === 0) {
        queueEl.innerHTML = '<div class="card card-mt"><p>No pending reviews.</p></div>';
        return;
      }

      const fragment = document.createDocumentFragment();

      reviews.forEach(review => {
        const id = review.id || review._id || '';
        const card = document.createElement('div');
        card.className = 'card card-mt';
        card.dataset.reviewId = id;

        const rating = review.rating || review.moderation?.rating || 0;
        const stars =
          '★'.repeat(Math.max(0, Math.min(5, rating))) +
          '☆'.repeat(Math.max(0, 5 - Math.min(5, rating)));
        const title = review.title || '';
        const text = review.text || review.comment || '';
        const { supplierId, authorId } = reviewParties(review);
        const createdAt = review.createdAt ? formatDate(review.createdAt) : '—';
        const moderationState = reviewState(review) || 'Unknown';
        const moderationReason = review.moderation?.reason || '';
        const flagged = review.flagged ? ' <span class="badge badge-warning">Reported</span>' : '';
        const reportInfo = reviewReportInfo(review);

        card.innerHTML =
          '<div class="review-queue-card__layout">' +
          `<input type="checkbox" class="review-checkbox table-checkbox" data-id="${escapeHtml(id)}" aria-label="Select review ${escapeHtml(id)}"${selectedIds.has(id) ? ' checked' : ''}>` +
          '<div class="review-queue-card__body">' +
          '<div class="review-queue-card__header">' +
          `<span class="rating-stars" aria-label="${escapeHtml(String(rating))} out of 5 stars">${escapeHtml(stars)}</span>${
            title ? `<strong class="review-queue-card__title">${escapeHtml(title)}</strong>` : ''
          }${
            flagged
          }<span class="badge badge-secondary review-queue-card__state">${escapeHtml(moderationState)}</span>` +
          `</div>${
            text ? `<p style="margin:0 0 8px;">${escapeHtml(text)}</p>` : ''
          }<p class="small" style="color:#566176;margin:0 0 4px;">` +
          `<strong>Supplier:</strong> ${escapeHtml(supplierId)} &nbsp;|&nbsp; ` +
          `<strong>Author:</strong> ${escapeHtml(authorId)} &nbsp;|&nbsp; ` +
          `<strong>Submitted:</strong> ${escapeHtml(createdAt)}` +
          `</p>${
            moderationReason
              ? `<p class="small" style="color:#566176;margin:0 0 10px;"><em>${escapeHtml(moderationReason)}</em></p>`
              : ''
          }${reportInfo}<div class="review-action-btns">${reviewActionButtons(review, id)}</div>` +
          '</div>' +
          '</div>';

        fragment.appendChild(card);
      });

      queueEl.innerHTML = '';
      queueEl.appendChild(fragment);
    }

    // ── Event delegation (set up once after DOM is ready) ──────────────────────
    if (queueEl) {
      // Checkbox delegation
      queueEl.addEventListener('change', e => {
        const cb = e.target.closest('.review-checkbox');
        if (!cb) {
          return;
        }
        const reviewId = cb.dataset.id;
        if (cb.checked) {
          selectedIds.add(reviewId);
        } else {
          selectedIds.delete(reviewId);
        }
        updateBatchBar();
      });

      // Action delegation
      queueEl.addEventListener('click', e => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) {
          return;
        }
        const action = btn.dataset.action;
        const reviewId = btn.dataset.id;
        if (action === 'approve') {
          promptRemoveReview(reviewId);
        } else if (action === 'reject') {
          promptDismissReport(reviewId);
        } else if (action === 'publish') {
          publishReview(reviewId);
        } else if (action === 'decline') {
          declineReview(reviewId);
        }
      });
    }

    // ── Remove Review / Dismiss Report ────────────────────────────────────────
    function finishReviewDecision(reviewId, state, done) {
      if (state === 'unconfirmed') {
        showToast('Decision not confirmed. Check the current review before retrying.', 'error');
        return state;
      }
      showToast(state === 'unchanged' ? 'Already in requested state' : done, 'success');
      reviews = reviews.filter(r => (r.id || r._id) !== reviewId);
      selectedIds.delete(reviewId);
      updateBatchBar();
      renderReviews();
      return state;
    }

    async function removeReview(reviewId, options = {}) {
      const {
        reason = 'Review removed following valid report',
        done = 'Review rejected and withdrawn from public view',
      } = options;
      try {
        await ensureCSRFToken();
        const receipt = await AdminShared.adminFetch(
          `/api/v2/admin/reviews/${encodeURIComponent(reviewId)}/reject`,
          { method: 'POST', body: { reason } }
        );
        return finishReviewDecision(
          reviewId,
          reviewReceiptState(receipt, reviewId, 'rejected', reason),
          done
        );
      } catch (err) {
        console.error('Failed to remove review:', err);
        return finishReviewDecision(reviewId, 'unconfirmed', done);
      }
    }

    async function dismissReport(reviewId, done = 'Report dismissed — review approved') {
      try {
        await ensureCSRFToken();
        const receipt = await AdminShared.adminFetch(
          `/api/v2/admin/reviews/${encodeURIComponent(reviewId)}/approve`,
          { method: 'POST' }
        );
        return finishReviewDecision(
          reviewId,
          reviewReceiptState(receipt, reviewId, 'approved'),
          done
        );
      } catch (err) {
        console.error('Failed to dismiss report:', err);
        return finishReviewDecision(reviewId, 'unconfirmed', done);
      }
    }

    async function publishReview(reviewId) {
      await dismissReport(reviewId, 'Review approved and published');
    }

    async function declineReview(reviewId) {
      if (typeof AdminShared.showConfirmModal !== 'function') {
        showToast('Admin utilities not available. Please reload the page.', 'error');
        return;
      }
      const result = await AdminShared.showConfirmModal({
        title: 'Reject Review',
        message: 'This review will not be published. Continue?',
      });
      if (!result) {
        return;
      }
      await removeReview(reviewId, {
        reason: 'Review rejected by moderator',
        done: 'Review rejected',
      });
    }

    async function promptRemoveReview(reviewId) {
      if (typeof AdminShared.showConfirmModal !== 'function') {
        showToast('Admin utilities not available. Please reload the page.', 'error');
        return;
      }
      const result = await AdminShared.showConfirmModal({
        title: 'Remove Review',
        message:
          'Withdraw this reported review from public view? This records a rejection; it does not delete the review.',
      });
      if (!result) {
        return;
      }
      await removeReview(reviewId);
    }

    async function promptDismissReport(reviewId) {
      if (typeof AdminShared.showConfirmModal !== 'function') {
        showToast('Admin utilities not available. Please reload the page.', 'error');
        return;
      }
      const result = await AdminShared.showConfirmModal({
        title: 'Dismiss Report',
        message: 'Dismiss the report and approve this review?',
      });
      if (!result) {
        return;
      }
      await dismissReport(reviewId);
    }

    // ── Batch actions ─────────────────────────────────────────────────────────
    function batchReviewRows(ids) {
      return ids.map(id => ({ id, review: reviews.find(row => (row.id || row._id) === id) }));
    }

    function batchDecisionLabel(review, decision) {
      const kind = batchKind(review || {});
      if (kind === 'reported') {
        return decision === 'approved'
          ? 'Report dismissed; review retained'
          : 'Reported review withdrawn';
      }
      if (kind === 'held') {
        return decision === 'approved' ? 'Held review approved' : 'Held review rejected';
      }
      return decision === 'approved' ? 'Review approved' : 'Review rejected';
    }

    function batchConfirmation(rows, decision) {
      const reported = rows.filter(({ review }) => batchKind(review || {}) === 'reported').length;
      const held = rows.filter(({ review }) => batchKind(review || {}) === 'held').length;
      const unknown = rows.length - reported - held;
      const description = `${held} held · ${reported} published and reported · ${unknown} status unknown`;
      return decision === 'approved'
        ? {
            title: 'Approve / dismiss selected',
            message: `${description}. Approve the ${rows.length} selected reviews and clear report flags?`,
          }
        : {
            title: 'Remove / reject selected',
            message: `${description}. Reject the ${rows.length} selected reviews and withdraw them from public view? This does not delete them.`,
          };
    }

    function showBatchReceipt(outcomes, decision) {
      const counts = { confirmed: 0, unchanged: 0, unconfirmed: 0 };
      for (const row of outcomes) {
        counts[row.state]++;
      }
      const message = `${counts.confirmed} confirmed by server · ${counts.unchanged} already in state · ${counts.unconfirmed} not confirmed`;
      if (batchReceipt) {
        batchReceipt.hidden = false;
        const summary = document.createElement('p');
        summary.textContent = message;
        const list = document.createElement('ul');
        for (const { id, review, state } of outcomes) {
          const entry = document.createElement('li');
          const label =
            state === 'confirmed'
              ? batchDecisionLabel(review, decision)
              : state === 'unchanged'
                ? 'Already in requested state'
                : 'Decision not confirmed';
          entry.textContent = `${review?.title || id || 'Review'}: ${label}`;
          list.appendChild(entry);
        }
        batchReceipt.replaceChildren(summary, list);
      }
      showToast(message, counts.unconfirmed ? 'error' : 'success');
    }

    // Same selected IDs, order and routes as the existing batch loop. A
    // doubtful response is still shown and kept selected, rather than hidden.
    async function executeReviewBatch(rows, decision) {
      const outcomes = [];
      for (const { id, review } of rows) {
        const label = batchDecisionLabel(review, decision);
        const reason =
          batchKind(review || {}) === 'reported'
            ? 'Review removed following valid report'
            : 'Review rejected by moderator';
        const state =
          decision === 'approved'
            ? await dismissReport(id, label)
            : await removeReview(id, { reason, done: label });
        outcomes.push({ id, review, state });
      }
      showBatchReceipt(outcomes, decision);
    }

    async function runReviewBatch(decision, button) {
      const ids = Array.from(selectedIds);
      if (ids.length === 0) {
        return;
      }
      if (typeof AdminShared.showConfirmModal !== 'function') {
        showToast('Admin utilities not available. Please reload the page.', 'error');
        return;
      }
      const rows = batchReviewRows(ids);
      if (await AdminShared.showConfirmModal(batchConfirmation(rows, decision))) {
        button.disabled = true;
        try {
          await executeReviewBatch(rows, decision);
        } finally {
          button.disabled = false;
        }
      }
    }

    batchApproveBtn?.addEventListener('click', () => runReviewBatch('rejected', batchApproveBtn));
    batchRejectBtn?.addEventListener('click', () => runReviewBatch('approved', batchRejectBtn));

    // ── Initialise ────────────────────────────────────────────────────────────
    await loadAutoApproveFlag();
    await loadReviews();
  }

  // Reviews is a tab of the Moderation page: load its list the first time the tab is opened.
  let started = false;
  window.AdminReviews = {
    start() {
      if (started) {
        return;
      }
      started = true;
      startReviews();
    },
  };
})();
