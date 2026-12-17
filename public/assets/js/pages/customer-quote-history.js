'use strict';

(function () {
  const root = document.getElementById('customer-quote-history');
  if (!root) {return;}

  const dateFormatter = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
  const status = document.createElement('p');
  status.className = 'cdh-note';
  status.setAttribute('role', 'status');
  const results = document.createElement('div');
  root.replaceChildren(status, results);

  function displayText(value) {
    const substitutions = {
      '&amp;': '&', '&quot;': '"', '&#x27;': "'", '&lt;': '<', '&gt;': '>',
      '&#x2F;': '/', '&#x5C;': '\\', '&#x60;': '`',
    };
    return typeof value === 'string'
      ? value.replace(/&(?:amp|quot|lt|gt|#x27|#x2F|#x5C|#x60);/g, entity => substitutions[entity])
      : '';
  }

  function element(tag, text, className) {
    const item = document.createElement(tag);
    item.textContent = text;
    if (className) {item.className = className;}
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
    if (metadata.length) {record.append(element('p', metadata.join(' · '), 'cdh-note'));}

    const notes = displayText(quote.notes);
    if (notes) {record.append(element('p', notes, 'cdh-quote__notes'));}

    const actions = element('div', '', 'cdh-quote__actions');
    for (const supplier of Array.isArray(quote.suppliers) ? quote.suppliers : []) {
      const supplierId = displayText(supplier?.supplierId);
      const name = displayText(supplier?.supplierName) || 'tradesperson';
      if (supplierId) {actions.append(action(`View ${name} and message`, `/supplier?id=${encodeURIComponent(supplierId)}`));}
    }
    actions.append(action('Plan this work', `/start?quote=${encodeURIComponent(quote.id)}`));
    record.append(actions);
    return record;
  }

  async function load(returnFocus = false) {
    status.textContent = 'Loading your quote requests…';
    results.replaceChildren();
    if (returnFocus) {
      status.tabIndex = -1;
      status.focus();
    }
    try {
      const response = await fetch('/api/v1/quote-requests', { credentials: 'same-origin', cache: 'no-store' });
      if (response.status === 401) {
        status.textContent = 'Sign in again to see your quote requests.';
        results.append(action('Sign in', '/auth?redirect=%2Fdashboard%2Fcustomer%23customer-quotes'));
        return;
      }
      if (!response.ok) {throw new Error('Could not load quote requests');}
      const payload = await response.json();
      if (!Array.isArray(payload.data?.requests)) {throw new Error('Invalid quote response');}
      const quotes = payload.data.requests.filter(quote => typeof quote?.id === 'string' && quote.id);
      if (!quotes.length) {
        status.textContent = 'No quote requests yet. Find a tradesperson to request your first quote.';
        results.append(action('Find trades', '/suppliers'));
        return;
      }
      status.textContent = `${quotes.length} ${quotes.length === 1 ? 'quote request' : 'quote requests'}`;
      results.append(...quotes.map(renderQuote));
    } catch {
      status.textContent = 'Could not load your quote requests. Please try again.';
      const retry = element('button', 'Try again', 'cdh-btn cdh-btn--secondary');
      retry.type = 'button';
      retry.addEventListener('click', () => load(document.activeElement === retry));
      results.replaceChildren(retry);
    }
  }

  load();
})();
