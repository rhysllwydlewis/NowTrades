document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('contact-form');
  const status = document.getElementById('contact-status');
  const submitBtn = document.getElementById('contact-submit-btn');
  if (!form) {
    return;
  }

  // Links such as "Report outdated" on the guides open this form with the
  // subject and message already filled in. Only plain text is ever set.
  try {
    const params = new URLSearchParams(window.location.search);
    const presetSubject = params.get('subject');
    const presetMessage = params.get('message');
    const subjectField = document.getElementById('contact-subject');
    const messageField = document.getElementById('contact-message');
    if (presetSubject && subjectField && !subjectField.value) {
      subjectField.value = presetSubject.slice(0, 150);
    }
    if (presetMessage && messageField && !messageField.value) {
      messageField.value = presetMessage.slice(0, 2000);
    }
  } catch {
    // A malformed address leaves the form empty, which is fine.
  }

  const altchaContainer = document.getElementById('contact-altcha-container');
  const altchaWidget = document.getElementById('contact-altcha-widget');
  const verificationUnavailable =
    'Verification is unavailable. Your message has not been sent. Try verification again; your details will stay on this page.';
  let altchaReady = false;
  let captchaPayload = null;
  let loadTimeout = null;
  let retried = false;

  function setStatus(message, colour = '') {
    if (status) {
      status.textContent = message;
      status.style.color = colour;
    }
  }

  if (altchaContainer && altchaWidget) {
    const notice = document.createElement('p');
    notice.className = 'small';
    notice.setAttribute('role', 'status');
    notice.tabIndex = -1;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'cta secondary';
    retry.textContent = 'Retry verification';
    altchaContainer.append(notice);

    const showUnavailable = () => {
      if (altchaReady) {
        return;
      }
      clearTimeout(loadTimeout);
      notice.textContent = verificationUnavailable;
      altchaContainer.append(retry);
    };

    const showLoading = () => {
      clearTimeout(loadTimeout);
      altchaWidget.hidden = true;
      altchaWidget.style.display = 'none';
      notice.textContent = 'Loading verification…';
      const retryFocused = document.activeElement === retry;
      retry.remove();
      if (retryFocused) {
        notice.focus();
      }
      if (submitBtn) {
        submitBtn.disabled = true;
      }
      loadTimeout = setTimeout(showUnavailable, 15000);
    };

    const showWidget = () => {
      clearTimeout(loadTimeout);
      altchaReady = true;
      altchaWidget.hidden = false;
      altchaWidget.style.removeProperty('display');
      retry.remove();
      notice.textContent = retried ? 'Verification is ready. Complete it to send your message.' : '';
      if (submitBtn) {
        submitBtn.disabled = false;
      }
    };

    altchaWidget.addEventListener('statechange', event => {
      const detail = event.detail;
      captchaPayload = detail?.state === 'verified' ? detail.payload : null;
    });

    retry.addEventListener('click', () => {
      if (customElements.get('altcha-widget')) {
        showWidget();
        return;
      }
      retried = true;
      showLoading();
      // Ask for a fresh copy of the same self-hosted widget after a failed module request.
      const script = document.createElement('script');
      script.type = 'module';
      script.src = `/assets/js/vendor/altcha-widget.js?contact-retry=${Date.now()}`;
      script.addEventListener('error', () => {
        script.remove();
        showUnavailable();
      }, { once: true });
      document.head.appendChild(script);
    });

    if (customElements.get('altcha-widget')) {
      showWidget();
    } else {
      showLoading();
      customElements.whenDefined('altcha-widget').then(showWidget);
    }
  }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!altchaReady) {
      setStatus('Verification must load before you can send your message.', '#b00020');
      return;
    }
    const captchaToken = captchaPayload || altchaWidget.value || null;
    if (!captchaToken) {
      setStatus('Please complete the verification before sending your message.', '#b00020');
      return;
    }
    const name = document.getElementById('contact-name').value.trim();
    const email = document.getElementById('contact-email').value.trim();
    const subject = document.getElementById('contact-subject').value.trim();
    const message = document.getElementById('contact-message').value.trim();
    if (!name || !email || !subject || !message) {
      if (status) {
        status.textContent = 'Please fill in all fields.';
        status.style.color = '#dc2626';
      }
      return;
    }
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending…';
    }
    if (status) {
      status.textContent = '';
      status.style.color = '';
    }
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (window.__CSRF_TOKEN__) {
        headers['x-csrf-token'] = window.__CSRF_TOKEN__;
      }
      const r = await fetch('/api/v1/contact', {
        method: 'POST',
        headers: headers,
        credentials: 'include',
        body: JSON.stringify({
          name: name,
          email: email,
          subject: subject,
          message: message,
          captchaToken: captchaToken,
        }),
      });
      if (r.ok) {
        if (status) {
          status.textContent = "Thank you! We'll be in touch soon.";
          status.style.color = '#0B8073';
        }
        form.reset();
      } else {
        let d = {};
        try {
          d = await r.json();
        } catch (_) {
          /* ignore */
        }
        if (status) {
          status.textContent = d.error || 'Something went wrong. Please try again.';
          status.style.color = '#dc2626';
        }
      }
    } catch (err) {
      if (status) {
        status.textContent = 'Something went wrong. Please try again.';
        status.style.color = '#dc2626';
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send message';
      }
    }
  });
});
