/**
 * Payment Cancel Page — NowTrades
 * Restore the selected plan without passing a checkout session or referrer to analytics.
 */
'use strict';
(function () {
  const urlParams = new URLSearchParams(window.location.search);
  const planParam = urlParams.get('plan') || '';

  // ── Wire up the retry button with the correct plan ────────────────────────
  function wireRetryButton() {
    const retryLink = document.querySelector('a[href="/checkout"]');
    if (retryLink && planParam) {
      // Restore the plan query parameter so user doesn't have to re-select
      retryLink.href = `/checkout?plan=${encodeURIComponent(planParam)}`;
    }
  }

  // ── Update the page's action buttons based on URL context ─────────────────
  function updateActionButtons() {
    // If we know which plan was being attempted, make the retry CTA more specific
    const btnContainer = document.querySelector('.action-buttons');
    if (!btnContainer || !planParam) {
      return;
    }

    const planNames = { pro: 'Pro', pro_plus: 'Pro Plus', free: 'Free' };
    const planLabel = planNames[planParam] || 'Your Plan';
    const retryBtn = btnContainer.querySelector('a[href*="checkout"]');
    if (retryBtn) {
      retryBtn.textContent = `Try ${planLabel} Again`;
      retryBtn.href = `/checkout?plan=${encodeURIComponent(planParam)}`;
    }
  }

  // ── Initialise ───────────────────────────────────────────────────────────
  wireRetryButton();
  updateActionButtons();
})();
