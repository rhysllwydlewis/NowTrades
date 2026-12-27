'use strict';
(function () {
  const form = document.getElementById('nt-project-form');
  if (!form) {
    return;
  }
  const button = document.getElementById('nt-save-project');
  const status = document.getElementById('nt-project-status');
  const source = document.getElementById('nt-project-source');
  const key = 'nowtrades-project-draft-v1';
  const rawQuoteId = new URLSearchParams(location.search).get('quote');
  const quoteId = rawQuoteId && /^qr_[a-z0-9_-]{1,152}$/i.test(rawQuoteId) ? rawQuoteId : null;
  const returnPath = quoteId ? `/start?quote=${encodeURIComponent(quoteId)}` : '/start';
  function readDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (!draft || Date.now() - draft.savedAt > 86400000) {
        return false;
      }
      for (const [name, value] of Object.entries(draft.data || {})) {
        const field = form.elements.namedItem(name);
        if (field && typeof value === 'string') {
          field.value = value;
        }
      }
      status.textContent = 'Draft restored. Select Save project when ready.';
      return true;
    } catch {
      return false; // Storage may be unavailable.
    }
  }
  function saveDraft(data) {
    try {
      sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data }));
    } catch {
      status.textContent = 'Your browser could not retain this draft. Please sign in first.';
      return false;
    }
    return true;
  }
  function readJson(response) {
    return response.json().catch(() => ({}));
  }

  function displayText(value) {
    const substitutions = {
      '&amp;': '&',
      '&quot;': '"',
      '&#x27;': "'",
      '&lt;': '<',
      '&gt;': '>',
      '&#x2F;': '/',
      '&#x5C;': '\\',
      '&#x60;': '`',
    };
    return typeof value === 'string'
      ? value.replace(/&(?:amp|quot|lt|gt|#x27|#x2F|#x5C|#x60);/g, entity => substitutions[entity])
      : '';
  }

  function suggestTrade(quote) {
    const type = form.elements.namedItem('eventType');
    const categories = new Set(
      (Array.isArray(quote.suppliers) ? quote.suppliers : [])
        .map(supplier => displayText(supplier?.category))
        .filter(Boolean)
    );
    const [category] = categories;
    if (
      !type.value &&
      categories.size === 1 &&
      [...type.options].some(option => option.value === category)
    ) {
      type.value = category;
    }
  }

  async function applyQuote() {
    if (!source || rawQuoteId === null) {
      return;
    }
    source.hidden = false;
    const unavailable =
      'Could not load the quote details. You can still enter and save a project below.';
    if (!quoteId) {
      source.textContent = unavailable;
      return;
    }
    source.textContent = 'Loading quote details…';
    let edited = false;
    const markEdited = () => {
      edited = true;
    };
    form.addEventListener('input', markEdited, { once: true });
    try {
      const response = await fetch(`/api/v1/quote-requests/${encodeURIComponent(quoteId)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const quote = response.ok ? (await readJson(response)).data?.request : null;
      if (!quote || quote.id !== quoteId) {
        source.textContent = unavailable;
        return;
      }
      if (edited || button.disabled) {
        source.textContent = 'Your entries were kept. You can continue editing your project.';
        return;
      }
      for (const name of ['location', 'notes']) {
        const field = form.elements.namedItem(name);
        if (!field.value) {
          field.value = displayText(quote[name]).slice(0, field.maxLength);
        }
      }
      suggestTrade(quote);
      source.textContent =
        'Quote details added. Review them and give your project a name before saving.';
    } catch {
      source.textContent = unavailable;
    } finally {
      form.removeEventListener('input', markEdited);
    }
  }

  const restored = readDraft();
  if (!restored) {
    applyQuote();
  } else if (source && rawQuoteId !== null) {
    source.hidden = false;
    source.textContent =
      'Your unfinished project draft was restored instead of replacing it with quote details.';
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled || !form.reportValidity()) {
      return;
    }
    const data = Object.fromEntries(new FormData(form));
    data.name = data.name.trim();
    if (!data.name) {
      status.textContent = 'Enter a project name.';
      return;
    }
    button.disabled = true;
    status.textContent = 'Saving project…';
    try {
      const me = await fetch('/api/v1/auth/me', { credentials: 'include' });
      if (me.status === 401) {
        if (saveDraft(data)) {
          location.assign(`/auth?redirect=${encodeURIComponent(returnPath)}`);
        }
        return;
      }
      if (!me.ok) {
        throw new Error('Could not confirm your account. Please try again.');
      }
      const user = (await readJson(me)).user;
      if (!user) {
        if (saveDraft(data)) {
          location.assign(`/auth?redirect=${encodeURIComponent(returnPath)}`);
        }
        return;
      }
      if (user.role !== 'customer') {
        throw new Error('Sign in with a customer account to save a home project.');
      }
      const tokenResponse = await fetch('/api/v1/csrf-token', { credentials: 'include' });
      const token = (await readJson(tokenResponse)).csrfToken;
      if (!tokenResponse.ok || !token) {
        throw new Error('Could not prepare a secure save. Please try again.');
      }
      const result = await fetch('/api/v1/me/plans', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify(data),
      });
      if (result.status === 401) {
        if (saveDraft(data)) {
          location.assign(`/auth?redirect=${encodeURIComponent(returnPath)}`);
        }
        return;
      }
      const payload = await readJson(result);
      if (!result.ok || !payload.plan?.id) {
        throw new Error(payload.message || payload.error || 'Could not save your project.');
      }
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* Saved on server. */
      }
      status.textContent = 'Project saved.';
      location.assign('/dashboard/customer');
    } catch (error) {
      status.textContent = error.message || 'Could not save project. Please try again.';
    } finally {
      button.disabled = false;
    }
  });
  // Enable the form only after the secure JavaScript submit path is attached.
  document.getElementById('nt-project-readiness')?.remove();
  form.removeAttribute('inert');
  form.removeAttribute('aria-busy');
  button.disabled = false;
})();
