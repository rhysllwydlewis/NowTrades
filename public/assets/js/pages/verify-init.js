/**
 * Email Verification Page Handler
 * Handles token verification, status display, and user redirection
 * Enhanced with JWT token support and comprehensive error handling
 */

'use strict';
(function () {
  // Debug logging is only enabled in local development environments
  const isDevelopment =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

  // Escape user-supplied or server-supplied strings before injecting into innerHTML
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Helper function to get headers with CSRF token
  // Fetches a fresh CSRF token from the server if none is available
  async function getHeadersWithCsrf(additionalHeaders = {}) {
    const headers = { ...additionalHeaders };
    let csrfToken = window.__CSRF_TOKEN__;

    if (!csrfToken) {
      try {
        const r = await fetch('/api/csrf-token', { credentials: 'include' });
        if (r.ok) {
          const d = await r.json();
          // /api/csrf-token returns { csrfToken, token } where token is a legacy alias.
          // Prefer csrfToken; fall back to token for older server versions.
          csrfToken = d.csrfToken || d.token || '';
          if (csrfToken) {
            window.__CSRF_TOKEN__ = csrfToken;
          }
        }
      } catch (fetchErr) {
        if (isDevelopment) {
          console.warn('⚠️ Failed to fetch CSRF token:', fetchErr.message);
        }
      }
    }

    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }
    return headers;
  }

  // Helper function to show toast notification
  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = 'ef-toast';
    toast.textContent = message;
    toast.style.cssText = `
      position: fixed;
      top: 20px;
      right: 20px;
      padding: 1rem 1.5rem;
      background: ${type === 'success' ? '#22c55e' : type === 'error' ? '#ef4444' : '#3b82f6'};
      color: white;
      border-radius: 8px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.15);
      z-index: 10000;
      opacity: 0;
      transform: translateX(400px);
      transition: all 0.3s ease;
      max-width: 90%;
    `;
    document.body.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '1';
      toast.style.transform = 'translateX(0)';
    }, 10);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(400px)';
      setTimeout(() => toast.remove(), 300);
    }, 5000);
  }

  // Helper function to create resend verification form
  function createResendForm(containerId) {
    const container = document.getElementById(containerId);
    if (!container) {
      return null;
    }

    const formHtml = `
      <div id="resend-form-wrapper" class="verify-resend-box">
        <p class="small verify-resend-box__label">Need a new verification email?</p>
        <div class="verify-resend-box__row">
          <input 
            type="email" 
            id="resend-email" 
            class="verify-resend-box__input"
            placeholder="Enter your email address" 
            required
            autocomplete="email"
          >
          <button 
            type="button" 
            id="resend-verify-btn" 
            class="cta"
          >
            Send new link
          </button>
        </div>
        <p class="small verify-resend-box__note">
          The new link will be valid for 24 hours and will replace any previous verification links.
        </p>
      </div>
    `;

    container.insertAdjacentHTML('beforeend', formHtml);

    const resendBtn = document.getElementById('resend-verify-btn');
    const emailInput = document.getElementById('resend-email');

    if (resendBtn && emailInput) {
      resendBtn.addEventListener('click', async () => {
        const email = emailInput.value.trim();
        if (!email) {
          showToast('Please enter your email address', 'error');
          emailInput.focus();
          return;
        }

        // Basic email validation
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) {
          showToast('Please enter a valid email address', 'error');
          emailInput.focus();
          return;
        }

        resendBtn.disabled = true;
        const originalText = resendBtn.textContent;
        resendBtn.textContent = 'Sending...';

        try {
          const response = await fetch('/api/v1/auth/resend-verification', {
            method: 'POST',
            headers: await getHeadersWithCsrf({ 'Content-Type': 'application/json' }),
            credentials: 'include',
            body: JSON.stringify({ email }),
          });

          const data = await response.json().catch(() => ({}));

          if (response.ok) {
            showToast(
              data.message || 'Verification email sent! Please check your inbox.',
              'success'
            );
            // Replace form with success message using the stable id
            const wrapper = document.getElementById('resend-form-wrapper');
            if (wrapper) {
              wrapper.className = 'verify-resend-box verify-resend-box--success';
              wrapper.innerHTML = `
                <p class="small">
                  ✓ ${escapeHtml(data.message || 'A new verification email has been sent. Please check your inbox and spam folder.')}
                </p>
              `;
            }
          } else {
            showToast(
              data.error || 'Failed to send verification email. Please try again.',
              'error'
            );
            resendBtn.disabled = false;
            resendBtn.textContent = originalText;
          }
        } catch (err) {
          console.error('Resend verification error', err);
          showToast('Network error. Please check your connection and try again.', 'error');
          resendBtn.disabled = false;
          resendBtn.textContent = originalText;
        }
      });

      // Allow Enter key to submit
      emailInput.addEventListener('keypress', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          resendBtn.click();
        }
      });
    }

    return { resendBtn, emailInput };
  }

  // Get current user to determine redirect destination
  async function getCurrentUser() {
    try {
      const response = await fetch('/api/v1/auth/me', {
        credentials: 'include',
      });
      if (response.ok) {
        const data = await response.json();
        return data.user || null;
      }
    } catch (err) {
      console.error('Failed to get current user', err);
    }
    return null;
  }

  // Main verification handler with retry logic
  async function verifyEmailWithRetry(token, retries = 2) {
    let lastError = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        if (isDevelopment) {
          console.log(`📧 Verification attempt ${attempt + 1}/${retries + 1}`);
        }

        const response = await fetch(`/api/v1/auth/verify?token=${encodeURIComponent(token)}`, {
          credentials: 'include',
          headers: {
            Accept: 'application/json',
          },
        });

        if (isDevelopment) {
          console.log(`📧 Verification response status: ${response.status}`);
        }
        const data = await response.json().catch(() => ({}));

        return { response, data };
      } catch (err) {
        console.warn(`⚠️ Verification attempt ${attempt + 1} failed:`, err.message);
        lastError = err;

        // Don't retry on the last attempt
        if (attempt < retries) {
          // Wait before retrying (exponential backoff)
          const waitTime = Math.min(1000 * Math.pow(2, attempt), 5000);
          await new Promise(resolve => setTimeout(resolve, waitTime));
        }
      }
    }

    throw lastError;
  }

  function showMissingToken({ headingEl, iconEl, statusEl, containerEl }) {
    console.warn('⚠️ No verification token found in URL');
    if (headingEl) {
      headingEl.textContent = 'No Verification Token';
    }
    if (iconEl) {
      iconEl.textContent = '⚠️';
    }
    if (statusEl) {
      statusEl.innerHTML = `
        <p>No verification token was provided. Please check your email for the verification link, or request a new one below.</p>
        <p class="small verify-status__hint">
          If you just registered, the verification email should arrive within a few minutes. Don't forget to check your spam folder!
        </p>
      `;
    }
    if (containerEl) {
      createResendForm('verify-container');
    }
  }

  const expiredMessage =
    'This verification link has expired. Verification links are valid for 24 hours for security reasons.';
  const malformedMessage = 'This verification link is malformed. Please request a new one.';

  function verificationFailureCopy(status, { code, error }) {
    switch (code) {
      case 'TOKEN_EXPIRED':
        return { message: expiredMessage, showResend: true };
      case 'INVALID_SIGNATURE':
        return {
          message:
            'This verification link is invalid or has been tampered with. Please request a new one.',
          showResend: true,
        };
      case 'TOKEN_REVOKED':
        return {
          message:
            'This verification link has been revoked. This can happen if we updated our security system. Please request a new verification link.',
          showResend: true,
        };
      case 'INVALID_FORMAT':
      case 'MISSING_TOKEN':
        return { message: malformedMessage, showResend: true };
      default:
        return genericVerificationFailure(status, error);
    }
  }

  function genericVerificationFailure(status, error) {
    if (status !== 400) {
      return {
        message: error || 'An unexpected error occurred during verification.',
        showResend: false,
      };
    }
    const detail = typeof error === 'string' ? error.toLowerCase() : '';
    if (detail.includes('expired')) {
      return { message: expiredMessage, showResend: true };
    }
    if (detail.includes('invalid')) {
      return {
        message:
          'This verification link is invalid. It may have already been used or the link may be incorrect.',
        showResend: true,
      };
    }
    return { message: error || 'Unable to verify your email address.', showResend: true };
  }

  function showVerificationFailure(
    { headingEl, iconEl, statusEl, containerEl, actionsEl },
    status,
    data
  ) {
    console.error(`❌ Verification failed: ${data.error || 'Unknown error'}`);
    const { message, showResend } = verificationFailureCopy(status, data);
    if (headingEl) {
      headingEl.textContent = 'Verification Failed';
    }
    if (iconEl) {
      iconEl.textContent = '❌';
    }
    if (statusEl) {
      statusEl.innerHTML = `
        <p><strong>Error:</strong> ${escapeHtml(message)}</p>
        ${data.canResend ? '<p class="small verify-status__hint">You can request a new verification email below.</p>' : ''}
      `;
    }
    if (showResend && containerEl) {
      createResendForm('verify-container');
    }
    if (actionsEl) {
      actionsEl.innerHTML = `
        <a href="/auth" class="cta secondary">Go to Sign In</a>
      `;
    }
  }

  // Use the authenticated account rather than verification-response role metadata.
  function verificationDestination(user) {
    if (!user) {
      return '/auth';
    }
    if (user.role === 'admin') {
      return '/admin.html';
    }
    if (user.role === 'supplier') {
      return '/dashboard/supplier';
    }
    return '/dashboard/customer';
  }

  async function showVerificationSuccess({ headingEl, iconEl, statusEl, actionsEl }, data) {
    // Handle verification success (or already-verified)
    const isAlreadyVerified = data.alreadyVerified === true;
    // Verifying an address does not create a login session. Only offer a
    // dashboard if the browser is signed into the account just verified.
    const currentUser = await getCurrentUser();
    const user = currentUser?.id && currentUser.id === data.user?.id ? currentUser : null;
    const nextPage = user ? 'your dashboard' : 'sign-in';

    if (headingEl) {
      headingEl.textContent = isAlreadyVerified ? 'Already Verified' : 'Email Verified!';
    }
    if (iconEl) {
      iconEl.textContent = '✓';
      iconEl.style.color = '#22c55e';
    }

    if (statusEl) {
      statusEl.innerHTML = isAlreadyVerified
        ? `
        <p><strong>Your email is already verified.</strong> You can proceed to ${nextPage}.</p>
        <p class="small verify-status__redirect">Redirecting you to ${nextPage} in a few seconds...</p>
      `
        : `
        <p><strong>Success!</strong> Your email address has been verified.</p>
        <p class="small verify-status__note">
          ${data.withinGracePeriod ? '⚠️ Note: Your verification link had expired, but we accepted it within the grace period.' : ''}
        </p>
        <p class="small verify-status__redirect">Redirecting you to ${nextPage} in a few seconds...</p>
      `;
    }

    const redirectUrl = verificationDestination(user);

    // Show manual navigation buttons
    if (actionsEl) {
      actionsEl.innerHTML = `
        <a href="${redirectUrl}" class="cta">${user ? 'Go to Dashboard' : 'Go to Sign In'}</a>
        <a href="/" class="cta secondary">Go to Home</a>
      `;
    }

    // Auto-redirect after 3 seconds
    setTimeout(() => {
      window.location.href = redirectUrl;
    }, 3000);

    // Show confetti only for fresh verifications (not already-verified redirects)
    if (!isAlreadyVerified && typeof efConfetti === 'function') {
      setTimeout(efConfetti, 300);
    }
  }

  function showConnectionError({ headingEl, iconEl, statusEl, actionsEl, containerEl }, err) {
    console.error('❌ Verification error:', err);

    if (headingEl) {
      headingEl.textContent = 'Connection Error';
    }
    if (iconEl) {
      iconEl.textContent = '⚠️';
    }
    if (statusEl) {
      statusEl.innerHTML = `
        <p><strong>Connection Error:</strong> Unable to connect to the server. Please check your internet connection and try again.</p>
        <p class="small verify-status__hint">
          If the problem persists, please contact support or request a new verification email.
        </p>
      `;
    }
    if (actionsEl) {
      actionsEl.innerHTML = `
        <button id="verify-retry-btn" class="cta">Try Again</button>
        <a href="/auth" class="cta secondary">Go to Sign In</a>
      `;
      const retryBtn = document.getElementById('verify-retry-btn');
      if (retryBtn) {
        retryBtn.addEventListener('click', () => {
          location.reload();
        });
      }
    }

    // Show option to resend after connection error
    if (containerEl) {
      createResendForm('verify-container');
    }
  }

  async function initVerify() {
    const elements = {
      statusEl: document.getElementById('verify-status'),
      iconEl: document.getElementById('verify-icon'),
      headingEl: document.getElementById('verify-heading'),
      actionsEl: document.getElementById('verify-actions'),
      containerEl: document.getElementById('verify-container'),
    };
    const token = new URLSearchParams(window.location.search).get('token');
    if (!token) {
      showMissingToken(elements);
      return;
    }

    try {
      const { response, data } = await verifyEmailWithRetry(token);
      if (!response.ok) {
        showVerificationFailure(elements, response.status, data);
        return;
      }
      await showVerificationSuccess(elements, data);
    } catch (err) {
      showConnectionError(elements, err);
    }
  }

  // Initialize when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initVerify);
  } else {
    initVerify();
  }
})();
