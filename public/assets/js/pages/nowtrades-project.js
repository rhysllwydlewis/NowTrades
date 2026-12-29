'use strict';
(function () {
  const form = document.getElementById('nt-project-form');
  if (!form) {
    return;
  }
  const button = document.getElementById('nt-save-project');
  const status = document.getElementById('nt-project-status');
  const source = document.getElementById('nt-project-source');
  const linked = document.getElementById('nt-project-service');
  const linkedTitle = document.getElementById('nt-project-service-title');
  const linkedStatus = document.getElementById('nt-project-service-status');
  const linkedRemove = document.getElementById('nt-project-service-remove');
  const key = 'nowtrades-project-draft-v1';
  const params = new URLSearchParams(location.search);
  const rawQuoteId = params.get('quote');
  const quoteId = rawQuoteId && /^qr_[a-z0-9_-]{1,152}$/i.test(rawQuoteId) ? rawQuoteId : null;
  const validId = value => typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value);
  const rawPackageId = params.get('packageId');
  let packageId = validId(rawPackageId) ? rawPackageId : null;
  const rawSupplierId = params.get('supplierId');
  let supplierId = validId(rawSupplierId) ? rawSupplierId : null;
  let selectedPackageId = null;
  let serviceSelectionPending = rawPackageId !== null || rawSupplierId !== null;
  let accountId = null;
  let accountKnown = false;
  let initialised = false;
  let saving = false;
  let accountChanged = false;
  let retryRequest = null;

  function context() {
    return {
      quote: quoteId,
      packageId,
      supplierId,
    };
  }

  function returnPath() {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(context())) {
      if (value) {
        query.set(name, value);
      }
    }
    return query.size ? `/start?${query}` : '/start';
  }

  function readDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (
        !draft ||
        !Number.isFinite(draft.savedAt) ||
        Date.now() < draft.savedAt ||
        Date.now() - draft.savedAt > 86400000
      ) {
        return false;
      }
      if (!Object.hasOwn(draft, 'ownerId') || !draft.context) {
        // An older draft may contain account-only quote data. Its ownership
        // cannot be established, so do not display it to a new visitor.
        status.textContent = 'An older draft could not be safely restored.';
        return false;
      }
      if (draft.ownerId && (!accountKnown || draft.ownerId !== accountId)) {
        // A protected draft is never restored for a different or unconfirmed account.
        status.textContent =
          'This draft belongs to a different or unconfirmed account and was not restored.';
        return false;
      }
      const current = context();
      const saved = draft.context || {};
      if (Object.keys(current).some(name => (saved[name] || null) !== current[name])) {
        status.textContent =
          'An unfinished draft belongs to another project. It has not been mixed with these details.';
        return false;
      }
      for (const [name, value] of Object.entries(draft.data || {})) {
        const field = form.elements.namedItem(name);
        if (field && typeof value === 'string') {
          field.value = value;
        }
      }
      if (draft.ownerId && typeof draft.requestId === 'string') {
        retryRequest = {
          id: draft.requestId,
          ownerId: draft.ownerId,
          fingerprint: JSON.stringify(draft.data || {}),
        };
      }
      status.textContent = 'Draft restored. Select Save project when ready.';
      return true;
    } catch {
      return false; // Storage may be unavailable.
    }
  }

  function saveDraft(data, ownerId = accountId, requestId = null) {
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({ savedAt: Date.now(), data, ownerId, context: context(), requestId })
      );
    } catch {
      status.textContent = 'Your browser could not retain this draft. Please sign in first.';
      return false;
    }
    return true;
  }

  function readJson(response) {
    return response.json().catch(() => ({}));
  }

  async function currentUser() {
    const response = await fetch('/api/v1/auth/me', {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401) {
      return null;
    }
    if (!response.ok) {
      throw new Error('Could not confirm your account. Please try again.');
    }
    const data = await readJson(response);
    if (data.user && typeof data.user.id !== 'string') {
      throw new Error('Could not confirm your account. Please try again.');
    }
    return data.user || null;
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

  function suggestCategory(category) {
    const type = form.elements.namedItem('eventType');
    if (!type.value && [...type.options].some(option => option.value === category)) {
      type.value = category;
    }
  }

  function suggestTrade(quote) {
    const categories = new Set(
      (Array.isArray(quote.suppliers) ? quote.suppliers : [])
        .map(supplier => displayText(supplier?.category))
        .filter(Boolean)
    );
    if (categories.size === 1) {
      suggestCategory([...categories][0]);
    }
  }

  async function applyQuote() {
    if (!source || rawQuoteId === null) {
      return;
    }
    source.hidden = false;
    const unavailable =
      'Could not load the quote details. You can still enter and save a project below.';
    if (!quoteId || !accountId) {
      source.textContent = unavailable;
      return;
    }
    source.textContent = 'Loading quote details…';
    try {
      const response = await fetch(`/api/v1/quote-requests/${encodeURIComponent(quoteId)}`, {
        headers: { 'X-Quote-Account': accountId },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
      const quote = response.ok ? (await readJson(response)).data?.request : null;
      if (accountChanged || !quote || quote.id !== quoteId || quote.userId !== accountId) {
        source.textContent = unavailable;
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
    }
  }

  function syncSaveAvailability() {
    button.disabled = !initialised || saving || accountChanged || serviceSelectionPending;
  }

  async function applyService() {
    if (!serviceSelectionPending || !linked) {
      return;
    }
    linked.hidden = false;
    linkedStatus.textContent = 'Loading the selected service…';
    const unavailable =
      'This service is unavailable or could not be verified. Remove it to save a project without it.';
    if (!packageId || (rawSupplierId !== null && !supplierId)) {
      linkedStatus.textContent = unavailable;
      return;
    }
    try {
      const response = await fetch(`/api/packages/${encodeURIComponent(packageId)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
      const data = response.ok ? await readJson(response) : null;
      const service = data?.package;
      const supplier = data?.supplier;
      if (
        !service ||
        service.id !== packageId ||
        !service.title ||
        !supplier?.id ||
        supplier.isPackageSupplierFallback ||
        (supplierId && supplier.id !== supplierId) ||
        (service.supplierId && service.supplierId !== supplier.id)
      ) {
        linkedStatus.textContent = unavailable;
        return;
      }
      // Keep the original exact ID from the publicly readable service response;
      // no price or supplier assertions are trusted from the URL.
      selectedPackageId = service.id;
      linkedTitle.textContent = service.title;
      linkedStatus.textContent = `From ${supplier.name || 'this trade business'}. Included in your project for planning only; not booked or paid for.`;
      const name = form.elements.namedItem('name');
      const locationField = form.elements.namedItem('location');
      if (!name.value) {
        name.value = String(service.title).slice(0, name.maxLength);
      }
      if (!locationField.value) {
        locationField.value = String(service.location || supplier.location || '').slice(
          0,
          locationField.maxLength
        );
      }
      suggestCategory(supplier.category);
      serviceSelectionPending = false;
    } catch {
      linkedStatus.textContent = unavailable;
    }
  }

  linkedRemove?.addEventListener('click', () => {
    retryRequest = null;
    selectedPackageId = null;
    packageId = null;
    supplierId = null;
    serviceSelectionPending = false;
    linked.hidden = true;
    history.replaceState(null, '', returnPath());
    status.textContent = 'Service removed from this project.';
    syncSaveAvailability();
    form.elements.namedItem('name').focus();
  });

  function discardProtectedPage() {
    if (accountChanged) {
      return;
    }
    accountChanged = true;
    form.reset();
    if (source) {
      source.hidden = true;
      source.textContent = '';
    }
    status.textContent = 'Your account changed. Reload this page before continuing.';
    syncSaveAvailability();
  }

  // Never display or save fields loaded under another signed-in account.
  window.addEventListener('__auth-state-updated', event => {
    if (accountKnown && accountId && (event.detail?.user?.id || null) !== accountId) {
      discardProtectedPage();
    }
  });

  form.addEventListener('input', () => {
    retryRequest = null;
  });
  async function prepareSaveToken() {
    const tokenResponse = await fetch('/api/v1/csrf-token', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const token = (await readJson(tokenResponse)).csrfToken;
    if (!tokenResponse.ok || !token) {
      throw new Error('Could not prepare a secure save. Please try again.');
    }
    return token;
  }

  function saveRetryKey(data, user) {
    const fingerprint = JSON.stringify(data);
    if (
      !retryRequest ||
      retryRequest.ownerId !== user.id ||
      retryRequest.fingerprint !== fingerprint
    ) {
      retryRequest = { id: crypto.randomUUID(), ownerId: user.id, fingerprint };
    }
    // Save only the exact submitted draft and retry key, so a lost response
    // can be retried without creating an additional project.
    const submittedRequestId = retryRequest.id;
    saveDraft(data, user.id, submittedRequestId);
    return submittedRequestId;
  }

  async function submitCustomerProject(data, user) {
    const token = await prepareSaveToken();
    if (accountChanged) {
      return;
    }
    const submittedRequestId = saveRetryKey(data, user);
    const result = await fetch('/api/v1/me/plans', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': token,
        'X-Project-Account': user.id,
      },
      body: JSON.stringify({ ...data, requestId: submittedRequestId }),
    });
    if (result.status === 401) {
      if (saveDraft(data, user.id, submittedRequestId)) {
        location.assign(`/auth?redirect=${encodeURIComponent(returnPath())}`);
      }
      return;
    }
    if (accountChanged) {
      return;
    }
    const payload = await readJson(result);
    if (result.status === 409 && payload.code === 'SESSION_CHANGED') {
      discardProtectedPage();
      return;
    }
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
    if (selectedPackageId) {
      data.packages = [selectedPackageId];
    }
    saving = true;
    syncSaveAvailability();
    status.textContent = 'Saving project…';
    try {
      const user = await currentUser();
      if (accountChanged || (accountId && user && user.id !== accountId)) {
        discardProtectedPage();
        return;
      }
      if (!user) {
        if (saveDraft(data)) {
          location.assign(`/auth?redirect=${encodeURIComponent(returnPath())}`);
        }
        return;
      }
      if (user.role !== 'customer') {
        throw new Error('Sign in with a customer account to save a home project.');
      }
      accountId = user.id;
      accountKnown = true;
      await submitCustomerProject(data, user);
    } catch (error) {
      if (!accountChanged) {
        status.textContent = error.message || 'Could not save project. Please try again.';
      }
    } finally {
      saving = false;
      syncSaveAvailability();
    }
  });

  async function initialise() {
    try {
      const user = await currentUser();
      accountId = user?.id || null;
      accountKnown = true;
    } catch {
      status.textContent =
        'Your account could not be confirmed. You can enter details and try saving again.';
    }
    const restored = readDraft();
    if (!restored) {
      await applyQuote();
    } else if (source && rawQuoteId !== null) {
      source.hidden = false;
      source.textContent =
        'Your unfinished project draft was restored instead of replacing it with quote details.';
    }
    await applyService();
    // Enable only after the secure submit path and source context are ready.
    document.getElementById('nt-project-readiness')?.remove();
    form.removeAttribute('inert');
    form.removeAttribute('aria-busy');
    initialised = true;
    syncSaveAvailability();
  }
  initialise();
})();
