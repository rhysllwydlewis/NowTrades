'use strict';

(function () {
  const root = document.getElementById('customer-quote-history');
  if (!root) {
    return;
  }

  let owner = window.__EF_DASHBOARD_USER__?.id || null;
  let generation = 0;
  let closed = false;

  const dateFormatter = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
  const status = document.createElement('p');
  status.className = 'cdh-note';
  status.setAttribute('role', 'status');
  const results = document.createElement('div');
  root.replaceChildren(status, results);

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

  function element(tag, text, className) {
    const item = document.createElement(tag);
    item.textContent = text;
    if (className) {
      item.className = className;
    }
    return item;
  }

  function action(label, href) {
    const anchor = element('a', label, 'cdh-btn cdh-btn--secondary');
    anchor.href = href;
    return anchor;
  }

  function renderQuote(quote) {
    const record = element('article', '', 'cdh-quote');
    record.append(element('h3', displayText(quote.eventType) || 'Trade enquiry'));
    const date = new Date(quote.createdAt);
    const metadata = [
      displayText(quote.location),
      quote.createdAt && Number.isFinite(date.getTime()) ? dateFormatter.format(date) : '',
    ].filter(Boolean);
    if (metadata.length) {
      record.append(element('p', metadata.join(' · '), 'cdh-note'));
    }

    const notes = displayText(quote.notes);
    if (notes) {
      record.append(element('p', notes, 'cdh-quote__notes'));
    }

    const actions = element('div', '', 'cdh-quote__actions');
    for (const supplier of Array.isArray(quote.suppliers) ? quote.suppliers : []) {
      const name = displayText(supplier?.supplierName) || 'Tradesperson';
      const path = supplier?.publicProfilePath;
      if (typeof path === 'string' && /^\/supplier\/[a-z0-9-]+--[a-f0-9]{16}$/u.test(path)) {
        actions.append(action(`View ${name} and message`, path));
      } else {
        actions.append(element('span', `${name}: profile unavailable`, 'cdh-note'));
      }
    }
    actions.append(action('Plan this work', `/start?quote=${encodeURIComponent(quote.id)}`));
    record.append(actions);
    return record;
  }

  function button(label, callback) {
    const control = element('button', label, 'cdh-btn cdh-btn--secondary');
    control.type = 'button';
    control.addEventListener('click', callback);
    return control;
  }

  function stop() {
    closed = true;
    generation++;
    status.textContent = 'Your signed-in account changed.';
    results.replaceChildren(button('Reload quote requests', () => window.location.reload()));
  }

  function handleIdentityResponse(response) {
    if (response.status === 409) {
      stop();
      return false;
    }
    if (response.status === 401) {
      results.replaceChildren(
        action('Sign in', '/auth?redirect=%2Fdashboard%2Fcustomer%23customer-quotes')
      );
      status.textContent = 'Sign in to see your quote requests.';
      return false;
    }
    if (response.status === 403) {
      results.replaceChildren();
      status.textContent = 'This account cannot access customer quote requests.';
      return false;
    }
    if (!response.ok || response.headers.get('X-EF-Dashboard-Fallback')) {
      throw new Error('Quote history unavailable');
    }
    return true;
  }

  async function verifiedOwner(loadId) {
    const response = await fetch('/api/v1/auth/me', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (generation !== loadId || !handleIdentityResponse(response)) {
      return null;
    }
    const { user } = await response.json();
    if (generation !== loadId) {
      return null;
    }
    if (!user?.id || user.role !== 'customer' || (owner && owner !== user.id)) {
      stop();
      return null;
    }
    owner = user.id;
    return owner;
  }

  function renderQuotes(requests) {
    if (!Array.isArray(requests)) {
      throw new Error('Invalid quote response');
    }
    const quotes = requests.filter(quote => typeof quote?.id === 'string' && quote.id);
    if (!quotes.length) {
      status.textContent = 'No quote requests yet.';
      results.replaceChildren(action('Find trades', '/suppliers'));
      return;
    }
    status.textContent = `${quotes.length} ${quotes.length === 1 ? 'quote request' : 'quote requests'}`;
    results.replaceChildren(...quotes.map(renderQuote));
  }

  async function loadOwnedQuotes(loadId) {
    const account = await verifiedOwner(loadId);
    if (!account || generation !== loadId) {
      return;
    }
    const response = await fetch('/api/v1/quote-requests', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Quote-Account': account },
    });
    if (generation !== loadId || !handleIdentityResponse(response)) {
      return;
    }
    const payload = await response.json();
    if (generation === loadId) {
      renderQuotes(payload.data?.requests);
    }
  }

  function conceal() {
    generation++;
    results.replaceChildren();
    status.textContent = 'Loading your quote requests…';
  }

  async function load(returnFocus = false) {
    if (closed) {
      return;
    }
    conceal();
    const loadId = generation;
    if (returnFocus) {
      status.tabIndex = -1;
      status.focus();
    }
    try {
      await loadOwnedQuotes(loadId);
    } catch {
      if (generation !== loadId) {
        return;
      }
      status.textContent = 'Could not load your quote requests.';
      const retry = button('Try again', () => load(document.activeElement === retry));
      results.replaceChildren(retry);
    }
  }

  window.addEventListener('storage', event => {
    if (
      ['eventflow_logout', 'user', 'ef_auth_hint', 'eventflow_device_data_owner', null].includes(
        event.key
      )
    ) {
      load();
    }
  });
  window.addEventListener('pagehide', event => {
    if (event.persisted && !closed) {
      conceal();
    }
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      load();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      load();
    }
  });
  load();
})();
