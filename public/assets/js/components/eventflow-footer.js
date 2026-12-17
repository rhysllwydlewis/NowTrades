'use strict';

// This historical URL is kept for existing pages. It now enhances the optional
// newsletter only; the shared navigation is already in the page's HTML.
(function () {
  const mailIcon = size => `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" width="${size || 24}" height="${size || 24}">
      <rect x="2" y="4" width="20" height="16" rx="3"></rect><path d="M2 8l10 6 10-6"></path>
    </svg>`;

  const NEWSLETTER_MARKUP = `<div class="nt-site-newsletter">
    <section class="ef-nl-wrap" aria-label="Stay Updated newsletter signup">
      <div class="ef-nl-card">
        <div class="ef-nl-left">
          <div class="ef-nl-icon">${mailIcon(28)}</div>
          <div class="ef-nl-copy"><h2>Stay Updated</h2><p>Get home improvement advice, local trade spotlights, and marketplace updates.</p></div>
        </div>
        <div class="ef-nl-divider" aria-hidden="true"></div>
        <div class="ef-nl-right">
          <form class="ef-nl-row" novalidate>
            <label class="ef-nl-input-wrap" for="ef-footer-email">${mailIcon(18)}<span class="ef-footer-sr-only">Email address</span><input id="ef-footer-email" name="email" type="email" placeholder="Enter your email address" autocomplete="email" required></label>
            <button class="ef-nl-btn" type="submit">Subscribe</button>
          </form>
          <p class="ef-nl-note">Unsubscribe at any time.</p>
          <p class="ef-nl-feedback" aria-live="polite"></p>
        </div>
      </div>
    </section></div>`;

  async function getCsrfToken() {
    try {
      const response = await fetch('/api/v1/csrf-token', { credentials: 'include' });
      if (response.ok) {
        const data = await response.json();
        return data.csrfToken || data.token || '';
      }
    } catch {
      // The subscription route handles missing tokens according to its own policy.
    }
    return '';
  }

  async function submitSubscription(email) {
    const csrfToken = await getCsrfToken();
    const response = await fetch('/api/newsletter/subscribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      },
      body: JSON.stringify({ email, source: 'footer' }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || data.message || 'Subscription failed');
    }
    return data.message || 'Please check your email to confirm your subscription.';
  }

  function bindNewsletter(panel) {
    const form = panel.querySelector('.ef-nl-row');
    const input = form.querySelector('input[name="email"]');
    const button = form.querySelector('button[type="submit"]');
    const feedback = panel.querySelector('.ef-nl-feedback');

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled) {
        return;
      }
      feedback.className = 'ef-nl-feedback';
      if (!input.validity.valid) {
        feedback.classList.add('is-error');
        feedback.textContent = 'Please enter a valid email address.';
        input.focus();
        return;
      }

      button.disabled = true;
      button.textContent = 'Subscribing…';
      feedback.textContent = 'Sending confirmation email…';
      try {
        feedback.textContent = await submitSubscription(input.value.trim());
        feedback.classList.add('is-success');
        form.reset();
      } catch (error) {
        feedback.classList.add('is-error');
        feedback.textContent = error?.message || 'Could not subscribe right now. Please try again.';
      } finally {
        button.disabled = false;
        button.textContent = 'Subscribe';
      }
    });
  }

  function init() {
    const footer = document.querySelector('footer[data-nowtrades-footer]');
    if (!footer || document.querySelector('.nt-site-newsletter')) {
      return;
    }
    footer.insertAdjacentHTML('beforebegin', NEWSLETTER_MARKUP);
    bindNewsletter(footer.previousElementSibling);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
