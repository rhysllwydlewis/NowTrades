/** Compare public trade listings. Keep the selection in memory when storage is unavailable. */
class SupplierComparison {
  constructor(options = {}) {
    this.options = {
      showTitle: options.showTitle !== false,
      maxSuppliers: options.maxSuppliers || 3,
      onSupplierAdd: options.onSupplierAdd,
      onSupplierRemove: options.onSupplierRemove,
    };
    this.container =
      typeof options.container === 'string'
        ? document.querySelector(options.container)
        : options.container;
    this.setSuppliers(options.suppliers);
  }

  static trade(raw) {
    if (
      !raw ||
      typeof raw.id !== 'string' ||
      typeof raw.name !== 'string' ||
      !raw.id.trim() ||
      !raw.name.trim()
    ) {
      return null;
    }
    const text = value => (typeof value === 'string' ? value.trim() : '');
    const number = value =>
      (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
      Number.isFinite(Number(value)) &&
      Number(value) >= 0
        ? Number(value)
        : null;
    return {
      id: raw.id.trim(),
      name: raw.name.trim(),
      category: text(raw.category),
      location: text(raw.location),
      publicProfilePath: text(raw.publicProfilePath),
      startingPrice: number(raw.startingPrice),
      calculatedRating: number(raw.calculatedRating ?? raw.averageRating ?? raw.rating),
      reviewCount: number(raw.reviewCount),
    };
  }

  static element(tag, label, className) {
    const el = document.createElement(tag);
    if (label !== null && label !== undefined) {
      el.textContent = label;
    }
    if (className) {
      el.className = className;
    }
    return el;
  }

  static button(label, action) {
    const el = SupplierComparison.element('button', label, 'nt-compare-button');
    el.type = 'button';
    el.addEventListener('click', action);
    return el;
  }

  getSuppliers() {
    return [...this.suppliers];
  }

  setSuppliers(values) {
    const trades = new Map();
    for (const raw of Array.isArray(values) ? values : []) {
      const trade = SupplierComparison.trade(raw);
      if (trade && !trades.has(trade.id)) {
        trades.set(trade.id, trade);
      }
      if (trades.size >= this.options.maxSuppliers) {
        break;
      }
    }
    this.suppliers = [...trades.values()];
    if (this.container) {
      this.render();
    }
  }

  render() {
    const el = SupplierComparison.element;
    const header = el('div', null, 'nt-compare-tools');
    const title = this.options.showTitle ? el('h2', 'Compare tradespeople') : null;
    if (title) {
      header.append(title);
    }
    header.append(el('span', `${this.suppliers.length} of ${this.options.maxSuppliers} selected`));
    const add = SupplierComparison.button('Add a trade', () => this.showSupplierSearch());
    add.id = 'add-supplier-btn';
    add.disabled = this.suppliers.length >= this.options.maxSuppliers;
    header.append(add);
    this.container.classList.add('nt-compare');
    this.container.replaceChildren(header);
    if (this.suppliers.length) {
      this.container.append(this.table());
    }
    this.status = el('p', null, 'nt-compare-status');
    this.status.setAttribute('role', 'status');
    this.container.append(this.status);
  }

  table() {
    const el = SupplierComparison.element;
    const scroll = el('div', null, 'nt-compare-scroll');
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', 'Trade comparison');
    scroll.tabIndex = 0;
    const table = el('table'),
      thead = table.createTHead().insertRow(),
      body = table.createTBody();
    table.setAttribute('aria-label', 'Selected tradespeople');
    const field = el('th', 'Trade');
    field.scope = 'col';
    thead.append(field);
    for (const trade of this.suppliers) {
      const th = el('th', trade.name);
      th.scope = 'col';
      thead.append(th);
    }
    const row = (label, values) => {
      const tr = body.insertRow(),
        th = el('th', label);
      th.scope = 'row';
      tr.append(th);
      for (const value of values) {
        tr.insertCell().append(value ?? 'Not listed');
      }
    };
    const money = new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: 'GBP',
      maximumFractionDigits: 2,
      minimumFractionDigits: 0,
    });
    for (const [label, getter] of [
      ['Trade type', t => t.category || null],
      ['Area', t => t.location || null],
      ['Starting price', t => (t.startingPrice === null ? null : money.format(t.startingPrice))],
      [
        'Reviews',
        t => {
          const count = t.reviewCount,
            rating = t.calculatedRating;
          if (count === 0) {
            return 'No reviews';
          }
          const score = rating > 0 && rating <= 5 ? `${rating.toFixed(1)}/5` : '';
          const reviews = Number.isInteger(count)
            ? count + (count === 1 ? ' review' : ' reviews')
            : '';
          return [score, reviews].filter(Boolean).join(' · ') || null;
        },
      ],
    ]) {
      const values = this.suppliers.map(getter);
      if (values.some(value => value !== null)) {
        row(label, values);
      }
    }
    row(
      'Actions',
      this.suppliers.map(trade => {
        const actions = el('div', null, 'nt-compare-actions');
        const path = window.EventFlowSupplierLink?.supplierProfileHref(trade);
        if (path && path !== '/suppliers') {
          const link = el('a', 'View profile');
          link.href = path;
          link.setAttribute('aria-label', `View profile for ${trade.name}`);
          actions.append(link);
        }
        const contact = SupplierComparison.button('Message', () =>
          this.contactSupplier(trade, contact)
        );
        contact.setAttribute('aria-label', `Message ${trade.name}`);
        const remove = SupplierComparison.button('Remove', () => this.removeSupplier(trade));
        remove.setAttribute('aria-label', `Remove ${trade.name}`);
        actions.append(contact, remove);
        return actions;
      })
    );
    scroll.append(table);
    return scroll;
  }

  removeSupplier(trade) {
    this.suppliers = this.suppliers.filter(t => t.id !== trade.id);
    this.render();
    this.options.onSupplierRemove?.(this.getSuppliers());
    this.status.textContent = `${trade.name} removed.`;
    this.container.querySelector('#add-supplier-btn').focus();
  }

  showSupplierSearch() {
    if (this.dialog?.isConnected || this.suppliers.length >= this.options.maxSuppliers) {
      return;
    }
    const el = SupplierComparison.element;
    const dialog = el('dialog', null, 'nt-compare-dialog');
    this.dialog = dialog;
    dialog.setAttribute('aria-labelledby', 'compare-search-modal-title');
    const title = el('h2', 'Add a trade');
    title.id = 'compare-search-modal-title';
    const label = el('label', 'Search by name or trade');
    label.htmlFor = 'supplier-search';
    const input = el('input');
    input.id = 'supplier-search';
    input.type = 'search';
    input.autocomplete = 'off';
    const message = el('p', null, 'nt-compare-status');
    message.setAttribute('role', 'status');
    const results = el('div', null, 'nt-compare-results'),
      close = SupplierComparison.button('Close', () => dialog.close());
    dialog.append(title, label, input, message, results, close);
    let timer = null,
      version = 0;
    const search = async (query, current) => {
      if (version !== current || !dialog.open) {
        return;
      }
      message.textContent = 'Searching…';
      try {
        const params = new URLSearchParams({ q: query, perPage: '10' });
        const response = await fetch(`/api/search/suppliers?${params}`);
        if (!response.ok) {
          throw new Error('Search unavailable');
        }
        const { results: matches } = await response.json();
        if (!Array.isArray(matches)) {
          throw new Error('Search unavailable');
        }
        if (version !== current || !dialog.open) {
          return;
        }
        const trades = matches.map(SupplierComparison.trade).filter(Boolean);
        message.textContent = trades.length ? '' : 'No matching trades.';
        for (const trade of trades) {
          const chosen = this.suppliers.some(t => t.id === trade.id);
          const button = SupplierComparison.button(
            trade.name + (chosen ? ' (selected)' : ''),
            () => {
              if (
                this.suppliers.length >= this.options.maxSuppliers ||
                this.suppliers.some(t => t.id === trade.id)
              ) {
                return;
              }
              this.suppliers.push(trade);
              this.render();
              this.options.onSupplierAdd?.(this.getSuppliers());
              this.status.textContent = `${trade.name} added.`;
              dialog.close();
            }
          );
          const detail = [trade.category, trade.location].filter(Boolean).join(' · ');
          if (detail) {
            button.append(el('small', detail));
          }
          button.disabled = chosen;
          results.append(button);
        }
      } catch {
        if (version === current && dialog.open) {
          message.textContent = 'Search unavailable.';
          results.replaceChildren(
            SupplierComparison.button('Try again', () => {
              results.replaceChildren();
              search(query, current);
            })
          );
        }
      }
    };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const current = ++version,
        query = input.value.trim();
      results.replaceChildren();
      message.textContent = query && query.length < 2 ? 'Enter at least 2 characters.' : '';
      if (query.length >= 2) {
        timer = setTimeout(() => search(query, current), 250);
      }
    });
    dialog.addEventListener(
      'close',
      () => {
        clearTimeout(timer);
        version++;
        dialog.remove();
        this.dialog = null;
        (
          this.container.querySelector('#add-supplier-btn:not(:disabled)') ||
          this.container.querySelector('.nt-compare-scroll')
        )?.focus();
      },
      { once: true }
    );
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  }

  async contactSupplier(trade, button) {
    button.disabled = true;
    this.status.textContent = '';
    try {
      const res = await fetch(`/api/suppliers/${encodeURIComponent(trade.id)}`, {
        credentials: 'include',
      });
      if (!res.ok) {
        throw new Error('Unavailable');
      }
      const full = await res.json();
      const recipientId = full.messagingRecipientId || full.ownerUserId;
      if (!recipientId) {
        throw new Error('Unavailable');
      }
      if (!button.isConnected) {
        return;
      }
      const params = new URLSearchParams({
        new: 'true',
        recipientId,
        contextType: 'supplier_profile',
        contextId: trade.id,
        contextTitle: trade.name,
      });
      window.location.href = `/messenger/?${params}`;
    } catch {
      if (button.isConnected) {
        this.status.textContent = `Messaging is unavailable for ${trade.name}.`;
      }
    } finally {
      button.disabled = false;
    }
  }

  destroy() {
    this.dialog?.close();
    this.container?.replaceChildren();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = SupplierComparison;
}
